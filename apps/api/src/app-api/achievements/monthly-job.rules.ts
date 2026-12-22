import { MetricKey, METRIC_KEYS } from './monthly-achievements.rules';

/**
 * The monthly job's rules (docs/XP_AND_MONTHLY_REWARDS.md §9), kept free of the database so they can be tested:
 * what each title measures, its thresholds (Admin › Monthly Rewards › Job & thresholds), the ranking with fixed
 * tie-breakers, and the winners. Each title is decided on its own: a student who qualifies for several titles can win
 * each of them in the same month; a title never gives more than its `winnerCount` (a strict cap, never a target) and
 * never gives the same student the same title twice in a month. Zero winners is a valid result.
 *
 * Counted (the service reads it): Lessons, Puzzle Mix, Training Arena and Weekly Challenge sessions that ended in the
 * month (India time) by finishing or by the time limit (not exited); Periodic / Special Arena (campaigns) never.
 * Answers: the Rails attempt rows (status 0 correct without hint, 1 correct with hint, 2 Solution, 3 Skip; retry_count
 * wrong answers before). XP: the answers' base XP (before any Shield). Active day: a day with an ended session that has
 * at least one finished exercise.
 */

/** One threshold of a title: a number between `min` and `max`, in steps of `step` (1 = whole numbers). */
export interface CriterionDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  proposed: number;
}

const c = (key: string, label: string, min: number, max: number, proposed: number, step = 1): CriterionDef => ({ key, label, min, max, step, proposed });
const ACTIVE_DAYS = (proposed: number) => c('minActiveDays', 'Minimum active days', 1, 31, proposed);
const ACCURACY = (proposed: number) => c('minAccuracyPercent', 'Minimum accuracy (% of answers correct)', 1, 100, proposed);

/** The thresholds of each title, with the agreed values (22 Dec) as "proposed". */
export const CRITERIA: Record<MetricKey, CriterionDef[]> = {
  best_achiever: [c('minXp', 'Minimum XP', 1, 100_000, 300), ACTIVE_DAYS(4)],
  training_champion: [c('minRuns', 'Minimum Training Arena runs', 1, 500, 4), c('minCorrect', 'Minimum correct answers', 1, 10_000, 30), ACCURACY(60)],
  finest_weekly_challenger: [c('minSolved', 'Minimum weekly challenges solved', 1, 6, 3), c('maxMissed', 'Maximum weekly challenges missed or not solved', 0, 6, 1)],
  best_puzzle_mixer: [c('minRuns', 'Minimum Puzzle Mix runs', 1, 500, 3), c('minXp', 'Minimum Puzzle Mix XP', 1, 100_000, 150), ACCURACY(60)],
  performer_of_month: [c('minLessons', 'Minimum different lessons', 1, 500, 4), c('minAverageGrade', 'Minimum average lesson grade (1–10)', 1, 10, 8, 0.1)],
  best_focused_student: [c('minExercises', 'Minimum exercises', 1, 10_000, 80), c('minFirstTryPercent', 'Minimum correct at the first try (%)', 1, 100, 75), ACTIVE_DAYS(4)],
  improver_of_month: [
    c('minExercisesEachMonth', 'Minimum exercises in each of the two months', 1, 10_000, 40),
    c('minGainPoints', 'Minimum gain in first-try accuracy (points)', 1, 100, 10),
    c('minAccuracyPercent', 'Minimum first-try accuracy this month (%)', 1, 100, 60),
    ACTIVE_DAYS(3),
  ],
  challenger_of_month: [ACTIVE_DAYS(8), c('minMonthParts', 'Active in parts of the month (days 1–7, 8–14, 15–21, 22–end)', 1, 4, 4)],
  best_shadow_finder: [c('minShadows', 'Minimum Shadows unlocked', 1, 100, 3)],
};

/** The agreed order and winner counts (22 Dec), offered by Admin's "Apply proposed settings". */
export const PROPOSED_ORDER: MetricKey[] = [
  'best_achiever', 'training_champion', 'finest_weekly_challenger', 'best_puzzle_mixer', 'performer_of_month',
  'best_focused_student', 'improver_of_month', 'challenger_of_month', 'best_shadow_finder',
];
export const PROPOSED_WINNERS: Record<MetricKey, number> = {
  best_achiever: 3, training_champion: 3, finest_weekly_challenger: 3, best_puzzle_mixer: 3, performer_of_month: 3,
  best_focused_student: 1, improver_of_month: 1, challenger_of_month: 3, best_shadow_finder: 1,
};
export const proposedCriteria = (key: MetricKey): Criteria => Object.fromEntries(CRITERIA[key].map((d) => [d.key, d.proposed]));

