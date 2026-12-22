/**
 * Prizes of Profile › Achievements: two separate lists with the same claim rules (docs/XP_AND_MONTHLY_REWARDS.md §10).
 *
 * Competition Prizes: Periodic Arena, Special Arena (campaign_reward_allocations) and TIP competitions
 * (tip_competition_reward_allocations). Monthly Prizes: the prizes of the monthly titles (monthly_reward_allocations).
 * Each table keeps its own rows, statuses and XP event; nothing is mixed.
 *
 * The standard flow, for every prize:
 *  - an XP prize is allocated pending (no XP, no history row); the student claims it and only then is the XP added to the
 *    account, through XpService.awardReward: exactly one XP history row, never multiplied by a Shield. A second claim
 *    credits nothing (ALREADY_CLAIMED).
 *  - a physical prize is claimed with the delivery details; an admin ships it (after a parent's consent) and marks it delivered.
 * Competition XP is allocated pending only with COMPETITION_XP_CLAIM=true and db change 026; otherwise it is still credited
 * when results are built / the TIP competition is finalized, and listed as `credited`.
 */

/** A prize's state for the app (both lists). */
export const PRIZE_STATUSES = ['to_claim', 'credited', 'claimed', 'shipped', 'delivered', 'not_claimable'] as const;
export type PrizeStatus = (typeof PRIZE_STATUSES)[number];

/** The list filter: `to_claim` (waiting for the student), `claimed` (credited, claimed, shipped or delivered), `all`. */
export const STATUS_FILTERS = ['to_claim', 'claimed', 'all'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export const COMPETITION_SOURCES = ['periodic', 'special', 'tip'] as const;
export type CompetitionSource = (typeof COMPETITION_SOURCES)[number];

/** campaign_reward_allocations and tip_competition_reward_allocations.status (the same Rails enum). */
export const COMPETITION_STATUS = { pending: 0, claimed: 1, shipped: 2, delivered: 3, credited: 4 } as const;

/** prize_type of the three tables: 0 a gift (physical prize), 1 XP. */
export const PRIZE_KIND = { gift: 0, xp: 1 } as const;

/** A prize id of the Competition Prizes list: its source and its own table's id (`periodic-55`, `tip-12`). */
export const formatPrizeId = (source: CompetitionSource, id: bigint | number) => `${source}-${id}`;

export function parsePrizeId(value: string): { source: CompetitionSource; id: bigint } | null {
  const m = /^(periodic|special|tip)-([1-9]\d{0,17})$/.exec(value ?? '');
  return m ? { source: m[1] as CompetitionSource, id: BigInt(m[2]) } : null;
}

/** An XP amount that can be credited: a positive whole number. */
export const validXp = (xp: unknown) => xp != null && Number.isSafeInteger(Number(xp)) && Number(xp) > 0;

export interface CompetitionPrizeState {
  prizeType: number;
  status: number | null;
  xpAmount: number | null;
  /** db change 026: when the student claimed the XP prize. */
  creditedAt?: Date | string | null;
}

export function competitionPrizeStatus(p: CompetitionPrizeState): PrizeStatus {
  const status = Number(p.status ?? COMPETITION_STATUS.pending);
  if (Number(p.prizeType) !== PRIZE_KIND.xp) {
    if (status === COMPETITION_STATUS.shipped) return 'shipped';
    if (status === COMPETITION_STATUS.delivered) return 'delivered';
    if (status === COMPETITION_STATUS.pending) return 'to_claim';
    return 'claimed';
  }
  // XP: claimed in the app (026), or credited when results were built / the competition finalized (before claims existed).
  if (p.creditedAt || status === COMPETITION_STATUS.credited) return 'credited';
  return status === COMPETITION_STATUS.pending && validXp(p.xpAmount) ? 'to_claim' : 'not_claimable';
}

export interface MonthlyPrizeState {
  prizeType: number;
  status: number | null;
  xpAmount: number | null;
  claimedAt?: Date | string | null;
  shippedAt?: Date | string | null;
  deliveredAt?: Date | string | null;
  /** db change 024: when the student collected the XP prize. */
  collectedAt?: Date | string | null;
}

/** monthly_reward_allocations.status (Rails): pending 0, claimed 1, credited 2. Shipping is kept in shipped_at / delivered_at. */
export const MONTHLY_PRIZE_STATUS = { pending: 0, claimed: 1, credited: 2 } as const;

/**
 * The same states as competition prizes. An old XP prize of the previous app (marked credited by Rails, which never added
 * the XP) is `not_claimable`: earned, nothing to claim. Same rules as the monthly titles' `rewardStatus`.
 */
export function monthlyPrizeStatus(p: MonthlyPrizeState): PrizeStatus {
  const status = p.status == null ? null : Number(p.status);
  if (Number(p.prizeType) !== PRIZE_KIND.xp) {
    if (status === MONTHLY_PRIZE_STATUS.credited) return 'claimed';
    if (p.deliveredAt) return 'delivered';
    if (p.shippedAt) return 'shipped';
    if (status === MONTHLY_PRIZE_STATUS.claimed || p.claimedAt) return 'claimed';
    return 'to_claim';
  }
  if (p.collectedAt) return 'credited';
  return status === MONTHLY_PRIZE_STATUS.pending && validXp(p.xpAmount) ? 'to_claim' : 'not_claimable';
}

/** Whether a status passes the list filter. */
export const matchesFilter = (status: PrizeStatus, filter: StatusFilter) =>
  filter === 'all' || (filter === 'to_claim' ? status === 'to_claim' : status !== 'to_claim' && status !== 'not_claimable');

/** `COMPETITION_XP_CLAIM=true`: new competition XP prizes wait for the student's claim (with db change 026). Off by default. */
export const competitionXpClaimEnabled = () => (process.env.COMPETITION_XP_CLAIM ?? '').trim().toLowerCase() === 'true';
