/**
 * Gift claims of campaign and monthly rewards. Rails chooses the winners automatically
 * (CampaignRewardDistributionService when a campaign closes, MonthlyRewardDistributionService
 * on the 1st of each month) and credits XP at once; the admin only follows the gifts the
 * students claimed: Claimed → Shipped → Delivered. Kept free of the database so it can be tested.
 */

export type ClaimState = 'pending' | 'claimed' | 'shipped' | 'delivered' | 'credited';
export type ClaimStep = 'ship' | 'deliver';

/** prize_type on both tables. */
export const PRIZE = { gift: 0, xp: 1 } as const;

/** campaign_reward_allocations.status ("approved" = the student claimed the gift in the app). */
export const CAMPAIGN_STATUS = { pending: 0, claimed: 1, shipped: 2, delivered: 3, credited: 4 } as const;

/**
 * monthly_reward_allocations.status only has pending / claimed / credited in Rails, so shipping
 * and delivery are recorded in shipped_at / delivered_at and the status stays "claimed".
 * Rails' claim! sets statuses[:approved], which does not exist on this model, so a claim made in
 * the app can be saved with an empty status: claimed_at tells it was claimed.
 */
export const MONTHLY_STATUS = { pending: 0, claimed: 1, credited: 2 } as const;

export interface ClaimRow {
  prizeType: number;
  status: number | null;
  claimedAt?: Date | string | null;
  shippedAt?: Date | string | null;
  deliveredAt?: Date | string | null;
}

export function campaignClaimState(r: ClaimRow): ClaimState {
  switch (Number(r.status)) {
    case CAMPAIGN_STATUS.claimed:
      return 'claimed';
    case CAMPAIGN_STATUS.shipped:
      return 'shipped';
    case CAMPAIGN_STATUS.delivered:
      return 'delivered';
    case CAMPAIGN_STATUS.credited:
      return 'credited';
    default:
      return 'pending';
  }
}

export function monthlyClaimState(r: ClaimRow): ClaimState {
  if (r.status != null && Number(r.status) === MONTHLY_STATUS.credited) return 'credited';
  if (r.deliveredAt) return 'delivered';
  if (r.shippedAt) return 'shipped';
  if ((r.status != null && Number(r.status) === MONTHLY_STATUS.claimed) || r.claimedAt) return 'claimed';
  return 'pending';
}

/** Why a claim step is not possible now; null when it is. */
export function claimStepBlockedReason(step: ClaimStep, prizeType: number, state: ClaimState): string | null {
  if (Number(prizeType) !== PRIZE.gift) return 'Only gifts are shipped; XP prizes are added to the student\'s XP (when results are built, or when the student claims them).';
  if (step === 'ship') {
    if (state === 'pending') return 'The student has not claimed this gift yet, so there is no address to ship to.';
    if (state === 'shipped' || state === 'delivered') return 'This gift has already been shipped.';
    return state === 'claimed' ? null : 'This gift cannot be shipped.';
  }
  if (state === 'delivered') return 'This gift is already marked as delivered.';
  if (state !== 'shipped') return 'Mark the gift as shipped first.';
  return null;
}

/** Optional tracking number from the request body. */
export function parseTracking(body: Record<string, unknown>): { tracking: string; error: string | null } {
  const tracking = typeof body.trackingNumber === 'string' ? body.trackingNumber.trim() : '';
  return { tracking, error: tracking.length > 100 ? 'At most 100 characters' : null };
}

/** A month the admin asked for (?month=11&year=2026); null when not given. */
export function parsePeriod(month: unknown, year: unknown): { period: { month: number; year: number } | null; error: string | null } {
  if ((month === undefined || month === '') && (year === undefined || year === '')) return { period: null, error: null };
  const m = Number(month);
  const y = Number(year);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2020 || y > 2100) return { period: null, error: 'Choose a valid month' };
  return { period: { month: m, year: y }, error: null };
}