export type Criteria = Record<string, number>;

const onStep = (v: number, step: number) => Math.abs(Math.round(v / step) * step - v) < 1e-9;

/** Checks thresholds sent by an admin: every key of the title, numbers on their step within their limits, nothing else. Field → message. */
export function criteriaErrors(metric: MetricKey, input: unknown): Record<string, string> {
  const defs = CRITERIA[metric];
  const errors: Record<string, string> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { criteria: 'Thresholds must be an object of numbers' };
  const value = input as Record<string, unknown>;
  for (const k of Object.keys(value)) if (!defs.some((d) => d.key === k)) errors[k] = `${k} is not a threshold of this title`;
  for (const d of defs) {
    const v = value[d.key];
    if (v === undefined || v === null || v === '') errors[d.key] = `${d.label} is required`;
    else if (typeof v !== 'number' || !Number.isFinite(v) || !onStep(v, d.step)) errors[d.key] = d.step === 1 ? `${d.label} must be a whole number` : `${d.label} must be a number with one decimal at most`;
    else if (v < d.min || v > d.max) errors[d.key] = `${d.label} must be between ${d.min} and ${d.max}`;
  }
  return errors;
}

/** The saved thresholds if complete and valid; null otherwise (the title is then skipped: never given on missing thresholds). */
export function validCriteria(metric: MetricKey, saved: unknown): Criteria | null {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
  if (!Object.keys(saved).length) return null;
  return Object.keys(criteriaErrors(metric, saved)).length ? null : (saved as Criteria);
}

// ------------------------------------------------------------------ what a student did in the month

/** One ended session (finished or stopped by the time limit) with at least its answers counted. */
export interface SessionRow {
  accountId: bigint;
  kind: 'lesson' | 'puzzle_mix' | 'training' | 'weekly';
  /** The month the session belongs to: 'current' or 'previous' (Improver). */
  month: 'current' | 'previous';
  /** When it ended (ms) and its day of the month, India time. */
  endedAt: number;
  day: number;
  lessonId: bigint | null;
  /** Finished exercises (attempt rows), first-try correct (status 0, no retry), correct (status 0 or 1). */
  answers: number;
  firstTry: number;
  correct: number;
  xp: number;
  seconds: number;
}

/** The student's Weekly Challenges of the month (by the challenge's week): offered to them, solved, solved at the first try. */
export interface WeeklyMonth {
  accountId: bigint;
  offered: number;
  solved: number;
  solvedFirstTry: number;
  seconds: number;
  /** When the last solved challenge ended (ms), or null. */
  lastSolvedAt: number | null;
}

export interface StudentMonth {
  accountId: bigint;
  xp: number;
  answers: number;
  firstTry: number;
  seconds: number;
  lastAt: number;
  activeDays: number;
  /** Parts of the month with activity (days 1–7, 8–14, 15–21, 22–end): 0 to 4. */
  monthParts: number;
  longestStreak: number;
  trainingRuns: number;
  trainingAnswers: number;
  trainingFirstTry: number;
  trainingCorrect: number;
  trainingSeconds: number;
  puzzleRuns: number;
  puzzleXp: number;
  puzzleAnswers: number;
  puzzleCorrect: number;
  puzzleSeconds: number;
  lessons: number;
  /** The average of each lesson's best grade of the month (10 × first-try correct ÷ exercises, 1 to 10). */
  averageGrade: number;
  lessonXp: number;
  lessonSeconds: number;
  weeklyOffered: number;
  weeklySolved: number;
  weeklySolvedFirstTry: number;
  weeklySeconds: number;
  weeklyLastSolvedAt: number | null;
  previousAnswers: number;
  previousFirstTry: number;
  shadows: number;
  lastShadowAt: number | null;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : 0);
