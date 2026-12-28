// 夜の通知の判定（Firestore に触れない小さな関数。push-cron.ts から使う）
import { daysBetween, jstToday } from './_push';

/** 直近この日数に記録がない人には送らない（使っていない人を追いかけない） */
export const ACTIVE_DAYS = 30;
/** 予定を過ぎた一歩を知らせるのは、この日数まで */
const OVERDUE_DAYS = 7;

/** users/{uid}/tries のうち判定に使う分（時刻はすべて ms） */
export interface TryLike {
  firstStep: string;
  createdAt: number;
  doneAt: number | null;
  planAt: number | null;
}

/** users/{uid}/habits のうち判定に使う分（checks は実行した日 YYYY-MM-DD、days は 0=日〜6=土） */
export interface HabitLike {
  title: string;
  days: number[];
  createdAt: number;
  checks: string[];
}

/** ms を日本時間の YYYY-MM-DD に */
export const jstDate = (ms: number): string => jstToday(new Date(ms));

const weekdayOf = (key: string): number => new Date(`${key}T00:00:00Z`).getUTCDay();

const within = (key: string, today: string, days: number): boolean => {
  const diff = daysBetween(key, today);
  return !Number.isNaN(diff) && diff >= 0 && diff <= days;
};

/** 連続日数（昨日からさかのぼる。今日は含めない） */
function streakBefore(doneDays: Set<string>, today: string): number {
  let n = 0;
  while (n < ACTIVE_DAYS) {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - (n + 1));
    if (!doneDays.has(d.toISOString().slice(0, 10))) break;
    n += 1;
  }
  return n;
}

/**
 * 今夜の文面を決める。
 * 今日すでに試行（やった記録）か「決めたこと」のチェックがある → null
 * 直近30日に試行・チェック・とびつきの登録が1回もない → null
 */
export function buildReminder(tries: TryLike[], habits: HabitLike[], today: string): string | null {
  const doneDays = new Set(tries.filter((t) => t.doneAt !== null).map((t) => jstDate(t.doneAt as number)));
  const checkDays = habits.flatMap((h) => h.checks);
  if (doneDays.has(today) || checkDays.includes(today)) return null;

  const active =
    Array.from(doneDays).some((d) => within(d, today, ACTIVE_DAYS)) ||
    checkDays.some((d) => within(d, today, ACTIVE_DAYS)) ||
    tries.some((t) => within(jstDate(t.createdAt), today, ACTIVE_DAYS));
  if (!active) return null;

  // 1. 今日やると決めた一歩（予定の早い順）
  const open = tries.filter((t) => t.doneAt === null && t.planAt !== null).sort((a, b) => (a.planAt as number) - (b.planAt as number));
  const planned = open.find((t) => jstDate(t.planAt as number) === today);
  if (planned) return `今日の一歩「${planned.firstStep}」、まだ記録がありません。うまくいかなくても、やれば1試行です。`;

  // 2. 予定を過ぎたままの一歩（1週間以内）
  const overdue = open.find((t) => {
    const d = jstDate(t.planAt as number);
    return d < today && within(d, today, OVERDUE_DAYS);
  });
  if (overdue) return `予定を過ぎた一歩「${overdue.firstStep}」があります。今やるか、延期するか決めましょう。`;

  // 3. 今日やる日の「決めたこと」
  const habit = habits.find((h) => h.days.includes(weekdayOf(today)) && jstDate(h.createdAt) <= today);
  if (habit) return `決めたこと「${habit.title}」、今日はできましたか？ やったらチェックしましょう。`;

  // 4. 予定はないが、今日の試行がまだ
  const streak = streakBefore(doneDays, today);
  return streak >= 2
    ? `${streak}日連続で試行中。今日も小さな一歩で、とびついてみませんか？`
    : '今日の試行はまだ0回。失敗も1回に数えます。小さな一歩、とびついてみませんか？';
}
