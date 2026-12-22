import { METRIC_KEYS } from './monthly-achievements.rules';
import {
  buildStudents, ConfigForRun, CRITERIA, criteriaErrors, lessonGrade, PROPOSED_ORDER, PROPOSED_WINNERS, proposedCriteria, rank, selectWinners, SessionRow,
  StudentMonth, validCriteria,
} from './monthly-job.rules';

type Key = (typeof METRIC_KEYS)[number];
const base: Omit<StudentMonth, 'accountId'> = {
  xp: 0, answers: 0, firstTry: 0, seconds: 0, lastAt: 0, activeDays: 0, monthParts: 0, longestStreak: 0, trainingRuns: 0, trainingAnswers: 0,
  trainingFirstTry: 0, trainingCorrect: 0, trainingSeconds: 0, puzzleRuns: 0, puzzleXp: 0, puzzleAnswers: 0, puzzleCorrect: 0, puzzleSeconds: 0,
  lessons: 0, averageGrade: 0, lessonXp: 0, lessonSeconds: 0, weeklyOffered: 0, weeklySolved: 0, weeklySolvedFirstTry: 0, weeklySeconds: 0,
  weeklyLastSolvedAt: null, previousAnswers: 0, previousFirstTry: 0, shadows: 0, lastShadowAt: null,
};
const st = (id: number, o: Partial<StudentMonth> = {}): StudentMonth => ({ ...base, accountId: BigInt(id), ...o });
const cfg = (id: number, metricKey: Key, o: Partial<ConfigForRun> = {}): ConfigForRun => ({
  id: BigInt(id), metricKey, priority: id, active: true, winnerCount: 3, criteria: proposedCriteria(metricKey), ...o,
});
const winners = (k: Key, s: StudentMonth[], o: Partial<ConfigForRun> = {}) => selectWinners([cfg(1, k, o)], s)[0].winners;
const row = (id: number, o: Partial<SessionRow>): SessionRow => ({
  accountId: BigInt(id), kind: 'lesson', month: 'current', endedAt: 1, day: 1, lessonId: null, answers: 0, firstTry: 0, correct: 0, xp: 0, seconds: 0, ...o,
});