const round1 = (v: number) => Math.round(v * 10) / 10;
/** The app's lesson grade (Rails LessonFlowReport): 10 × first-try correct ÷ exercises, between 1 and 10. */
export const lessonGrade = (firstTry: number, answers: number) => (answers > 0 ? Math.min(10, Math.max(1, (10 * firstTry) / answers)) : null);
const partOf = (day: number) => (day <= 7 ? 0 : day <= 14 ? 1 : day <= 21 ? 2 : 3);

function longestRun(days: number[]): number {
  let best = 0;
  let run = 0;
  let prev = -10;
  for (const d of [...days].sort((a, b) => a - b)) {
    run = d === prev + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

/** Builds each student's month from their sessions, Weekly Challenges and Shadows (only students with something in the month). */
export function buildStudents(
  sessions: SessionRow[],
  weekly: WeeklyMonth[],
  shadows: Array<{ accountId: bigint; count: number; lastAt: number | null }>,
): StudentMonth[] {
  const ids = new Set<string>();
  for (const s of sessions) if (s.month === 'current') ids.add(String(s.accountId));
  for (const w of weekly) if (w.offered > 0 || w.solved > 0) ids.add(String(w.accountId));
  for (const h of shadows) if (h.count > 0) ids.add(String(h.accountId));
  const out: StudentMonth[] = [];
  for (const id of [...ids].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))) {
    const mine = sessions.filter((s) => String(s.accountId) === id);
    const cur = mine.filter((s) => s.month === 'current');
    const prev = mine.filter((s) => s.month === 'previous');
    const days = [...new Set(cur.filter((s) => s.answers > 0).map((s) => s.day))];
    const sum = (list: SessionRow[], k: 'answers' | 'firstTry' | 'correct' | 'xp' | 'seconds') => list.reduce((n, s) => n + s[k], 0);
    const of = (kind: SessionRow['kind']) => cur.filter((s) => s.kind === kind);
    const training = of('training');
    const puzzle = of('puzzle_mix');
    const lessonRows = of('lesson').filter((s) => s.lessonId != null && s.answers > 0);
    const best = new Map<string, number>();
    for (const s of lessonRows) {
      const g = lessonGrade(s.firstTry, s.answers)!;
      const k = String(s.lessonId);
      best.set(k, Math.max(best.get(k) ?? 0, g));
    }
    const w = weekly.find((x) => String(x.accountId) === id);
    const h = shadows.find((x) => String(x.accountId) === id);
    out.push({
      accountId: BigInt(id),
      xp: sum(cur, 'xp'),
      answers: sum(cur, 'answers'),
      firstTry: sum(cur, 'firstTry'),
      seconds: sum(cur, 'seconds'),
      lastAt: cur.reduce((m, s) => Math.max(m, s.endedAt), 0),
      activeDays: days.length,
      monthParts: new Set(days.map(partOf)).size,
      longestStreak: longestRun(days),
      trainingRuns: training.length,
      trainingAnswers: sum(training, 'answers'),
      trainingFirstTry: sum(training, 'firstTry'),
      trainingCorrect: sum(training, 'correct'),
      trainingSeconds: sum(training, 'seconds'),
      puzzleRuns: puzzle.length,
      puzzleXp: sum(puzzle, 'xp'),
      puzzleAnswers: sum(puzzle, 'answers'),
      puzzleCorrect: sum(puzzle, 'correct'),
      puzzleSeconds: sum(puzzle, 'seconds'),
      lessons: best.size,
      averageGrade: best.size ? round1([...best.values()].reduce((a, b) => a + b, 0) / best.size) : 0,
      lessonXp: sum(of('lesson'), 'xp'),
      lessonSeconds: sum(of('lesson'), 'seconds'),
      weeklyOffered: w?.offered ?? 0,
      weeklySolved: w?.solved ?? 0,
      weeklySolvedFirstTry: w?.solvedFirstTry ?? 0,
      weeklySeconds: w?.seconds ?? 0,
      weeklyLastSolvedAt: w?.lastSolvedAt ?? null,
      previousAnswers: sum(prev, 'answers'),
      previousFirstTry: sum(prev, 'firstTry'),
      shadows: h?.count ?? 0,
      lastShadowAt: h?.lastAt ?? null,
    });
  }
  return out;
}

// ------------------------------------------------------------------ the titles

