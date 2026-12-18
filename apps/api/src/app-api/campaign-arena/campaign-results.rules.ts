/**
 * The winners of a campaign (pure; the rules of Rails CampaignRewardWinnerCalculator and CampaignRewardDistributionService):
 * each student competes with their best attempt only, and wins one prize at most. The four reward types are handed out in
 * this order; a winner who already has a prize leaves the place to the next eligible student (Rails left it empty).
 */

/** campaign_rewards.reward_type, as the Rails enum, in the order the prizes are handed out. */
export const REWARD_TYPE_NAME = ['XP_RANKING', 'QUICK_SOLVER', 'FIVE_IN_A_ROW', 'BEST_PER_MINUTE'] as const;
export type RewardTypeName = (typeof REWARD_TYPE_NAME)[number];
/** campaign_rewards.prize_type, as the Rails enum. */
export const PRIZE_TYPE = { physical: 0, xp: 1 } as const;
/** campaign_reward_allocations.status, as the Rails enum ("approved" = the student sent the address). */
export const PRIZE_STATUS = ['pending', 'claimed', 'shipped', 'delivered', 'credited'] as const;

export const MIN_STREAK = 5;
export const MIN_CORRECT_FOR_RATE = 3;

/** A student's best attempt, with what the reward types look at. */
export interface Candidate {
  accountId: bigint;
  /** Place on the leaderboard (1 = first). The list is in this order, which settles equal results. */
  rank: number;
  score: number;
  timeSeconds: number;
  /** Every question finished before the clocks. */
  completed: boolean;
  /** Questions finished. */
  finished: number;
  /** Questions answered right the first time (no wrong answer, hint, Solution or Skip). */
  firstTry: number;
  /** The longest run of those. */
  streak: number;
}

export interface CampaignRewardRow {
  id: bigint;
  rewardType: number;
  winnerCount: number;
}

export interface Winner {
  rewardId: bigint;
  accountId: bigint;
  rank: number;
  metricValue: number;
}

/** Correct first-try answers per minute, as Rails rounds it. */
export const perMinute = (c: Candidate) => (c.timeSeconds > 0 ? Math.round((c.firstTry / (c.timeSeconds / 60)) * 100) / 100 : 0);

/** The eligible students of a reward type, best first, with the value that made them win. */
export function eligible(type: RewardTypeName, candidates: Candidate[]): Array<{ c: Candidate; metric: number }> {
  const byRank = (a: Candidate, b: Candidate) => a.rank - b.rank;
  switch (type) {
    case 'XP_RANKING':
      return candidates.filter((c) => c.score > 0).sort(byRank).map((c) => ({ c, metric: c.score }));
    case 'QUICK_SOLVER':
      return candidates
        .filter((c) => c.completed && c.finished > 0 && c.firstTry === c.finished && c.timeSeconds > 0)
        .sort((a, b) => a.timeSeconds - b.timeSeconds || byRank(a, b))
        .map((c) => ({ c, metric: c.timeSeconds }));
    case 'FIVE_IN_A_ROW':
      return candidates
        .filter((c) => c.completed && c.streak >= MIN_STREAK)
        .sort((a, b) => b.streak - a.streak || a.timeSeconds - b.timeSeconds || byRank(a, b))
        .map((c) => ({ c, metric: c.streak }));
    case 'BEST_PER_MINUTE':
      return candidates
        .filter((c) => c.completed && c.firstTry >= MIN_CORRECT_FOR_RATE && c.timeSeconds > 0)
        .sort((a, b) => perMinute(b) - perMinute(a) || b.firstTry - a.firstTry || byRank(a, b))
        .map((c) => ({ c, metric: perMinute(c) }));
  }
}

/** `notEligible`: students who cannot win (a prize of this campaign already, a deleted account). */
export function chooseWinners(rewards: CampaignRewardRow[], candidates: Candidate[], notEligible: Iterable<bigint> = []): Winner[] {
  const taken = new Set([...notEligible].map(String));
  const winners: Winner[] = [];
  for (const [type, name] of REWARD_TYPE_NAME.entries()) {
    for (const reward of rewards.filter((r) => r.rewardType === type)) {
      let place = 0;
      for (const { c, metric } of eligible(name, candidates)) {
        if (place >= reward.winnerCount) break;
        if (taken.has(String(c.accountId))) continue;
        place++;
        taken.add(String(c.accountId));
        winners.push({ rewardId: reward.id, accountId: c.accountId, rank: name === 'XP_RANKING' ? c.rank : place, metricValue: metric });
      }
    }
  }
  return winners;
}
