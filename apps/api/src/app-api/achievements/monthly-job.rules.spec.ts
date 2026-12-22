import { METRIC_KEYS } from './monthly-achievements.rules';
import { ConfigForRun, CRITERIA, criteriaErrors, rank, selectWinners, StudentMonth, validCriteria } from './monthly-job.rules';

const base: Omit<StudentMonth, 'accountId'> = {
  xp: 0, activeDays: 0, seconds: 0, lastAt: 0, answers: 0, firstTry: 0, trainingRuns: 0, trainingXp: 0, trainingSeconds: 0, weeklyDone: 0, weeklyXp: 0,
  weeklySeconds: 0, puzzleRuns: 0, puzzleXp: 0, puzzleSeconds: 0, lessonsDistinct: 0, lessonXp: 0, lessonSeconds: 0, lessonAnswers: 0, lessonFirstTry: 0,
  previousXp: 0, shadows: 0, lastShadowAt: null,
};
const st = (id: number, o: Partial<StudentMonth> = {}): StudentMonth => ({ ...base, accountId: BigInt(id), ...o });
const proposed = (k: (typeof METRIC_KEYS)[number]) => Object.fromEntries(CRITERIA[k].map((d) => [d.key, d.proposed]));
const cfg = (id: number, metricKey: (typeof METRIC_KEYS)[number], o: Partial<ConfigForRun> = {}): ConfigForRun => ({
  id: BigInt(id), metricKey, priority: id, active: true, winnerCount: 3, criteria: proposed(metricKey), ...o,
});