export const firstTryPercent = (s: StudentMonth) => pct(s.firstTry, s.answers);
export const previousFirstTryPercent = (s: StudentMonth) => pct(s.previousFirstTry, s.previousAnswers);
export const trainingScore = (s: StudentMonth) => s.trainingFirstTry + 0.5 * (s.trainingCorrect - s.trainingFirstTry);
export const trainingAccuracy = (s: StudentMonth) => pct(s.trainingCorrect, s.trainingAnswers);
export const puzzleAccuracy = (s: StudentMonth) => pct(s.puzzleCorrect, s.puzzleAnswers);
export const accuracyGain = (s: StudentMonth) => round1(firstTryPercent(s) - previousFirstTryPercent(s));
export const weeklyMissed = (s: StudentMonth) => Math.max(0, s.weeklyOffered - s.weeklySolved);

/**
 * Per title: the score that ranks (`value`, saved as metric_value), whether every threshold is met, and the order: higher
 * first for each `desc` key; then less time (`seconds`), the earlier last activity (`last`), the smaller account id.
 */
interface MetricDef {
  value: (s: StudentMonth) => number;
  meets: (s: StudentMonth, c: Criteria) => boolean;
  desc: Array<(s: StudentMonth) => number>;
  seconds: (s: StudentMonth) => number;
  last: (s: StudentMonth) => number;
}

const NEVER = Number.MAX_SAFE_INTEGER;

export const METRICS: Record<MetricKey, MetricDef> = {
  /** The most learning achieved: XP of answers in every counted activity. */
  best_achiever: {
    value: (s) => s.xp,
    meets: (s, c) => s.xp >= c.minXp && s.activeDays >= c.minActiveDays,
    desc: [(s) => s.xp, firstTryPercent],
    seconds: (s) => s.seconds,
    last: (s) => s.lastAt,
  },
  /** The best Training Arena player: correct answers (after a mistake = ½), with enough runs and accuracy. */
  training_champion: {
    value: trainingScore,
    meets: (s, c) => s.trainingRuns >= c.minRuns && s.trainingCorrect >= c.minCorrect && trainingAccuracy(s) >= c.minAccuracyPercent,
    desc: [trainingScore, trainingAccuracy],
    seconds: (s) => s.trainingSeconds,
    last: (s) => s.lastAt,
  },
  /** Solves the Weekly Challenge week after week: challenges of the month solved, few missed. */
  finest_weekly_challenger: {
    value: (s) => s.weeklySolved,
    meets: (s, c) => s.weeklySolved >= c.minSolved && weeklyMissed(s) <= c.maxMissed,
    desc: [(s) => s.weeklySolved, (s) => s.weeklySolvedFirstTry],
    seconds: (s) => s.weeklySeconds,
    last: (s) => s.weeklyLastSolvedAt ?? NEVER,
  },
  /** The strongest Puzzle Mix player: Puzzle Mix XP with enough runs and accuracy. */
  best_puzzle_mixer: {
    value: (s) => s.puzzleXp,
    meets: (s, c) => s.puzzleRuns >= c.minRuns && s.puzzleXp >= c.minXp && puzzleAccuracy(s) >= c.minAccuracyPercent,
    desc: [(s) => s.puzzleXp, puzzleAccuracy],
    seconds: (s) => s.puzzleSeconds,
    last: (s) => s.lastAt,
  },
  /** The best lesson results: the average of each lesson's best grade of the month. */
  performer_of_month: {
    value: (s) => s.averageGrade,
    meets: (s, c) => s.lessons >= c.minLessons && s.averageGrade >= c.minAverageGrade,
    desc: [(s) => s.averageGrade, (s) => s.lessons, (s) => s.lessonXp],
    seconds: (s) => s.lessonSeconds,
    last: (s) => s.lastAt,
  },
  /** Careful, focused work: the share of exercises correct at the first try, over enough exercises and days. */
  best_focused_student: {
    value: firstTryPercent,
    meets: (s, c) => s.answers >= c.minExercises && firstTryPercent(s) >= c.minFirstTryPercent && s.activeDays >= c.minActiveDays,
    desc: [firstTryPercent, (s) => s.answers],
    seconds: (s) => s.seconds,
    last: (s) => s.lastAt,
  },
  /** Got better: the gain in first-try accuracy on the month before, with enough exercises in both months. */
  improver_of_month: {
    value: accuracyGain,
    meets: (s, c) =>
      s.answers >= c.minExercisesEachMonth &&
      s.previousAnswers >= c.minExercisesEachMonth &&
      accuracyGain(s) >= c.minGainPoints &&
      firstTryPercent(s) >= c.minAccuracyPercent &&
      s.activeDays >= c.minActiveDays,
    desc: [accuracyGain, (s) => s.answers],
    seconds: (s) => s.seconds,
    last: (s) => s.lastAt,
  },
  /** Learns regularly through the whole month (Most Consistent): active days, spread over the month. */
  challenger_of_month: {
    value: (s) => s.activeDays,
    meets: (s, c) => s.activeDays >= c.minActiveDays && s.monthParts >= c.minMonthParts,
    desc: [(s) => s.activeDays, (s) => s.longestStreak, (s) => s.xp],
    seconds: (s) => s.seconds,
    last: (s) => s.lastAt,
  },
  /** Unlocks the most Shadows; equal: the first to reach them. */
  best_shadow_finder: {
    value: (s) => s.shadows,
    meets: (s, c) => s.shadows >= c.minShadows,
    desc: [(s) => s.shadows],
    seconds: () => 0,
    last: (s) => s.lastShadowAt ?? NEVER,
  },
};

