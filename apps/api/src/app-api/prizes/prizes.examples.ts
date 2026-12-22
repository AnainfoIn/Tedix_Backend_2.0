/** Swagger examples of Competition Prizes and Monthly Prizes (checked against their schemas in prizes.rules.spec.ts). */
const summary = { toClaim: 2, xpToClaim: 150, giftsToClaim: 1 };

const competitionXp = {
  prizeId: 'periodic-55',
  source: 'periodic',
  competition: { id: 31, name: 'November Main Stage' },
  rank: 1,
  rewardType: 'XP_RANKING',
  league: 'Gold',
  opened: null,
  type: 'xp',
  xp: 150,
  gift: null,
  status: 'to_claim',
  canClaim: true,
  awardedAt: '2026-12-01T10:05:00.000Z',
  creditedAt: null,
  claimedAt: null,
  shippedAt: null,
  deliveredAt: null,
  trackingNumber: null,
  parentConsent: null,
};

const competitionGift = {
  prizeId: 'tip-12',
  source: 'tip',
  competition: { id: 7, name: 'Best study tip' },
  rank: 2,
  rewardType: null,
  league: null,
  opened: true,
  type: 'gift',
  xp: null,
  gift: { id: 4, name: 'Wireless headphones', imageUrl: 'https://storage.example.com/gift.png?signature=…' },
  status: 'to_claim',
  canClaim: true,
  awardedAt: '2026-11-20T09:00:00.000Z',
  creditedAt: null,
  claimedAt: null,
  shippedAt: null,
  deliveredAt: null,
  trackingNumber: null,
  parentConsent: 'pending',
};

const monthlyXp = {
  prizeId: 812,
  metricKey: 'best_puzzle_mixer',
  year: 2026,
  month: 11,
  rank: 1,
  type: 'xp',
  xp: 200,
  gift: null,
  status: 'to_claim',
  canClaim: true,
  awardedAt: '2026-12-01T00:10:00.000Z',
  creditedAt: null,
  claimedAt: null,
  shippedAt: null,
  deliveredAt: null,
  trackingNumber: null,
  parentConsent: null,
};

export const PRIZE_EXAMPLES = {
  competitionList: { summary, prizes: [competitionXp, competitionGift], page: 1, perPage: 10, total: 2, hasMore: false },
  competitionClaimed: { prize: { ...competitionXp, status: 'credited', canClaim: false, creditedAt: '2026-12-22T13:30:00.000Z' }, credited: { xp: 150, totalXp: 1370 } },
  monthlyList: { summary: { toClaim: 1, xpToClaim: 200, giftsToClaim: 0 }, prizes: [monthlyXp], page: 1, perPage: 10, total: 1, hasMore: false },
  monthlyClaimed: { prize: { ...monthlyXp, status: 'credited', canClaim: false, creditedAt: '2026-12-22T13:30:00.000Z' }, credited: { xp: 200, totalXp: 1570 } },
};
