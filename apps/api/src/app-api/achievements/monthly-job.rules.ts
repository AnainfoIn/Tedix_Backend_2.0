import { MetricKey, METRIC_KEYS } from './monthly-achievements.rules';

/**
 * The monthly job's rules (docs/XP_AND_MONTHLY_REWARDS.md §2c–§3), kept free of the database so they can be tested:
 * the thresholds of each title (Admin › Monthly Rewards › Thresholds), whether a student meets them, the ranking with fixed
 * tie-breakers, and the winners: titles in priority order, each with at most `winnerCount` winners (a strict cap, never a
 * target), one reward per student per month. Zero winners is a valid result.
 */

/** One threshold of a title: a whole number between `min` and `max`. `proposed`: the default of the data review (§2c). */
export interface CriterionDef {
  key: string;
  label: string;
  min: number;
  max: number;
  proposed: number;
}

const xp = (proposed: number, label = 'Minimum XP'): CriterionDef => ({ key: 'minXp', label, min: 1, max: 100_000, proposed });
const days = (proposed: number): CriterionDef => ({ key: 'minActiveDays', label: 'Minimum active days', min: 1, max: 31, proposed });

/** The thresholds of each title. Best Focused Student and Improver of the Month are provisional (§2c): keep them inactive until validated. */
export const CRITERIA: Record<MetricKey, CriterionDef[]> = {
  best_achiever: [xp(300), days(4)],
  training_champion: [{ key: 'minRuns', label: 'Minimum completed training runs', min: 1, max: 500, proposed: 4 }, xp(150, 'Minimum training XP')],
  finest_weekly_challenger: [{ key: 'minChallenges', label: 'Minimum completed Weekly Challenges', min: 1, max: 6, proposed: 2 }, xp(20, 'Minimum Weekly Challenge XP')],
  best_puzzle_mixer: [{ key: 'minRuns', label: 'Minimum completed Puzzle Mix runs', min: 1, max: 500, proposed: 3 }, xp(150, 'Minimum Puzzle Mix XP')],
  performer_of_month: [{ key: 'minLessons', label: 'Minimum distinct lessons completed', min: 1, max: 500, proposed: 3 }, xp(200, 'Minimum lesson XP')],
  best_focused_student: [
    { key: 'minAnswers', label: 'Minimum answers', min: 1, max: 10_000, proposed: 60 },
    { key: 'minFirstTryPercent', label: 'Minimum correct at the first try (%)', min: 1, max: 100, proposed: 70 },
  ],
  improver_of_month: [
    { key: 'minPreviousXp', label: 'Minimum XP the month before', min: 1, max: 100_000, proposed: 200 },
    xp(300, 'Minimum XP this month'),
    { key: 'minGrowthPercent', label: 'Minimum growth (%)', min: 1, max: 10_000, proposed: 25 },
  ],
  challenger_of_month: [days(8)],
  best_shadow_finder: [{ key: 'minShadows', label: 'Minimum Shadows unlocked', min: 1, max: 100, proposed: 3 }],
};

/** Titles whose calculation is not validated yet (§2b–§2c). */
export const PROVISIONAL: ReadonlySet<MetricKey> = new Set(['best_focused_student', 'improver_of_month']);

export type Criteria = Record<string, number>;

/** Checks thresholds sent by an admin: every key of the title, whole numbers within their limits, nothing else. Field → message. */
export function criteriaErrors(metric: MetricKey, input: unknown): Record<string, string> {
  const defs = CRITERIA[metric];
  const errors: Record<string, string> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { criteria: 'Thresholds must be an object of numbers' };
  const value = input as Record<string, unknown>;
  for (const k of Object.keys(value)) if (!defs.some((d) => d.key === k)) errors[k] = `${k} is not a threshold of this title`;
  for (const d of defs) {
    const v = value[d.key];
    if (v === undefined || v === null || v === '') errors[d.key] = `${d.label} is required`;
    else if (typeof v !== 'number' || !Number.isInteger(v)) errors[d.key] = `${d.label} must be a whole number`;
    else if (v < d.min || v > d.max) errors[d.key] = `${d.label} must be between ${d.min} and ${d.max}`;
  }
  return errors;
}

/** The saved thresholds if complete and valid; null otherwise (the title is then skipped: never rewarded on missing thresholds). */
export function validCriteria(metric: MetricKey, saved: unknown): Criteria | null {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
  if (!Object.keys(saved).length) return null;
  return Object.keys(criteriaErrors(metric, saved)).length ? null : (saved as Criteria);
}

/** What one student did in the month (completed sessions, base XP of the answers, never multiplied). */
export interface StudentMonth {
  accountId: bigint;
  /** XP of all counted sessions (Lessons, Puzzle Mix, Training Arena, Weekly Challenge). */
  xp: number;
  activeDays: number;
  seconds: number;
  /** The last counted session's completion (ms since 1970). */
  lastAt: number;
  answers: number;
  firstTry: number;
  trainingRuns: number;
  trainingXp: number;
  trainingSeconds: number;
  weeklyDone: number;
  weeklyXp: number;
  weeklySeconds: number;
  puzzleRuns: number;
  puzzleXp: number;
  puzzleSeconds: number;
  lessonsDistinct: number;
  lessonXp: number;
  lessonSeconds: number;
  lessonAnswers: number;
  lessonFirstTry: number;
  previousXp: number;
  shadows: number;
  /** The last Shadow unlocked in the month (ms), or null. */
  lastShadowAt: number | null;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : 0);