/** The order of the eligible students of a title (deterministic: the account id settles any remaining tie). */
export function rank(metric: MetricKey, students: StudentMonth[]): StudentMonth[] {
  const m = METRICS[metric];
  return [...students].sort((a, b) => {
    for (const k of m.desc) {
      const d = k(b) - k(a);
      if (d) return d;
    }
    return m.seconds(a) - m.seconds(b) || m.last(a) - m.last(b) || (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0);
  });
}

export interface ConfigForRun {
  id: bigint;
  metricKey: MetricKey;
  priority: number;
  active: boolean;
  winnerCount: number;
  criteria: unknown;
}

export type SkipReason = 'inactive' | 'no_thresholds';
export interface TitleResult {
  configId: bigint;
  metricKey: MetricKey;
  skipped: SkipReason | null;
  /** Students who meet every threshold. */
  eligible: number;
  /** Eligible students who already have this title for the month (an allocation that exists): never a second one. */
  alreadyRewarded: number;
  winners: Array<{ accountId: bigint; rank: number; value: number }>;
}

/**
 * The winners of a month. Each title on its own, in priority order: its eligible students in ranking order, skipping
 * those who already have this title for the month, up to `winnerCount` (counting the winners it already has).
 * A student can win several titles.
 * `existing`: the titles already given in the month (metric key → account ids).
 */
export function selectWinners(configs: ConfigForRun[], students: StudentMonth[], existing: Map<MetricKey, Set<string>> = new Map()): TitleResult[] {
  const out: TitleResult[] = [];
  for (const cfg of [...configs].sort((a, b) => a.priority - b.priority || METRIC_KEYS.indexOf(a.metricKey) - METRIC_KEYS.indexOf(b.metricKey))) {
    const result: TitleResult = { configId: cfg.id, metricKey: cfg.metricKey, skipped: null, eligible: 0, alreadyRewarded: 0, winners: [] };
    out.push(result);
    if (!cfg.active) {
      result.skipped = 'inactive';
      continue;
    }
    const criteria = validCriteria(cfg.metricKey, cfg.criteria);
    if (!criteria) {
      result.skipped = 'no_thresholds';
      continue;
    }
    const m = METRICS[cfg.metricKey];
    const given = existing.get(cfg.metricKey) ?? new Set<string>();
    const eligible = rank(cfg.metricKey, students.filter((s) => m.meets(s, criteria)));
    result.eligible = eligible.length;
    result.alreadyRewarded = eligible.filter((s) => given.has(String(s.accountId))).length;
    // The cap counts the winners this title already has in the month.
    const room = Math.max(0, cfg.winnerCount - given.size);
    for (const s of eligible) {
      if (result.winners.length >= room) break;
      if (given.has(String(s.accountId))) continue;
      result.winners.push({ accountId: s.accountId, rank: given.size + result.winners.length + 1, value: m.value(s) });
    }
  }
  return out;
}

/** Failed runs are tried again by the job up to this many attempts; then an admin starts it again (Admin › Monthly Rewards › Job). */
export const MAX_JOB_ATTEMPTS = 5;
