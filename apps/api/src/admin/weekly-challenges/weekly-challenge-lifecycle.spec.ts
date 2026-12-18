import { afterWeeklySave, assignWeek, refuseDeletePublished, validateWeeklyLock } from './weekly-challenge-lifecycle';
import { upcomingWeek, weekOf } from '../../app-api/weekly-challenge/weekly-challenge.rules';

const run = (input: Record<string, unknown>, current: Record<string, unknown> | null, values: Record<string, unknown> = {}) => {
  const errors: Record<string, string[]> = {};
  validateWeeklyLock({ prisma: {} as never }, {
    data: {}, files: {}, input, current,
    values: { ...(current ?? {}), ...input, ...values },
    add: (f, m) => void (errors[f] ??= []).push(m),
  });
  return errors;
};
const day = 86_400_000;
const start = new Date(Date.now() + 3600_000);
const base = { id: 4, title: 'Week', weekStartDate: start, weekEndDate: new Date(start.getTime() + 6 * day), lessonId: 7, status: 1 };

describe('weekly challenge admin lock', () => {
  it('gives a new challenge the upcoming Monday 00:00 to Sunday 23:59:59, Romania time', () => {
    // Thursday 18 Dec 2026, 10:00 UTC → Monday 21 Dec 00:00 (UTC+2) to Sunday 27 Dec 23:59:59.
    const week = upcomingWeek(new Date('2026-12-18T10:00:00Z'));
    expect(week.start.toISOString()).toBe('2026-12-20T22:00:00.000Z');
    expect(week.end.toISOString()).toBe('2026-12-27T21:59:59.000Z');
    // On a Monday (Romania time), it is the following Monday, never the week already running.
    expect(upcomingWeek(new Date('2026-12-20T22:30:00Z')).start.toISOString()).toBe('2026-12-27T22:00:00.000Z');
    // Summer time (UTC+3), and a week across the change back to winter time (Sunday 25 Oct 2026).
    expect(upcomingWeek(new Date('2026-07-01T12:00:00Z')).start.toISOString()).toBe('2026-07-05T21:00:00.000Z');
    const across = upcomingWeek(new Date('2026-10-15T12:00:00Z'));
    expect([across.start.toISOString(), across.end.toISOString()]).toEqual(['2026-10-18T21:00:00.000Z', '2026-10-25T21:59:59.000Z']);
    expect(weekOf(new Date('2026-12-24T12:00:00Z')).start.toISOString()).toBe('2026-12-20T22:00:00.000Z');
  });

  it('sets the week on create and never lets the admin choose or change it', () => {
    const data: Record<string, unknown> = {};
    const values: Record<string, unknown> = {};
    const errors: Record<string, string[]> = {};
    const add = (f: string, m: string) => void (errors[f] ??= []).push(m);
    assignWeek({ data, values, input: {}, files: {}, current: null, add }, new Date('2026-12-18T10:00:00Z'));
    expect(data).toEqual({ week_start_date: '2026-12-20T22:00:00.000Z', week_end_date: '2026-12-27T21:59:59.000Z' });
    expect(values.weekStartDate).toEqual(new Date('2026-12-20T22:00:00Z'));
    expect(errors).toEqual({});
    assignWeek({ data: {}, values: {}, input: { weekStartDate: '2026-12-22T00:00:00Z' }, files: {}, current: null, add });
    expect(errors.weekStartDate[0]).toMatch(/set automatically/);
    const kept: Record<string, string[]> = {};
    const current = { id: 4, weekStartDate: new Date('2026-12-20T22:00:00Z'), weekEndDate: new Date('2026-12-27T21:59:59Z') };
    assignWeek({ data: {}, values: {}, input: { weekStartDate: '2026-12-20T22:00:00.000Z' }, files: {}, current, add: (f, m) => void (kept[f] ??= []).push(m) });
    expect(kept).toEqual({});
  });

  it('lets a Draft change everything', () => {
    expect(run({ title: 'New', exerciseIds: [1] }, { ...base, status: 0 })).toEqual({});
  });

  it('locks a published challenge: no edit, no extension, no exercises, not back to Draft; closing only', () => {
    expect(Object.keys(run({ title: 'New' }, base))).toEqual(['title']);
    expect(Object.keys(run({ weekEndDate: new Date(base.weekEndDate.getTime() + day) }, base))).toEqual(['weekEndDate']);
    expect(Object.keys(run({ exerciseIds: [1, 2] }, base))).toEqual(['exerciseIds']);
    expect(run({ status: 0 }, base).status[0]).toMatch(/only be closed/);
    expect(run({ status: 2 }, base)).toEqual({});
    // A field sent unchanged is fine.
    expect(run({ title: 'Week', status: 2 }, base)).toEqual({});
  });

  it('keeps a closed challenge final, even if nobody played it', () => {
    const closed = { ...base, status: 2 };
    expect(run({ status: 1 }, closed).status[0]).toMatch(/final/);
    expect(run({ status: 0 }, closed).status[0]).toMatch(/final/);
    expect(Object.keys(run({ title: 'Again' }, closed))).toEqual(['title']);
  });

  it('refuses deleting a published challenge', () => {
    expect(() => refuseDeletePublished({ status: 1 })).toThrow(/close it instead/);
    expect(() => refuseDeletePublished({ status: 0 })).not.toThrow();
  });

  it('ends the sessions in progress when a challenge is closed, once', async () => {
    const calls: string[] = [];
    const prisma = {
      $queryRawUnsafe: async () => [{ ok: true }],
      $transaction: async (fn: (tx: any) => any) =>
        fn({
          $queryRaw: async (s: TemplateStringsArray) => (calls.push(s.join('?')), [{ id: 9n, paused: false, gap_seconds: 12, used_seconds: 100, window_left: 3600 }]),
          $executeRaw: async (s: TemplateStringsArray) => (calls.push(s.join('?')), 1),
        }),
    };
    await afterWeeklySave({ prisma: prisma as never }, 4n, { status: 2 }, { status: 1 });
    expect(calls.filter((c) => c.includes('UPDATE weekly_challenge_sessions SET status'))).toHaveLength(1);
    // The 12 s since the last call (time away, 60 s at most) are credited to the exercise on screen.
    expect(calls.some((c) => c.includes('UPDATE weekly_challenge_session_items SET time_spent_seconds'))).toBe(true);
    calls.length = 0;
    await afterWeeklySave({ prisma: prisma as never }, 4n, { status: 2 }, { status: 2 });
    await afterWeeklySave({ prisma: prisma as never }, 4n, { title: 'x' }, { status: 1 });
    expect(calls).toEqual([]);
  });
});
