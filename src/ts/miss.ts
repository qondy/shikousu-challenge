// 「ミスOK」セクション（旧アプリ「ミスOK」を統合）。
// 不安を越えて「やってみた」行動を、その場でひとこと記録する。行動前・行動後の不安と、結果（よかった／ミスした／様子見）・学びを残す。
// 保存先: users/{uid}/missActions（日時はミリ秒の数値）
import {
  collection, doc, onSnapshot, addDoc, updateDoc, deleteDoc,
} from 'firebase/firestore';
import { db } from './firebase';
import { showToast, textEl, button } from './ui';
import { dateKey } from './dates';
import { track } from './analytics';

export type MissOutcome = 'good' | 'mistake' | 'ongoing';

export interface MissAction {
  id: string;
  date: string; // YYYY-MM-DD
  text: string;
  anxietyBefore: number; // 0=未設定, 1-5
  anxietyAfter: number;
  outcome: MissOutcome;
  learning: string;
  createdAt: number;
}

const OUTCOMES: { key: MissOutcome; label: string }[] = [
  { key: 'good', label: 'よかった' },
  { key: 'mistake', label: 'ミスした（でも動けた）' },
  { key: 'ongoing', label: 'まだ様子見' },
];

const MAX_TEXT = 200;
const MAX_LEARNING = 300;
const LIST_PAGE = 10;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const level = (v: unknown): number => (typeof v === 'number' && v >= 1 && v <= 5 ? Math.round(v) : 0);
const isOutcome = (v: unknown): v is MissOutcome => v === 'good' || v === 'mistake' || v === 'ongoing';

const col = (uid: string) => collection(db, 'users', uid, 'missActions');

interface Deps {
  askConfirm: (title: string, action: () => Promise<void>) => void;
}

let deps: Deps;
let uid: string | null = null;
let unsub: (() => void) | null = null;
let actions: MissAction[] = [];
let anxietyBefore = 0;
let openId: string | null = null;
let limit = LIST_PAGE;
const busy = new Set<string>();

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

async function lock(key: string, fn: () => Promise<void>, error: string): Promise<boolean> {
  if (busy.has(key)) return false;
  busy.add(key);
  try {
    await fn();
    return true;
  } catch (e) {
    console.error(e);
    showToast(error);
    return false;
  } finally {
    busy.delete(key);
  }
}

// ===== 不安レベル（●を1〜5） =====
function dots(container: HTMLElement, value: number, label: string, onPick: (v: number) => void): void {
  container.replaceChildren(...[1, 2, 3, 4, 5].map((v) => {
    const b = button('●', `miss-dot${v <= value ? ' is-on' : ''}`, () => onPick(value === v ? 0 : v));
    b.setAttribute('aria-label', `${label}${v}`);
    b.setAttribute('aria-pressed', String(v === value));
    return b;
  }));
}

// ===== 集計 =====
function weekly(): { count: number; mistakes: number; delta: number | null } {
  const start = new Date();
  start.setDate(start.getDate() - 6);
  const from = dateKey(start);
  const inRange = actions.filter((a) => a.date >= from);
  const pairs = inRange.filter((a) => a.anxietyBefore > 0 && a.anxietyAfter > 0).map((a) => a.anxietyBefore - a.anxietyAfter);
  return {
    count: inRange.length,
    mistakes: inRange.filter((a) => a.outcome === 'mistake').length,
    delta: pairs.length ? Math.round((pairs.reduce((s, v) => s + v, 0) / pairs.length) * 10) / 10 : null,
  };
}

// ===== 描画 =====
export function renderMiss(): void {
  if (!uid) return;
  const w = weekly();
  $('miss-week-count').textContent = String(w.count);
  $('miss-week-mistakes').textContent = String(w.mistakes);
  $('miss-week-delta').textContent = w.delta === null ? '-' : `${w.delta > 0 ? '−' : w.delta < 0 ? '+' : '±'}${Math.abs(w.delta)}`;
  dots($('miss-anxiety-before'), anxietyBefore, '行動前の不安 ', (v) => { anxietyBefore = v; renderMiss(); });
  renderList();
}

function renderList(): void {
  const list = $('miss-list');
  $('miss-empty').classList.toggle('hidden', actions.length > 0);
  const shown = actions.slice(0, limit);
  list.replaceChildren(...shown.map(card));
  $('miss-more').classList.toggle('hidden', actions.length <= limit);
}

function card(a: MissAction): HTMLElement {
  const el = document.createElement('div');
  el.className = `miss-card miss-card--${a.outcome}`;
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'miss-card__head';
  head.setAttribute('aria-expanded', String(openId === a.id));
  head.addEventListener('click', () => { openId = openId === a.id ? null : a.id; renderList(); });
  head.append(
    textEl('span', 'miss-card__date', a.date.slice(5).replace('-', '/')),
    textEl('span', 'miss-card__text', a.text),
    textEl('span', `miss-card__badge miss-card__badge--${a.outcome}`, OUTCOMES.find((o) => o.key === a.outcome)!.label.replace('（でも動けた）', '')),
  );
  el.append(head);
  const meta: string[] = [];
  if (a.anxietyBefore || a.anxietyAfter) meta.push(`不安 ${a.anxietyBefore || '-'} → ${a.anxietyAfter || '-'}`);
  if (meta.length) el.append(textEl('p', 'miss-card__meta', meta.join(' ・ ')));
  if (a.learning && openId !== a.id) el.append(textEl('p', 'miss-card__learning', a.learning));
  if (openId === a.id) el.append(reflectForm(a));
  return el;
}

