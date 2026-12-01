/**
 * Rules of the TIP competition reward flow (Rails TipCompetitionRewardAllocation + the
 * finalize_rewards / move_reward / revoke_reward admin actions), kept free of the database so
 * they can be tested on their own.
 */

/** tip_competitions.status */
export const COMPETITION = { draft: 0, published: 1, closed: 2 } as const;
/** tip_competition_reward_allocations.prize_type */
export const PRIZE = { gift: 0, xp: 1 } as const;
/** tip_competition_reward_allocations.status ("approved" = the student claimed the gift in the app). */
export const REWARD = { pending: 0, claimed: 1, shipped: 2, delivered: 3, credited: 4 } as const;

export interface CompetitionState {
  status: number;
  endDate: Date | string | null;
  rewardsFinalized: boolean | null;
}

export type Stage = 'draft' | 'scheduled_or_open' | 'ended' | 'review' | 'finalized';

export function stageOf(c: CompetitionState, now = new Date()): Stage {
  if (Number(c.status) === COMPETITION.closed) return c.rewardsFinalized ? 'finalized' : 'review';
  if (Number(c.status) === COMPETITION.published) return c.endDate && new Date(c.endDate) <= now ? 'ended' : 'scheduled_or_open';
  return 'draft';
}

/** Why rewards cannot be assigned, changed, removed or reordered now; null when they can. */
export function editBlockedReason(c: CompetitionState, now = new Date()): string | null {
  switch (stageOf(c, now)) {
    case 'review':
      return null;
    case 'finalized':
      return 'Rewards are finalized: they can no longer be assigned, changed, removed or reordered.';
    case 'ended':
      return 'The competition has ended but is not closed yet. Close it to start assigning rewards.';
    default:
      return 'Rewards can be assigned once the competition is closed.';
  }
}

/** Why "Close now" is not possible; null when it is. Same rule as Rails' auto-close job: published and past its end date. */
export function closeBlockedReason(c: CompetitionState, now = new Date()): string | null {
  const stage = stageOf(c, now);
  if (stage === 'ended') return null;
  if (stage === 'review' || stage === 'finalized') return 'The competition is already closed.';
  return 'Only a published competition whose end date has passed can be closed here.';
}

/** Why Finalize is not possible now; null when it is. */
export function finalizeBlockedReason(c: CompetitionState, now = new Date()): string | null {
  const stage = stageOf(c, now);
  if (stage === 'finalized') return 'Rewards are already finalized.';
  if (stage !== 'review') return 'Rewards can be finalized once the competition is closed.';
  return null;
}

export interface PrizeInput {
  prizeType?: unknown;
  rewardGiftId?: unknown;
  xpAmount?: unknown;
}
export interface Prize {
  prizeType: number;
  rewardGiftId: bigint | null;
  xpAmount: number | null;
}

/** Reads and checks a prize ("gift" with a reward gift, or "xp" with a whole number of at least 1). */
export function parsePrize(input: PrizeInput): { prize?: Prize; errors: Record<string, string[]> } {
  const errors: Record<string, string[]> = {};
  const raw = String(input.prizeType ?? '').toLowerCase();
  const type = raw === 'gift' || raw === 'physical' || raw === '0' ? PRIZE.gift : raw === 'xp' || raw === '1' ? PRIZE.xp : null;
  if (type === null) {
    errors.prizeType = ['Choose a gift or XP'];
    return { errors };
  }
  if (type === PRIZE.gift) {
    const id = Number(input.rewardGiftId);
    if (!Number.isInteger(id) || id <= 0) errors.rewardGiftId = ['Choose a reward gift'];
    return Object.keys(errors).length ? { errors } : { prize: { prizeType: type, rewardGiftId: BigInt(id), xpAmount: null }, errors };
  }
  const xp = Number(input.xpAmount);
  if (input.xpAmount === '' || input.xpAmount == null || !Number.isInteger(xp) || xp < 1) errors.xpAmount = ['XP must be a whole number of at least 1'];
  else if (xp > 1_000_000) errors.xpAmount = ['XP must be at most 1,000,000'];
  return Object.keys(errors).length ? { errors } : { prize: { prizeType: type, rewardGiftId: null, xpAmount: xp }, errors };
}

/** A reward can be changed or removed only while nobody has acted on it (Pending). */
export function rewardLockedReason(status: number): string | null {
  if (Number(status) === REWARD.pending) return null;
  if (Number(status) === REWARD.claimed) return 'The student has already claimed this gift, so it can no longer be changed or removed.';
  return 'This reward has already been shipped, delivered or credited, so it can no longer be changed or removed.';
}

/** New order of reward ids after moving one to a 1-based rank (clamped to the list). */
export function reorder<T>(ids: T[], id: T, rank: number): T[] {
  const rest = ids.filter((x) => x !== id);
  const at = Math.min(Math.max(1, Math.trunc(rank)), rest.length + 1) - 1;
  rest.splice(at, 0, id);
  return rest;
}

/** Gift claim steps the admin takes: Claimed → Shipped → Delivered. */
export function claimStepBlockedReason(step: 'ship' | 'deliver', reward: { prizeType: number; status: number }, finalized: boolean): string | null {
  if (Number(reward.prizeType) !== PRIZE.gift) return 'Only gifts are shipped; XP rewards are credited when rewards are finalized.';
  if (!finalized) return 'Finalize the rewards before shipping gifts.';
  const status = Number(reward.status);
  if (step === 'ship') {
    if (status === REWARD.pending) return 'The student has not claimed this gift yet, so there is no address to ship to.';
    if (status !== REWARD.claimed) return 'This gift has already been shipped.';
    return null;
  }
  if (status !== REWARD.shipped) return status === REWARD.delivered ? 'This gift is already marked as delivered.' : 'Mark the gift as shipped first.';
  return null;
}
