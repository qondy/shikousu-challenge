// 毎晩21時ごろ（Vercel Cron・UTC 12時）、今日まだ試行・「決めたこと」のチェックがない人に知らせる
import { runCron } from './_push';
import type { Req, Res } from './_push';
import { buildReminder } from './_reminder';
import type { HabitLike, TryLike } from './_reminder';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ms = (v: unknown): number | null => (typeof v === 'number' && v > 0 ? v : null);

export default function handler(req: Req, res: Res): Promise<void> {
  return runCron(req, res, async (db, uid, today) => {
    const user = db.collection('users').doc(uid);
    const [triesSnap, habitsSnap] = await Promise.all([user.collection('tries').get(), user.collection('habits').get()]);
    const tries: TryLike[] = [];
    triesSnap.forEach((d) => {
      const data = d.data();
      const createdAt = ms(data.createdAt);
      if (!createdAt || typeof data.title !== 'string') return;
      tries.push({
        firstStep: typeof data.firstStep === 'string' && data.firstStep ? data.firstStep : data.title,
        createdAt,
        doneAt: ms(data.doneAt),
        planAt: ms(data.planAt),
      });
    });
    const habits: HabitLike[] = [];
    habitsSnap.forEach((d) => {
      const data = d.data();
      const createdAt = ms(data.createdAt);
      if (!createdAt || typeof data.title !== 'string' || !data.title) return;
      const days = Array.isArray(data.days)
        ? (data.days as unknown[]).filter((n): n is number => typeof n === 'number' && n >= 0 && n <= 6)
        : [];
      const checks =
        data.checks && typeof data.checks === 'object'
          ? Object.entries(data.checks as Record<string, unknown>)
              .filter(([k, v]) => v === true && DATE_RE.test(k))
              .map(([k]) => k)
          : [];
      habits.push({ title: data.title, days: days.length ? days : [0, 1, 2, 3, 4, 5, 6], createdAt, checks });
    });
    const body = buildReminder(tries, habits, today);
    if (!body) return null;
    return { title: '試行数チャレンジ', body, tag: 'daily-reminder' };
  });
}
