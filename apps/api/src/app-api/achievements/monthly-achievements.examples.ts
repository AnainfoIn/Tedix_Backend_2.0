import { METRIC_KEYS } from './monthly-achievements.rules';

/** Swagger examples of the monthly titles (checked against the schemas in monthly-achievements.rules.spec.ts). */

const range = { from: { year: 2026, month: 3 }, to: { year: 2026, month: 12 } };

const xpReward = {
  allocationId: 812,
  metricKey: 'best_puzzle_mixer',
  year: 2026,
  month: 11,
  rank: 1,
  metricValue: 540,
  type: 'xp',
  xp: 200,
  gift: null,
  status: 'ready_to_collect',
  canCollect: true,
  canClaim: false,
  awardedAt: '2026-12-01T00:10:00.000Z',
  collectedAt: null,
  trackingNumber: null,
  parentConsent: null,
};

const earned = {
  metricKey: 'best_puzzle_mixer',
  earned: true,
  highlight: true,
  earnedCount: 1,
  offered: null,
  prize: { type: 'xp', xp: 200, gift: null },
  criteria: null,
  reward: xpReward,
  wins: [xpReward],
};

const notEarned = (metricKey: string) => ({ metricKey, earned: false, highlight: false, earnedCount: 0, offered: null, prize: null, criteria: null, reward: null, wins: [] });

export const MONTHLY_EXAMPLES = {
  month: {
    period: { type: 'month', year: 2026, month: 11, status: 'completed', months: [{ year: 2026, month: 11, status: 'completed', earned: 1 }] },
    availableRange: range,
    summary: { earned: 1, rewards: 1, titles: 9 },
    showPopup: true,
    titles: METRIC_KEYS.map((k) => (k === 'best_puzzle_mixer' ? earned : notEarned(k))),
  },
  title: { period: { year: 2026, month: 11, status: 'completed' }, availableRange: range, title: earned },
  collected: {
    period: { year: 2026, month: 11, status: 'completed' },
    availableRange: range,
    title: {
      ...earned,
      reward: { ...xpReward, status: 'collected', canCollect: false, collectedAt: '2026-12-02T08:30:00.000Z' },
      wins: [{ ...xpReward, status: 'collected', canCollect: false, collectedAt: '2026-12-02T08:30:00.000Z' }],
    },
    collected: { xp: 200, totalXp: 1370 },
  },
};
