import { afterWeeklySave, refuseDeletePublished, validateWeeklyLock } from './weekly-challenge-lifecycle';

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
  it('allows a window of 7 days at most, starting at any time', () => {
    expect(run({ title: 'A', weekStartDate: start, weekEndDate: new Date(start.getTime() + 7 * day), status: 0 }, null)).toEqual({});
    const long = run({ title: 'A', weekStartDate: start, weekEndDate: new Date(start.getTime() + 7 * day + 60_000), status: 0 }, null);
    expect(long.weekEndDate[0]).toMatch(/7 days at most/);
  });

  it('lets a Draft change everything', () => {
    expect(run({ title: 'New', lessonId: 8, exerciseIds: [1] }, { ...base, status: 0 })).toEqual({});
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