/** 振り返り（結果・行動後の不安・学び） */
function reflectForm(a: MissAction): HTMLElement {
  let outcome = a.outcome;
  let after = a.anxietyAfter;
  const box = document.createElement('div');
  box.className = 'miss-reflect';

  const outcomeRow = document.createElement('div');
  outcomeRow.className = 'miss-outcomes';
  outcomeRow.setAttribute('role', 'radiogroup');
  outcomeRow.setAttribute('aria-label', '結果');
  const drawOutcomes = (): void => {
    outcomeRow.replaceChildren(...OUTCOMES.map((o) => {
      const b = button(o.label, `miss-outcome${o.key === outcome ? ' is-selected' : ''}`, () => { outcome = o.key; drawOutcomes(); });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(o.key === outcome));
      return b;
    }));
  };
  drawOutcomes();

  const afterRow = document.createElement('div');
  afterRow.className = 'miss-dots';
  const drawAfter = (): void => dots(afterRow, after, '行動後の不安 ', (v) => { after = v; drawAfter(); });
  drawAfter();

  const learning = document.createElement('textarea');
  learning.className = 'miss-input';
  learning.rows = 2;
  learning.maxLength = MAX_LEARNING;
  learning.placeholder = '例：思ったより大ごとにならなかった。次は早めに聞く';
  learning.value = a.learning;
  learning.setAttribute('aria-label', 'わかったこと・学び');

  const actionsRow = document.createElement('div');
  actionsRow.className = 'miss-reflect__actions';
  const del = button('削除', 'btn btn--ghost btn--sm is-danger', () => {
    if (!uid) return;
    const u = uid;
    deps.askConfirm('この記録を削除しますか？', () => deleteDoc(doc(db, 'users', u, 'missActions', a.id)).then(() => showToast('削除しました')));
  });
  const save = button('振り返りを保存', 'btn btn--primary btn--sm', () => {
    if (!uid) return;
    const u = uid;
    save.disabled = true;
    void lock(`save-${a.id}`, async () => {
      await updateDoc(doc(db, 'users', u, 'missActions', a.id), { outcome, anxietyAfter: after, learning: learning.value.trim().slice(0, MAX_LEARNING) });
      openId = null;
      showToast(outcome === 'mistake' ? 'ミスしても動けた。それが一番えらい！' : '振り返りを保存しました');
      track('miss_reflect', { outcome });
    }, '保存に失敗しました').finally(() => { save.disabled = false; });
  });
  actionsRow.append(del, save);

  box.append(
    textEl('p', 'miss-reflect__label', 'どうだった？'), outcomeRow,
    textEl('p', 'miss-reflect__label', '行動後の不安'), afterRow,
    textEl('p', 'miss-reflect__label', 'わかったこと・学び（任意）'), learning,
    actionsRow,
  );
  return box;
}

// ===== 初期化 =====
export function initMiss(d: Deps): void {
  deps = d;
  const form = $<HTMLFormElement>('miss-form');
  const input = $<HTMLTextAreaElement>('miss-text');
  const submit = $<HTMLButtonElement>('miss-submit');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!uid) return;
    const text = input.value.trim();
    if (!text) { showToast('どんな行動をしたか入力してください'); return; }
    const u = uid;
    submit.disabled = true;
    void lock('add', async () => {
      await addDoc(col(u), {
        date: dateKey(new Date()), text: text.slice(0, MAX_TEXT), anxietyBefore, anxietyAfter: 0,
        outcome: 'ongoing', learning: '', createdAt: Date.now(),
      });
      input.value = '';
      anxietyBefore = 0;
      renderMiss();
      showToast('やってみた！ あとで結果を振り返りましょう');
      track('miss_add');
    }, '記録の保存に失敗しました').finally(() => { submit.disabled = false; });
  });
  $('miss-more').addEventListener('click', () => { limit += LIST_PAGE; renderList(); });
}

export function setMissUser(next: string | null, onError: (e: Error) => void): void {
  unsub?.();
  unsub = null;
  uid = next;
  actions = [];
  openId = null;
  limit = LIST_PAGE;
  anxietyBefore = 0;
  if (!next) return;
  unsub = onSnapshot(col(next), (snap) => {
    const list: MissAction[] = [];
    snap.forEach((d) => {
      const x = d.data();
      const date = str(x.date, 10);
      const text = str(x.text, MAX_TEXT);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !text) return;
      list.push({
        id: d.id, date, text,
        anxietyBefore: level(x.anxietyBefore), anxietyAfter: level(x.anxietyAfter),
        outcome: isOutcome(x.outcome) ? x.outcome : 'ongoing',
        learning: str(x.learning, MAX_LEARNING),
        createdAt: typeof x.createdAt === 'number' ? x.createdAt : 0,
      });
    });
    list.sort((a, b) => (b.date + String(b.createdAt).padStart(15, '0') > a.date + String(a.createdAt).padStart(15, '0') ? 1 : -1));
    actions = list;
    renderMiss();
  }, onError);
  renderMiss();
}
