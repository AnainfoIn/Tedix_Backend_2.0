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
  /** When missing, treated as started. */
  startDate?: Date | string | null;
  endDate: Date | string | null;
  rewardsFinalized: boolean | null;
  /** The voting window (db change 022). Both empty: an old competition, reviewed without a vote. */
  votingStartDate?: Date | string | null;
  votingEndDate?: Date | string | null;
}

/**
 * Old competitions: draft → scheduled_or_open → ended (past its end, not closed yet) → review → finalized.
 * Voting competitions add, after the submissions, `waiting` (until voting opens) and `voting`; review starts when voting
 * ends (whatever the status: Rails' auto-close may close it when submissions end). Prizes are given in review.
 */
export type Stage = 'draft' | 'scheduled_or_open' | 'waiting' | 'voting' | 'ended' | 'review' | 'finalized';

export const isVotingCompetition = (c: CompetitionState) => !!(c.votingStartDate && c.votingEndDate);

export function stageOf(c: CompetitionState, now = new Date()): Stage {
  if (isVotingCompetition(c) && Number(c.status) !== 0 && !c.rewardsFinalized) {
    const submissionsOpen = Number(c.status) === COMPETITION.published && c.endDate && new Date(c.endDate) > now;
    if (!submissionsOpen && c.endDate && new Date(c.endDate) <= now) {
      if (now < new Date(c.votingStartDate!)) return 'waiting';
      if (now < new Date(c.votingEndDate!)) return 'voting';
    }
  }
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
    case 'waiting':
    case 'voting':
      return 'Prizes can be given once voting ends.';
    default:
      return 'Rewards can be assigned once the competition is closed.';
  }
}

/** A published competition whose window is running (started, before its end). */
export function isLive(c: CompetitionState, now = new Date()): boolean {
  const started = !c.startDate || new Date(c.startDate) <= now;
  return stageOf(c, now) === 'scheduled_or_open' && started;
}

/**
 * Why "End now" is not possible; null when it is: a live competition (ended early: submissions stop at once and
 * its end becomes now) or one past its end that is not closed yet (as Rails' auto-close job).
 */
export function closeBlockedReason(c: CompetitionState, now = new Date()): string | null {
  const stage = stageOf(c, now);
  if (stage === 'ended' || stage === 'waiting' || stage === 'voting' || isLive(c, now)) return null;
  if (stage === 'review' || stage === 'finalized') return 'The competition is already closed.';
  if (stage === 'scheduled_or_open') return 'The competition has not started yet: edit it or set it back to Draft instead.';
  return 'Only a published competition can be ended.';
}

/** Why Finalize is not possible now; null when it is. */
export function finalizeBlockedReason(c: CompetitionState, now = new Date()): string | null {
  const stage = stageOf(c, now);
  if (stage === 'finalized') return 'Rewards are already finalized.';
  if (stage === 'waiting' || stage === 'voting') return 'Rewards can be finalized once voting ends.';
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
  if (Number(reward.prizeType) !== PRIZE.gift) return 'Only gifts are shipped; XP rewards are added to the student\'s XP (at finalize, or when the student claims them).';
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
