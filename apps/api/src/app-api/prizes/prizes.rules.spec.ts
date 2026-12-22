import { PRIZE_EXAMPLES } from './prizes.examples';
import {
  competitionPrizeStatus,
  competitionXpClaimEnabled,
  formatPrizeId,
  matchesFilter,
  monthlyPrizeStatus,
  parsePrizeId,
  PrizeStatus,
  validXp,
} from './prizes.rules';
import { competitionClaimedSchema, competitionListSchema, competitionPrizeParam, monthlyClaimedSchema, monthlyListSchema, monthlyQuery, competitionQuery } from './prizes.schemas';

const XP = 1;
const GIFT = 0;

describe('prize ids', () => {
  it('keep the source and the own table id', () => {
    expect(formatPrizeId('periodic', 55n)).toBe('periodic-55');
    expect(parsePrizeId('special-7')).toEqual({ source: 'special', id: 7n });
    expect(parsePrizeId('tip-12')).toEqual({ source: 'tip', id: 12n });
  });

  it.each(['', 'monthly-5', 'periodic-0', 'periodic-01', 'tip-', 'tip-1x', 'TIP-1', ' tip-1', 'periodic-1234567890123456789'])('refuse %j', (v) => {
    expect(parsePrizeId(v)).toBeNull();
    expect(competitionPrizeParam.safeParse({ prizeId: v }).success).toBe(false);
  });
});

describe('competition prize status (campaign and TIP allocations)', () => {
  it.each<[string, { prizeType: number; status: number | null; xpAmount: number | null; creditedAt?: string | null }, PrizeStatus]>([
    ['XP pending: claim it', { prizeType: XP, status: 0, xpAmount: 40 }, 'to_claim'],
    ['XP claimed in the app', { prizeType: XP, status: 4, xpAmount: 40, creditedAt: '2026-12-22T10:00:00Z' }, 'credited'],
    ['XP credited at results / finalize (before claims)', { prizeType: XP, status: 4, xpAmount: 40 }, 'credited'],
    ['XP pending without an amount', { prizeType: XP, status: 0, xpAmount: null }, 'not_claimable'],
    ['XP pending with 0', { prizeType: XP, status: 0, xpAmount: 0 }, 'not_claimable'],
    ['XP with a gift status', { prizeType: XP, status: 1, xpAmount: 40 }, 'not_claimable'],
    ['gift waiting for the address', { prizeType: GIFT, status: 0, xpAmount: null }, 'to_claim'],
    ['gift claimed', { prizeType: GIFT, status: 1, xpAmount: null }, 'claimed'],
    ['gift shipped', { prizeType: GIFT, status: 2, xpAmount: null }, 'shipped'],
    ['gift delivered', { prizeType: GIFT, status: 3, xpAmount: null }, 'delivered'],
  ])('%s', (_name, row, expected) => expect(competitionPrizeStatus(row)).toBe(expected));
});

describe('monthly prize status', () => {
  it.each<[string, Parameters<typeof monthlyPrizeStatus>[0], PrizeStatus]>([
    ['XP pending (the 2.0 job): claim it', { prizeType: XP, status: 0, xpAmount: 200 }, 'to_claim'],
    ['XP claimed / collected', { prizeType: XP, status: 2, xpAmount: 200, collectedAt: new Date() }, 'credited'],
    ['old Rails XP marked credited without XP', { prizeType: XP, status: 2, xpAmount: 150 }, 'not_claimable'],
    ['XP without an amount', { prizeType: XP, status: 0, xpAmount: null }, 'not_claimable'],
    ['gift waiting', { prizeType: GIFT, status: 0, xpAmount: null }, 'to_claim'],
    ['gift claimed in Rails with an empty status', { prizeType: GIFT, status: null, xpAmount: null, claimedAt: new Date() }, 'claimed'],
    ['gift shipped', { prizeType: GIFT, status: 1, xpAmount: null, claimedAt: new Date(), shippedAt: new Date() }, 'shipped'],
    ['gift delivered', { prizeType: GIFT, status: 1, xpAmount: null, shippedAt: new Date(), deliveredAt: new Date() }, 'delivered'],
  ])('%s', (_name, row, expected) => expect(monthlyPrizeStatus(row)).toBe(expected));
});

describe('filters and settings', () => {
  it('to_claim, claimed (done) and all', () => {
    const all: PrizeStatus[] = ['to_claim', 'credited', 'claimed', 'shipped', 'delivered', 'not_claimable'];
    expect(all.filter((s) => matchesFilter(s, 'to_claim'))).toEqual(['to_claim']);
    expect(all.filter((s) => matchesFilter(s, 'claimed'))).toEqual(['credited', 'claimed', 'shipped', 'delivered']);
    expect(all.filter((s) => matchesFilter(s, 'all'))).toEqual(all);
  });

  it('XP amounts: positive whole numbers only', () => {
    expect([40, '40', 0, -5, 1.5, null, undefined, 'x'].map(validXp)).toEqual([true, true, false, false, false, false, false, false]);
  });

  it('COMPETITION_XP_CLAIM is off unless true', () => {
    const before = process.env.COMPETITION_XP_CLAIM;
    try {
      for (const [v, on] of [[undefined, false], ['', false], ['false', false], ['1', false], ['true', true], [' TRUE ', true]] as const) {
        if (v === undefined) delete process.env.COMPETITION_XP_CLAIM;
        else process.env.COMPETITION_XP_CLAIM = v;
        expect([v, competitionXpClaimEnabled()]).toEqual([v, on]);
      }
    } finally {
      if (before === undefined) delete process.env.COMPETITION_XP_CLAIM;
      else process.env.COMPETITION_XP_CLAIM = before;
    }
  });

  it('list queries: defaults, at most 50 per page', () => {
    expect(competitionQuery.parse({})).toEqual({ status: 'all', page: 1, perPage: 10 });
    expect(monthlyQuery.parse({ status: 'to_claim', type: 'gift', perPage: '3' })).toEqual({ status: 'to_claim', type: 'gift', page: 1, perPage: 3 });
    expect(competitionQuery.safeParse({ perPage: '51' }).success).toBe(false);
    expect(competitionQuery.safeParse({ source: 'monthly' }).success).toBe(false);
  });
});

describe('Swagger examples match their schemas', () => {
  it.each([
    ['competitionList', competitionListSchema],
    ['competitionClaimed', competitionClaimedSchema],
    ['monthlyList', monthlyListSchema],
    ['monthlyClaimed', monthlyClaimedSchema],
  ] as const)('%s', (key, schema) => {
    expect(schema.safeParse(PRIZE_EXAMPLES[key]).error?.issues ?? []).toEqual([]);
  });
});