export const firstTryPercent = (s: StudentMonth) => pct(s.firstTry, s.answers);
export const growthPercent = (s: StudentMonth) => (s.previousXp > 0 ? Math.round((1000 * (s.xp - s.previousXp)) / s.previousXp) / 10 : 0);

/**
 * Per title: the score that ranks (`value`, saved as metric_value), whether the thresholds are met, and the order:
 * higher first for each `desc` key, lower first for each `asc` key; then the fixed tie-breakers (less time, earlier last
 * session, smaller account id).
 */
interface MetricDef {
  value: (s: StudentMonth) => number;
  meets: (s: StudentMonth, c: Criteria) => boolean;
  desc: Array<(s: StudentMonth) => number>;
  seconds: (s: StudentMonth) => number;
}

export const METRICS: Record<MetricKey, MetricDef> = {
  best_achiever: { value: (s) => s.xp, meets: (s, c) => s.xp >= c.minXp && s.activeDays >= c.minActiveDays, desc: [(s) => s.xp, (s) => s.activeDays], seconds: (s) => s.seconds },
  training_champion: { value: (s) => s.trainingXp, meets: (s, c) => s.trainingRuns >= c.minRuns && s.trainingXp >= c.minXp, desc: [(s) => s.trainingXp, (s) => s.trainingRuns], seconds: (s) => s.trainingSeconds },
  finest_weekly_challenger: { value: (s) => s.weeklyXp, meets: (s, c) => s.weeklyDone >= c.minChallenges && s.weeklyXp >= c.minXp, desc: [(s) => s.weeklyXp, (s) => s.weeklyDone], seconds: (s) => s.weeklySeconds },
  best_puzzle_mixer: { value: (s) => s.puzzleXp, meets: (s, c) => s.puzzleRuns >= c.minRuns && s.puzzleXp >= c.minXp, desc: [(s) => s.puzzleXp, (s) => s.puzzleRuns], seconds: (s) => s.puzzleSeconds },
  performer_of_month: {
    value: (s) => s.lessonXp,
    meets: (s, c) => s.lessonsDistinct >= c.minLessons && s.lessonXp >= c.minXp,
    desc: [(s) => s.lessonXp, (s) => pct(s.lessonFirstTry, s.lessonAnswers), (s) => s.lessonsDistinct],
    seconds: (s) => s.lessonSeconds,
  },
  best_focused_student: {
    value: firstTryPercent,
    meets: (s, c) => s.answers >= c.minAnswers && firstTryPercent(s) >= c.minFirstTryPercent,
    desc: [firstTryPercent, (s) => s.answers],
    seconds: (s) => s.seconds,
  },
  improver_of_month: {
    value: growthPercent,
    meets: (s, c) => s.previousXp >= c.minPreviousXp && s.xp >= c.minXp && growthPercent(s) >= c.minGrowthPercent,
    desc: [growthPercent, (s) => s.xp],
    seconds: (s) => s.seconds,
  },
  challenger_of_month: { value: (s) => s.activeDays, meets: (s, c) => s.activeDays >= c.minActiveDays, desc: [(s) => s.activeDays, (s) => s.xp], seconds: (s) => s.seconds },
  best_shadow_finder: {
    value: (s) => s.shadows,
    meets: (s, c) => s.shadows >= c.minShadows,
    // Equal Shadows: the one who reached them first.
    desc: [(s) => s.shadows, (s) => -(s.lastShadowAt ?? Number.MAX_SAFE_INTEGER)],
    seconds: (s) => s.seconds,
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
    return m.seconds(a) - m.seconds(b) || a.lastAt - b.lastAt || (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0);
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
  /** Eligible students not rewarded because they already have this month's reward from a title earlier in the order. */
  alreadyRewarded: number;
  winners: Array<{ accountId: bigint; rank: number; value: number }>;
}

/**
 * The winners of a month. Titles in priority order; each takes its eligible students in ranking order, skips those
 * already rewarded this month (by an earlier title, or an allocation that already exists), and stops at `winnerCount`.
 */
export function selectWinners(configs: ConfigForRun[], students: StudentMonth[], alreadyRewarded: Iterable<bigint> = []): TitleResult[] {
  const taken = new Set([...alreadyRewarded].map(String));
  const out: TitleResult[] = [];
  for (const c of [...configs].sort((a, b) => a.priority - b.priority || METRIC_KEYS.indexOf(a.metricKey) - METRIC_KEYS.indexOf(b.metricKey))) {
    const result: TitleResult = { configId: c.id, metricKey: c.metricKey, skipped: null, eligible: 0, alreadyRewarded: 0, winners: [] };
    out.push(result);
    if (!c.active) {
      result.skipped = 'inactive';
      continue;
    }
    const criteria = validCriteria(c.metricKey, c.criteria);
    if (!criteria) {
      result.skipped = 'no_thresholds';
      continue;
    }
    const m = METRICS[c.metricKey];
    const eligible = rank(c.metricKey, students.filter((s) => m.meets(s, criteria)));
    result.eligible = eligible.length;
    for (const s of eligible) {
      if (result.winners.length >= Math.max(0, c.winnerCount)) break;
      if (taken.has(String(s.accountId))) {
        result.alreadyRewarded++;
        continue;
      }
      taken.add(String(s.accountId));
      result.winners.push({ accountId: s.accountId, rank: result.winners.length + 1, value: m.value(s) });
    }
  }
  return out;
}

/** Failed runs are tried again by the job up to this many attempts; then an admin starts it again (Admin › Monthly Rewards › Job). */
export const MAX_JOB_ATTEMPTS = 5;
