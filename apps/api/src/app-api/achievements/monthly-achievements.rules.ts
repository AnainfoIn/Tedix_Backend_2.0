import { monthlyClaimState, MONTHLY_STATUS, PRIZE } from '../../admin/reward-claims/reward-claims.rules';
import { APP_TIME_ZONE, wallClock } from '../../common/time-zone';

/**
 * Monthly titles ("Student of the Month") of the app's Profile › Achievements: pure rules, kept free of the database so
 * they can be tested. The service reads Rails' monthly_reward_configs / monthly_reward_allocations
 * (docs/XP_AND_MONTHLY_REWARDS.md §3) and builds the answer with these.
 */

/** The 9 titles, in the order the app shows them: Rails' enum `metric_type` (id = position). Names, texts and images are in the app. */
export const METRIC_KEYS = [
  'best_focused_student',
  'improver_of_month',
  'finest_weekly_challenger',
  'best_puzzle_mixer',
  'training_champion',
  'challenger_of_month',
  'performer_of_month',
  'best_achiever',
  'best_shadow_finder',
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
/** The titles in English, for notifications and emails (the app has its own names and images). */
export const TITLE_NAMES: Record<MetricKey, string> = {
  best_focused_student: 'Best Focused Student', improver_of_month: 'Improver of the Month', finest_weekly_challenger: 'Finest Weekly Challenger', best_puzzle_mixer: 'Best Puzzle Mixer',
  training_champion: 'Training Champion', challenger_of_month: 'Challenger of the Month', performer_of_month: 'Performer of the Month', best_achiever: 'Best Achiever', best_shadow_finder: 'Best Shadow Finder',
};

export const metricKeyOf = (metricType: number | null | undefined): MetricKey | null =>
  metricType != null && Number.isInteger(Number(metricType)) ? (METRIC_KEYS[Number(metricType)] ?? null) : null;
export const metricTypeOf = (key: MetricKey): number => METRIC_KEYS.indexOf(key);

/** A calendar month, India time. `index` = year × 12 + month − 1 (to compare and count months). */
export interface Ym {
  year: number;
  month: number;
}
export const ymIndex = (p: Ym) => p.year * 12 + (p.month - 1);
export const ymOf = (index: number): Ym => ({ year: Math.floor(index / 12), month: (index % 12) + 1 });
export const ymLabel = (p: Ym) => `${p.year}-${String(p.month).padStart(2, '0')}`;
/** The month (India time) an instant falls in. */
export const ymAt = (at: Date, timeZone = APP_TIME_ZONE): Ym => {
  const w = wallClock(at.getTime(), timeZone);
  return { year: w.y, month: w.m };
};

/**
 * The months a student may look at: from the month the account was created (India time) to the current month. Never
 * earlier, whatever the filter: no title, prize or status of a month before the account existed is returned.
 */
export function allowedRange(accountCreatedAt: Date, now: Date = new Date()): { from: Ym; to: Ym } {
  const to = ymAt(now);
  const created = ymAt(accountCreatedAt);
  return { from: ymIndex(created) > ymIndex(to) ? to : created, to };
}

export type PeriodQuery = { year?: number; month?: number };
export type Period = { type: 'month'; year: number; month: number } | { type: 'year'; year: number; months: Ym[] };

/** Why a period cannot be shown; the answer carries the allowed range. */
export class PeriodOutOfRange extends Error {
  constructor(
    readonly field: 'year' | 'month',
    readonly range: { from: Ym; to: Ym },
  ) {
    super(`Monthly rewards can be viewed from ${ymLabel(range.from)} (the month the account was created) to ${ymLabel(range.to)}.`);
  }
}

/**
 * The period asked for. Nothing: last month, or the current month when the account is newer than last month.
 * `year` + `month`: that month. `year` alone: the months of that year inside the allowed range (never before the
 * account's month). `month` needs `year` (the query schema refuses it alone).
 */
export function resolvePeriod(query: PeriodQuery, range: { from: Ym; to: Ym }): Period {
  const from = ymIndex(range.from);
  const to = ymIndex(range.to);
  if (query.year == null) {
    const last = to - 1;
    const p = ymOf(last >= from ? last : to);
    return { type: 'month', ...p };
  }
  if (query.month != null) {
    const i = ymIndex({ year: query.year, month: query.month });
    if (i < from || i > to) throw new PeriodOutOfRange(query.year < range.from.year || query.year > range.to.year ? 'year' : 'month', range);
    return { type: 'month', year: query.year, month: query.month };
  }
  if (query.year < range.from.year || query.year > range.to.year) throw new PeriodOutOfRange('year', range);
  const first = Math.max(from, ymIndex({ year: query.year, month: 1 }));
  const last = Math.min(to, ymIndex({ year: query.year, month: 12 }));
  const months: Ym[] = [];
  for (let i = first; i <= last; i++) months.push(ymOf(i));
  return { type: 'year', year: query.year, months };
}

/**
 * `in_progress`: the current month (prizes from today's active settings; titles are given after it ends).
 * `completed`: rewards were given for the month (an allocation exists, or Rails marked the month processed).
 * `not_processed`: a past month with no rewards given yet.
 */
export type MonthStatus = 'in_progress' | 'completed' | 'not_processed';
export const monthStatus = (p: Ym, current: Ym, processed: boolean): MonthStatus =>
  ymIndex(p) >= ymIndex(current) ? 'in_progress' : processed ? 'completed' : 'not_processed';

/**
 * A reward's state for the app.
 * XP: `ready_to_collect` (pending: the student taps to collect it), `collected` (collected in the app, with an XP history
 * row), `credited_legacy` (an old Rails XP prize: shown as earned, nothing to collect, no XP credited by the 2.0 API).
 * Gift: `claim_required` (waiting for the delivery address), `claimed`, `shipped`, `delivered` (as Admin › claims).
 */
export type RewardStatus = 'ready_to_collect' | 'collected' | 'credited_legacy' | 'claim_required' | 'claimed' | 'shipped' | 'delivered';

export interface AllocationState {
  prizeType: number;
  status: number | null;
  xpAmount: number | null;
  claimedAt?: Date | string | null;
  shippedAt?: Date | string | null;
  deliveredAt?: Date | string | null;
  collectedAt?: Date | string | null;
}

export const isGift = (prizeType: number) => Number(prizeType) === PRIZE.gift;

export function rewardStatus(a: AllocationState): RewardStatus {
  if (isGift(a.prizeType)) {
    const s = monthlyClaimState(a);
    return s === 'pending' ? 'claim_required' : s === 'credited' ? 'claimed' : s;
  }
  if (a.collectedAt) return 'collected';
  return a.status != null && Number(a.status) === MONTHLY_STATUS.pending ? 'ready_to_collect' : 'credited_legacy';
}

/** An XP prize can be collected: pending, never collected, a positive whole amount (and db change 024: the service checks). */
export const canCollect = (a: AllocationState) =>
  rewardStatus(a) === 'ready_to_collect' && a.xpAmount != null && Number.isSafeInteger(Number(a.xpAmount)) && Number(a.xpAmount) > 0;

/** A gift can be claimed: still waiting for the delivery address. */
export const canClaim = (a: AllocationState) => rewardStatus(a) === 'claim_required';