describe('monthly job: rules', () => {
  it('every title has thresholds with agreed values inside their limits, a winner count and a place in the order', () => {
    expect(Object.keys(CRITERIA).sort()).toEqual([...METRIC_KEYS].sort());
    expect([...PROPOSED_ORDER].sort()).toEqual([...METRIC_KEYS].sort());
    for (const k of METRIC_KEYS) {
      expect(criteriaErrors(k, proposedCriteria(k))).toEqual({});
      expect(PROPOSED_WINNERS[k]).toBeGreaterThan(0);
    }
    expect(PROPOSED_WINNERS).toMatchObject({ best_focused_student: 1, improver_of_month: 1, best_shadow_finder: 1, best_achiever: 3, challenger_of_month: 3 });
  });

  it('thresholds: all keys, numbers on their step within limits, nothing else', () => {
    expect(criteriaErrors('best_achiever', { minXp: 300 })).toEqual({ minActiveDays: 'Minimum active days is required' });
    expect(criteriaErrors('best_achiever', { minXp: 1.5, minActiveDays: 4 }).minXp).toMatch(/whole number/);
    expect(criteriaErrors('best_achiever', { minXp: 0, minActiveDays: 40 })).toEqual({
      minXp: 'Minimum XP must be between 1 and 100000',
      minActiveDays: 'Minimum active days must be between 1 and 31',
    });
    expect(criteriaErrors('best_achiever', { minXp: 300, minActiveDays: 4, extra: 1 }).extra).toMatch(/not a threshold/);
    // The lesson grade takes one decimal.
    expect(criteriaErrors('performer_of_month', { minLessons: 4, minAverageGrade: 8.5 })).toEqual({});
    expect(criteriaErrors('performer_of_month', { minLessons: 4, minAverageGrade: 8.55 }).minAverageGrade).toMatch(/one decimal/);
    expect(criteriaErrors('finest_weekly_challenger', { minSolved: 3, maxMissed: 0 })).toEqual({});
    expect(validCriteria('best_achiever', {})).toBeNull();
    expect(validCriteria('best_achiever', { minXp: 300, minActiveDays: 4 })).toEqual({ minXp: 300, minActiveDays: 4 });
  });

  it('builds the month: active days with answers only, parts of the month, longest run, each lesson\'s best grade', () => {
    const [s] = buildStudents(
      [
        row(1, { kind: 'lesson', lessonId: 7n, day: 1, answers: 10, firstTry: 5, correct: 10, xp: 75, seconds: 100, endedAt: 10 }),
        row(1, { kind: 'lesson', lessonId: 7n, day: 2, answers: 10, firstTry: 9, correct: 10, xp: 95, seconds: 100, endedAt: 20 }),
        row(1, { kind: 'lesson', lessonId: 8n, day: 3, answers: 10, firstTry: 7, correct: 9, xp: 80, seconds: 100, endedAt: 30 }),
        row(1, { kind: 'training', day: 9, answers: 15, firstTry: 8, correct: 12, xp: 100, seconds: 300, endedAt: 40 }),
        row(1, { kind: 'puzzle_mix', day: 23, answers: 0, endedAt: 50 }), // opened, nothing answered: no active day
        row(1, { kind: 'lesson', lessonId: 9n, month: 'previous', day: 5, answers: 20, firstTry: 10, correct: 20, xp: 150 }),
      ],
      [{ accountId: 1n, offered: 4, solved: 3, solvedFirstTry: 2, seconds: 90, lastSolvedAt: 60 }],
      [{ accountId: 1n, count: 2, lastAt: 70 }],
    );
    expect(s).toMatchObject({
      xp: 350, answers: 45, firstTry: 29, activeDays: 4, monthParts: 2, longestStreak: 3, lastAt: 50,
      trainingRuns: 1, trainingAnswers: 15, trainingFirstTry: 8, trainingCorrect: 12, puzzleRuns: 1,
      lessons: 2, averageGrade: 8, // lesson 7: best of 5.0 and 9.0 = 9.0; lesson 8: 7.0 → 8.0
      weeklyOffered: 4, weeklySolved: 3, previousAnswers: 20, previousFirstTry: 10, shadows: 2,
    });
    expect(lessonGrade(0, 10)).toBe(1);
    expect(lessonGrade(10, 10)).toBe(10);
    // Only the month before: not a student of this month.
    expect(buildStudents([row(2, { month: 'previous', answers: 5 })], [], [])).toEqual([]);
  });

  it('each title is decided on its own: a student can win several titles', () => {
    const star = st(1, { xp: 2000, activeDays: 12, monthParts: 4, answers: 200, firstTry: 180 });
    const r = selectWinners([cfg(1, 'best_achiever', { winnerCount: 1 }), cfg(2, 'challenger_of_month', { winnerCount: 1 }), cfg(3, 'best_focused_student')], [star, st(2, { xp: 400, activeDays: 9, monthParts: 4 })]);
    expect(r.map((x) => x.winners.map((w) => w.accountId))).toEqual([[1n], [1n], [1n]]);
    // Never the same title twice in a month (an allocation that already exists), and the cap counts it.
    const others = [star, st(2, { xp: 400, activeDays: 9 }), st(3, { xp: 350, activeDays: 9 })];
    const given = new Map([['best_achiever' as Key, new Set(['1'])]]);
    const full = selectWinners([cfg(1, 'best_achiever', { winnerCount: 1 })], others, given);
    expect([full[0].winners, full[0].alreadyRewarded]).toEqual([[], 1]);
    const room = selectWinners([cfg(1, 'best_achiever', { winnerCount: 2 })], others, given);
    expect(room[0].winners).toEqual([{ accountId: 2n, rank: 2, value: 400 }]);
  });

  it('winnerCount is a strict cap, never a target; zero winners is valid; inactive or unset titles are skipped', () => {
    const many = [1, 2, 3, 4, 5].map((i) => st(i, { xp: 1000 + i, activeDays: 5 }));
    expect(winners('best_achiever', many, { winnerCount: 2 }).map((w) => w.accountId)).toEqual([5n, 4n]);
    expect(winners('best_achiever', [st(1, { xp: 10, activeDays: 1 })], { winnerCount: 5 })).toEqual([]);
    const r = selectWinners([cfg(1, 'best_achiever', { active: false }), cfg(2, 'challenger_of_month', { criteria: {} })], many);
    expect(r.map((x) => x.skipped)).toEqual(['inactive', 'no_thresholds']);
  });

  it('Best Achiever: XP and active days; ties by first-try accuracy, then less time', () => {
    expect(winners('best_achiever', [st(1, { xp: 300, activeDays: 4 }), st(2, { xp: 299, activeDays: 9 }), st(3, { xp: 900, activeDays: 3 })])).toEqual([{ accountId: 1n, rank: 1, value: 300 }]);
    const order = rank('best_achiever', [st(1, { xp: 500, answers: 10, firstTry: 5, seconds: 1 }), st(2, { xp: 500, answers: 10, firstTry: 8, seconds: 9 }), st(3, { xp: 500, answers: 10, firstTry: 8, seconds: 5 })]);
    expect(order.map((s) => Number(s.accountId))).toEqual([3, 2, 1]);
  });

  it('Training Champion: correct answers (after a mistake = ½) with runs and accuracy floors', () => {
    expect(winners('training_champion', [st(1, { trainingRuns: 4, trainingAnswers: 50, trainingCorrect: 30, trainingFirstTry: 20 })])).toEqual([{ accountId: 1n, rank: 1, value: 25 }]);
    expect(winners('training_champion', [st(1, { trainingRuns: 3, trainingAnswers: 50, trainingCorrect: 40, trainingFirstTry: 40 })])).toEqual([]); // runs
    expect(winners('training_champion', [st(1, { trainingRuns: 9, trainingAnswers: 100, trainingCorrect: 55, trainingFirstTry: 55 })])).toEqual([]); // 55% accuracy
    expect(winners('training_champion', [st(1, { trainingRuns: 4, trainingAnswers: 40, trainingCorrect: 29, trainingFirstTry: 29 })])).toEqual([]); // 29 correct
  });

  it('Finest Weekly Challenger: challenges solved, at most one missed; ties by first-try solves', () => {
    expect(winners('finest_weekly_challenger', [st(1, { weeklyOffered: 4, weeklySolved: 3 })])).toEqual([{ accountId: 1n, rank: 1, value: 3 }]);
    expect(winners('finest_weekly_challenger', [st(1, { weeklyOffered: 5, weeklySolved: 3 })])).toEqual([]); // 2 missed
    expect(winners('finest_weekly_challenger', [st(1, { weeklyOffered: 2, weeklySolved: 2 })])).toEqual([]); // only 2 solved
    const order = rank('finest_weekly_challenger', [st(1, { weeklySolved: 4, weeklySolvedFirstTry: 2 }), st(2, { weeklySolved: 4, weeklySolvedFirstTry: 4 })]);
    expect(order.map((s) => Number(s.accountId))).toEqual([2, 1]);
  });

  it('Best Puzzle Mixer: Puzzle Mix XP with runs, XP and accuracy floors', () => {
    expect(winners('best_puzzle_mixer', [st(1, { puzzleRuns: 3, puzzleXp: 150, puzzleAnswers: 20, puzzleCorrect: 12 })])).toEqual([{ accountId: 1n, rank: 1, value: 150 }]);
    expect(winners('best_puzzle_mixer', [st(1, { puzzleRuns: 3, puzzleXp: 900, puzzleAnswers: 100, puzzleCorrect: 59 })])).toEqual([]);
  });

  it('Performer of the Month: average lesson grade over enough different lessons', () => {
    expect(winners('performer_of_month', [st(1, { lessons: 4, averageGrade: 8 }), st(2, { lessons: 9, averageGrade: 7.9 }), st(3, { lessons: 3, averageGrade: 10 })])).toEqual([{ accountId: 1n, rank: 1, value: 8 }]);
    const order = rank('performer_of_month', [st(1, { lessons: 4, averageGrade: 9 }), st(2, { lessons: 6, averageGrade: 9 }), st(3, { lessons: 4, averageGrade: 9.5 })]);
    expect(order.map((s) => Number(s.accountId))).toEqual([3, 2, 1]);
  });

  it('Best Focused Student: first-try share over enough exercises and days', () => {
    expect(winners('best_focused_student', [st(1, { answers: 80, firstTry: 60, activeDays: 4 })])).toEqual([{ accountId: 1n, rank: 1, value: 75 }]);
    expect(winners('best_focused_student', [st(1, { answers: 79, firstTry: 79, activeDays: 9 })])).toEqual([]);
    expect(winners('best_focused_student', [st(1, { answers: 200, firstTry: 190, activeDays: 3 })])).toEqual([]);
  });

  it('Improver of the Month: accuracy gain with enough exercises in both months', () => {
    // 50% → 70%: +20 points.
    expect(winners('improver_of_month', [st(1, { answers: 40, firstTry: 28, previousAnswers: 40, previousFirstTry: 20, activeDays: 3 })])).toEqual([{ accountId: 1n, rank: 1, value: 20 }]);
    // More work but not better: no.
    expect(winners('improver_of_month', [st(1, { answers: 400, firstTry: 200, previousAnswers: 40, previousFirstTry: 20, activeDays: 20 })])).toEqual([]);
    // Too little the month before, or still below 60%: no.
    expect(winners('improver_of_month', [st(1, { answers: 50, firstTry: 45, previousAnswers: 10, previousFirstTry: 1, activeDays: 5 })])).toEqual([]);
    expect(winners('improver_of_month', [st(1, { answers: 50, firstTry: 29, previousAnswers: 50, previousFirstTry: 10, activeDays: 5 })])).toEqual([]);
  });

  it('Most Consistent: active days spread over the whole month; ties by the longest run', () => {
    expect(winners('challenger_of_month', [st(1, { activeDays: 8, monthParts: 4 })])).toEqual([{ accountId: 1n, rank: 1, value: 8 }]);
    expect(winners('challenger_of_month', [st(1, { activeDays: 20, monthParts: 3 })])).toEqual([]);
    const order = rank('challenger_of_month', [st(1, { activeDays: 10, longestStreak: 3 }), st(2, { activeDays: 10, longestStreak: 6 })]);
    expect(order.map((s) => Number(s.accountId))).toEqual([2, 1]);
  });

  it('Best Shadow Finder: Shadows unlocked; equal: the first to reach them', () => {
    expect(winners('best_shadow_finder', [st(1, { shadows: 3, lastShadowAt: 200 }), st(2, { shadows: 3, lastShadowAt: 100 }), st(3, { shadows: 2, lastShadowAt: 1 })], { winnerCount: 3 }).map((w) => w.accountId)).toEqual([2n, 1n]);
  });

  it('a remaining tie is settled by less time, the earlier last activity, then the account id', () => {
    const order = rank('best_puzzle_mixer', [
      st(9, { puzzleXp: 200, puzzleAnswers: 10, puzzleCorrect: 8, puzzleSeconds: 100, lastAt: 5 }),
      st(8, { puzzleXp: 200, puzzleAnswers: 10, puzzleCorrect: 8, puzzleSeconds: 100, lastAt: 5 }),
      st(7, { puzzleXp: 200, puzzleAnswers: 10, puzzleCorrect: 8, puzzleSeconds: 100, lastAt: 1 }),
      st(6, { puzzleXp: 200, puzzleAnswers: 10, puzzleCorrect: 8, puzzleSeconds: 50, lastAt: 9 }),
      st(5, { puzzleXp: 200, puzzleAnswers: 10, puzzleCorrect: 9, puzzleSeconds: 999, lastAt: 9 }),
      st(4, { puzzleXp: 250, puzzleAnswers: 10, puzzleCorrect: 1, puzzleSeconds: 999, lastAt: 9 }),
    ]);
    expect(order.map((s) => Number(s.accountId))).toEqual([4, 5, 6, 7, 8, 9]);
  });
});