describe('monthly job: rules', () => {
  it('every title has thresholds with proposed defaults inside their limits', () => {
    expect(Object.keys(CRITERIA).sort()).toEqual([...METRIC_KEYS].sort());
    for (const k of METRIC_KEYS) {
      expect(CRITERIA[k].length).toBeGreaterThan(0);
      expect(criteriaErrors(k, proposed(k))).toEqual({});
    }
  });

  it('thresholds: all keys, whole numbers within limits, nothing else', () => {
    expect(criteriaErrors('best_achiever', { minXp: 300 })).toEqual({ minActiveDays: 'Minimum active days is required' });
    expect(criteriaErrors('best_achiever', { minXp: 1.5, minActiveDays: 4 }).minXp).toMatch(/whole number/);
    expect(criteriaErrors('best_achiever', { minXp: 0, minActiveDays: 40 })).toEqual({
      minXp: 'Minimum XP must be between 1 and 100000',
      minActiveDays: 'Minimum active days must be between 1 and 31',
    });
    expect(criteriaErrors('best_achiever', { minXp: 300, minActiveDays: 4, extra: 1 }).extra).toMatch(/not a threshold/);
    expect(criteriaErrors('best_achiever', '300').criteria).toBeDefined();
    expect(validCriteria('best_achiever', {})).toBeNull();
    expect(validCriteria('best_achiever', { minXp: 300 })).toBeNull();
    expect(validCriteria('best_achiever', { minXp: 300, minActiveDays: 4 })).toEqual({ minXp: 300, minActiveDays: 4 });
  });

  it('every threshold must be met', () => {
    const r = selectWinners([cfg(1, 'best_achiever')], [st(1, { xp: 300, activeDays: 4 }), st(2, { xp: 299, activeDays: 10 }), st(3, { xp: 900, activeDays: 3 })]);
    expect(r[0].eligible).toBe(1);
    expect(r[0].winners).toEqual([{ accountId: 1n, rank: 1, value: 300 }]);
  });

  it('winnerCount is a strict cap, never a target; zero winners is valid', () => {
    const many = [1, 2, 3, 4, 5].map((i) => st(i, { xp: 1000 + i, activeDays: 5 }));
    expect(selectWinners([cfg(1, 'best_achiever', { winnerCount: 2 })], many)[0].winners.map((w) => w.accountId)).toEqual([5n, 4n]);
    const none = selectWinners([cfg(1, 'best_achiever', { winnerCount: 5 })], [st(1, { xp: 10, activeDays: 1 })]);
    expect([none[0].eligible, none[0].winners]).toEqual([0, []]);
  });

  it('one reward per student per month: priority order, already rewarded skipped, cap not filled by weaker students', () => {
    const s = [st(1, { xp: 2000, activeDays: 12 }), st(2, { xp: 400, activeDays: 9 }), st(3, { xp: 100, activeDays: 8 })];
    const r = selectWinners([cfg(2, 'challenger_of_month', { winnerCount: 1, priority: 8 }), cfg(1, 'best_achiever', { winnerCount: 1, priority: 1 })], s);
    expect(r.map((x) => x.metricKey)).toEqual(['best_achiever', 'challenger_of_month']);
    expect(r[0].winners.map((w) => w.accountId)).toEqual([1n]);
    // Most Consistent: student 1 (12 days) is taken, so the next one (9 days) wins.
    expect(r[1].winners).toEqual([{ accountId: 2n, rank: 1, value: 9 }]);
    expect(r[1].alreadyRewarded).toBe(1);
    // A reward that already exists in the month counts too.
    expect(selectWinners([cfg(1, 'best_achiever', { winnerCount: 1 })], s, [1n])[0].winners.map((w) => w.accountId)).toEqual([2n]);
  });

  it('inactive titles and titles without valid thresholds are skipped', () => {
    const s = [st(1, { xp: 2000, activeDays: 12 })];
    const r = selectWinners([cfg(1, 'best_achiever', { active: false }), cfg(2, 'challenger_of_month', { criteria: {} }), cfg(3, 'best_shadow_finder', { criteria: { minShadows: 0 } })], s);
    expect(r.map((x) => [x.metricKey, x.skipped, x.winners.length])).toEqual([
      ['best_achiever', 'inactive', 0],
      ['challenger_of_month', 'no_thresholds', 0],
      ['best_shadow_finder', 'no_thresholds', 0],
    ]);
  });

  it('ties: the title\'s own tie-breaker, then less time, earlier last session, smaller account id', () => {
    // Puzzle Mix: equal XP → more runs; equal → less time; equal → earlier last session; equal → smaller id.
    const order = rank('best_puzzle_mixer', [
      st(9, { puzzleXp: 200, puzzleRuns: 3, puzzleSeconds: 100, lastAt: 5 }),
      st(8, { puzzleXp: 200, puzzleRuns: 3, puzzleSeconds: 100, lastAt: 5 }),
      st(7, { puzzleXp: 200, puzzleRuns: 3, puzzleSeconds: 100, lastAt: 1 }),
      st(6, { puzzleXp: 200, puzzleRuns: 3, puzzleSeconds: 50, lastAt: 9 }),
      st(5, { puzzleXp: 200, puzzleRuns: 4, puzzleSeconds: 999, lastAt: 9 }),
      st(4, { puzzleXp: 250, puzzleRuns: 3, puzzleSeconds: 999, lastAt: 9 }),
    ]);
    expect(order.map((s) => Number(s.accountId))).toEqual([4, 5, 6, 7, 8, 9]);
    // Shadow Finder: equal Shadows → the one who got there first.
    expect(rank('best_shadow_finder', [st(1, { shadows: 3, lastShadowAt: 200 }), st(2, { shadows: 3, lastShadowAt: 100 })]).map((s) => Number(s.accountId))).toEqual([2, 1]);
  });

  it('each title counts what it should', () => {
    const one = (k: (typeof METRIC_KEYS)[number], s: StudentMonth, criteria = proposed(k)) => selectWinners([cfg(1, k, { criteria })], [s])[0].winners;
    expect(one('training_champion', st(1, { trainingRuns: 4, trainingXp: 150 }))).toEqual([{ accountId: 1n, rank: 1, value: 150 }]);
    expect(one('training_champion', st(1, { trainingRuns: 3, trainingXp: 999 }))).toEqual([]);
    expect(one('finest_weekly_challenger', st(1, { weeklyDone: 2, weeklyXp: 20 }))).toHaveLength(1);
    expect(one('best_puzzle_mixer', st(1, { puzzleRuns: 3, puzzleXp: 149 }))).toEqual([]);
    // Performer: distinct lessons, not sessions.
    expect(one('performer_of_month', st(1, { lessonsDistinct: 2, lessonXp: 900 }))).toEqual([]);
    expect(one('performer_of_month', st(1, { lessonsDistinct: 3, lessonXp: 200 }))).toHaveLength(1);
    expect(one('best_focused_student', st(1, { answers: 60, firstTry: 42 }))).toEqual([{ accountId: 1n, rank: 1, value: 70 }]);
    expect(one('best_focused_student', st(1, { answers: 59, firstTry: 59 }))).toEqual([]);
    // Improver: a real base, a real month, a clear growth (10 → 100 never wins).
    expect(one('improver_of_month', st(1, { previousXp: 200, xp: 300 }))).toEqual([{ accountId: 1n, rank: 1, value: 50 }]);
    expect(one('improver_of_month', st(1, { previousXp: 10, xp: 1000 }))).toEqual([]);
    expect(one('improver_of_month', st(1, { previousXp: 400, xp: 450 }))).toEqual([]);
    expect(one('challenger_of_month', st(1, { activeDays: 8 }))).toEqual([{ accountId: 1n, rank: 1, value: 8 }]);
    expect(one('best_shadow_finder', st(1, { shadows: 3, lastShadowAt: 1 }))).toEqual([{ accountId: 1n, rank: 1, value: 3 }]);
  });
});
