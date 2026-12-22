import { MONTHLY_EXAMPLES } from './monthly-achievements.examples';
import {
  allowedRange,
  canClaim,
  canCollect,
  METRIC_KEYS,
  metricKeyOf,
  metricTypeOf,
  monthStatus,
  PeriodOutOfRange,
  resolvePeriod,
  rewardStatus,
  ymAt,
} from './monthly-achievements.rules';
import { collectedSchema, monthlySchema, periodQuery, titleDetailSchema, titleParam } from './monthly-achievements.schemas';

const at = (iso: string) => new Date(iso);
const range = { from: { year: 2026, month: 3 }, to: { year: 2026, month: 12 } };

describe('monthly titles: rules', () => {
  it('has the 9 titles, in Rails enum order, each key unique', () => {
    expect(METRIC_KEYS).toHaveLength(9);
    expect(new Set(METRIC_KEYS).size).toBe(9);
    expect(metricKeyOf(0)).toBe('best_focused_student');
    expect(metricKeyOf(5)).toBe('challenger_of_month');
    expect(metricKeyOf(8)).toBe('best_shadow_finder');
    expect(metricKeyOf(9)).toBeNull();
    expect(metricKeyOf(null)).toBeNull();
    for (const k of METRIC_KEYS) expect(metricKeyOf(metricTypeOf(k))).toBe(k);
  });

  it('counts months in India time (UTC+05:30)', () => {
    expect(ymAt(at('2026-11-30T18:29:59Z'))).toEqual({ year: 2026, month: 11 });
    expect(ymAt(at('2026-11-30T18:30:00Z'))).toEqual({ year: 2026, month: 12 });
    expect(ymAt(at('2026-12-31T18:30:00Z'))).toEqual({ year: 2027, month: 1 });
  });

  it('allows the months from the account\'s month (India time) to the current month', () => {
    expect(allowedRange(at('2026-02-28T19:00:00Z'), at('2026-12-22T10:00:00Z'))).toEqual(range);
    expect(allowedRange(at('2026-12-05T10:00:00Z'), at('2026-12-22T10:00:00Z'))).toEqual({ from: { year: 2026, month: 12 }, to: { year: 2026, month: 12 } });
    // A clock a little behind: never a range that ends before it starts.
    expect(allowedRange(at('2027-01-01T00:00:00Z'), at('2026-12-31T10:00:00Z'))).toEqual({ from: { year: 2026, month: 12 }, to: { year: 2026, month: 12 } });
  });

  it('default period: last month, or the current month for an account newer than last month', () => {
    expect(resolvePeriod({}, range)).toEqual({ type: 'month', year: 2026, month: 11 });
    expect(resolvePeriod({}, { from: { year: 2026, month: 12 }, to: { year: 2026, month: 12 } })).toEqual({ type: 'month', year: 2026, month: 12 });
    expect(resolvePeriod({}, { from: { year: 2026, month: 12 }, to: { year: 2027, month: 1 } })).toEqual({ type: 'month', year: 2026, month: 12 });
  });

  it('a month inside the range; outside it is refused with the range', () => {
    expect(resolvePeriod({ year: 2026, month: 3 }, range)).toEqual({ type: 'month', year: 2026, month: 3 });
    expect(resolvePeriod({ year: 2026, month: 12 }, range)).toEqual({ type: 'month', year: 2026, month: 12 });
    for (const [q, field] of [[{ year: 2026, month: 2 }, 'month'], [{ year: 2025, month: 12 }, 'year'], [{ year: 2027, month: 1 }, 'year']] as const) {
      try {
        resolvePeriod(q, range);
        throw new Error('not refused');
      } catch (e) {
        expect(e).toBeInstanceOf(PeriodOutOfRange);
        expect((e as PeriodOutOfRange).field).toBe(field);
        expect((e as PeriodOutOfRange).range).toEqual(range);
        expect((e as Error).message).toMatch(/2026-03 .* 2026-12/);
      }
    }
  });

  it('a year: only its months inside the range, never before the account\'s month', () => {
    const y = resolvePeriod({ year: 2026 }, range);
    expect(y.type).toBe('year');
    expect(y.type === 'year' && y.months.map((m) => m.month)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const across = { from: { year: 2025, month: 11 }, to: { year: 2026, month: 2 } };
    expect((resolvePeriod({ year: 2025 }, across) as any).months).toEqual([{ year: 2025, month: 11 }, { year: 2025, month: 12 }]);
    expect((resolvePeriod({ year: 2026 }, across) as any).months).toEqual([{ year: 2026, month: 1 }, { year: 2026, month: 2 }]);
    expect(() => resolvePeriod({ year: 2024 }, across)).toThrow(PeriodOutOfRange);
    expect(() => resolvePeriod({ year: 2027 }, across)).toThrow(PeriodOutOfRange);
  });

  it('month status: in progress, completed or not processed', () => {
    const now = { year: 2026, month: 12 };
    expect(monthStatus({ year: 2026, month: 12 }, now, true)).toBe('in_progress');
    expect(monthStatus({ year: 2026, month: 11 }, now, true)).toBe('completed');
    expect(monthStatus({ year: 2026, month: 11 }, now, false)).toBe('not_processed');
  });

  it('reward status: XP collect / collected / old Rails; gifts as Admin', () => {
    const xp = { prizeType: 1, xpAmount: 200 };
    expect(rewardStatus({ ...xp, status: 0 })).toBe('ready_to_collect');
    expect(canCollect({ ...xp, status: 0 })).toBe(true);
    expect(rewardStatus({ ...xp, status: 2, collectedAt: new Date() })).toBe('collected');
    expect(canCollect({ ...xp, status: 2, collectedAt: new Date() })).toBe(false);
    // Rails marked its XP prizes credited without adding them: earned, nothing to collect.
    expect(rewardStatus({ ...xp, status: 2 })).toBe('credited_legacy');
    expect(canCollect({ ...xp, status: 2 })).toBe(false);
    expect(rewardStatus({ ...xp, status: null })).toBe('credited_legacy');
    expect(canCollect({ prizeType: 1, xpAmount: 0, status: 0 })).toBe(false);
    expect(canCollect({ prizeType: 1, xpAmount: null, status: 0 })).toBe(false);

    const g = { prizeType: 0, xpAmount: null };
    expect(rewardStatus({ ...g, status: 0 })).toBe('claim_required');
    expect(canClaim({ ...g, status: 0 })).toBe(true);
    expect(rewardStatus({ ...g, status: 1 })).toBe('claimed');
    // Rails' claim! may leave an empty status: claimed_at tells it.
    expect(rewardStatus({ ...g, status: null, claimedAt: new Date() })).toBe('claimed');
    expect(canClaim({ ...g, status: null, claimedAt: new Date() })).toBe(false);
    expect(rewardStatus({ ...g, status: 1, shippedAt: new Date() })).toBe('shipped');
    expect(rewardStatus({ ...g, status: 1, shippedAt: new Date(), deliveredAt: new Date() })).toBe('delivered');
    expect(canCollect({ ...g, status: 0 })).toBe(false);
  });

  it('query and params', () => {
    expect(periodQuery.safeParse({}).success).toBe(true);
    expect(periodQuery.safeParse({ year: '2026', month: '11' }).data).toEqual({ year: 2026, month: 11 });
    expect(periodQuery.safeParse({ month: '11' }).success).toBe(false);
    expect(periodQuery.safeParse({ year: '2026', month: '13' }).success).toBe(false);
    expect(titleParam.safeParse({ year: '2026', month: '11', metricKey: 'best_puzzle_mixer' }).success).toBe(true);
    expect(titleParam.safeParse({ year: '2026', month: '11', metricKey: 'unknown' }).success).toBe(false);
  });

  it('the Swagger examples match the response schemas', () => {
    expect(monthlySchema.safeParse(MONTHLY_EXAMPLES.month).error).toBeUndefined();
    expect(titleDetailSchema.safeParse(MONTHLY_EXAMPLES.title).error).toBeUndefined();
    expect(collectedSchema.safeParse(MONTHLY_EXAMPLES.collected).error).toBeUndefined();
    expect(MONTHLY_EXAMPLES.month.titles.map((t) => t.metricKey)).toEqual([...METRIC_KEYS]);
  });
});
