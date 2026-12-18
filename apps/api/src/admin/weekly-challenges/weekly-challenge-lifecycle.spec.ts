import { afterWeeklySave, assignWeek, isFixed, refuseDeletePublished, validateWeeklyLock } from './weekly-challenge-lifecycle';
import { lifecycleHooks } from '../records/rules/lifecycle';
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

  it('sets the week Monday to Sunday: the upcoming one by default, or the week picked if it has not started', () => {
    const now = new Date('2026-12-18T10:00:00Z'); // Friday
    const week = (input: Record<string, unknown>, current: Record<string, unknown> | null = null) => {
      const data: Record<string, unknown> = {};
      const values: Record<string, unknown> = {};
      const errors: Record<string, string[]> = {};
      assignWeek({ data, values, input, files: {}, current, add: (f, m) => void (errors[f] ??= []).push(m) }, now);
      return { data, values, errors };
    };
    const fresh = week({});
    expect(fresh.data).toEqual({ week_start_date: '2026-12-20T22:00:00.000Z', week_end_date: '2026-12-27T21:59:59.000Z' });
    expect(fresh.values.weekStartDate).toEqual(new Date('2026-12-20T22:00:00Z'));
    // Any day of a later week gives that week's Monday to Sunday.
    expect(week({ weekStartDate: '2027-01-07' }).data).toEqual({ week_start_date: '2027-01-03T22:00:00.000Z', week_end_date: '2027-01-10T21:59:59.000Z' });
    // Not the week running now, not a past one; the end is never sent.
    expect(week({ weekStartDate: '2026-12-16' }).errors.weekStartDate[0]).toMatch(/not started yet/);
    expect(week({ weekEndDate: '2026-12-30' }).errors.weekEndDate[0]).toMatch(/set from the week/);
    // Before it goes live a scheduled one can move to another week; live or closed, it cannot.
    const scheduled = { id: 4, status: 1, weekStartDate: new Date('2026-12-20T22:00:00Z'), weekEndDate: new Date('2026-12-27T21:59:59Z') };
    expect(week({ weekStartDate: '2026-12-29' }, scheduled).data.week_start_date).toBe('2026-12-27T22:00:00.000Z');
    expect(week({ weekStartDate: '2026-12-21T00:00:00Z' }, scheduled)).toEqual({ data: {}, values: {}, errors: {} }); // same week
    const live = { ...scheduled, weekStartDate: new Date('2026-12-13T22:00:00Z'), weekEndDate: new Date('2026-12-20T21:59:59Z') };
    expect(week({ weekStartDate: '2026-12-29' }, live).errors.weekStartDate[0]).toMatch(/live or closed/);
    expect(week({ weekStartDate: '2026-12-29' }, { ...scheduled, status: 2 }).errors.weekStartDate[0]).toMatch(/live or closed/);
    expect([isFixed(scheduled, now), isFixed(live, now), isFixed({ ...scheduled, status: 0 }, now)]).toEqual([false, true, false]);
  });

  it('publishes only a week that has not started; it then goes live by itself', () => {
    const later = new Date(Date.now() + 3 * day);
    expect(run({ status: 1 }, { ...base, status: 0, weekStartDate: later }, { status: 1 })).toEqual({});
    expect(run({ status: 1 }, { ...base, status: 0, weekStartDate: new Date(Date.now() - 60_000) }, { status: 1 }).status[0]).toMatch(/already started/);
    expect(run({ title: 'New', status: 1 }, null, { weekStartDate: new Date(Date.now() - 60_000) }).status[0]).toMatch(/already started/);
  });

  it('edits a scheduled challenge freely until its week starts, then only closes it (shared lifecycle, frozen when live)', async () => {
    const hooks = lifecycleHooks({
      noun: 'weekly challenge', table: 'weekly_challenges', start: 'weekStartDate', end: 'weekEndDate', locked: ['title'],
      activity: [], frozenWhenLive: true, ignore: ['exerciseIds', 'weekStartDate', 'weekEndDate'],
    });
    const check = async (input: Record<string, unknown>, current: Record<string, unknown>) => {
      const errors: Record<string, string[]> = {};
      await hooks.validate!({ prisma: {} as never }, { data: {}, files: {}, input, current, values: { ...current, ...input }, add: (f, m) => void (errors[f] ??= []).push(m) });
      return errors;
    };
    const scheduled = { ...base, weekStartDate: new Date(Date.now() + 2 * day), weekEndDate: new Date(Date.now() + 9 * day) };
    expect(await check({ title: 'Renamed', status: 0 }, scheduled)).toEqual({});
    const live = { ...base, weekStartDate: new Date(Date.now() - day), weekEndDate: new Date(Date.now() + 5 * day) };
    expect(Object.keys(await check({ title: 'Nope' }, live))).toEqual(['title']);
    expect((await check({ weekEndDate: new Date(Date.now() + 6 * day) }, live)).weekEndDate[0]).toMatch(/close it to end it now/);
    expect((await check({ status: 0 }, live)).status[0]).toMatch(/only move from published to closed/);
    expect(await check({ status: 2 }, live)).toEqual({});
  });

  it('keeps a closed challenge final, even if nobody played it', () => {
    const closed = { ...base, status: 2 };
    expect(run({ status: 1 }, closed).status[0]).toMatch(/final/);
    expect(run({ status: 0 }, closed).status[0]).toMatch(/final/);
    expect(Object.keys(run({ title: 'Again' }, closed))).toEqual(['title']);
  });

  it('deletes only a Draft: a published or closed challenge keeps its grade\'s week', () => {
    expect(() => refuseDeletePublished({ status: 1 })).toThrow(/close it instead/);
    expect(() => refuseDeletePublished({ status: 2 })).toThrow(/keeps this week/);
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
