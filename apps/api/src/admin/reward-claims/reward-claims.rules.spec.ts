import { campaignClaimState, claimStepBlockedReason, monthlyClaimState, parsePeriod, parseTracking } from './reward-claims.rules';

describe('Campaign and monthly reward claims', () => {
  describe('claim state', () => {
    it('reads the campaign status as Rails stores it', () => {
      expect([0, 1, 2, 3, 4].map((status) => campaignClaimState({ prizeType: 0, status }))).toEqual(['pending', 'claimed', 'shipped', 'delivered', 'credited']);
    });

    it('reads monthly shipping from the dates, since its status has no shipped or delivered', () => {
      expect(monthlyClaimState({ prizeType: 1, status: 2 })).toBe('credited');
      expect(monthlyClaimState({ prizeType: 0, status: 0 })).toBe('pending');
      expect(monthlyClaimState({ prizeType: 0, status: 1, claimedAt: '2026-11-02' })).toBe('claimed');
      expect(monthlyClaimState({ prizeType: 0, status: 1, shippedAt: '2026-11-03' })).toBe('shipped');
      expect(monthlyClaimState({ prizeType: 0, status: 1, shippedAt: '2026-11-03', deliveredAt: '2026-11-06' })).toBe('delivered');
    });

    it('treats a monthly claim saved with an empty status (Rails claim! bug) as claimed', () => {
      expect(monthlyClaimState({ prizeType: 0, status: null, claimedAt: '2026-11-02' })).toBe('claimed');
      expect(monthlyClaimState({ prizeType: 0, status: null })).toBe('pending');
    });
  });

  describe('claim steps', () => {
    it('ships a claimed gift, then delivers it', () => {
      expect(claimStepBlockedReason('ship', 0, 'claimed')).toBeNull();
      expect(claimStepBlockedReason('deliver', 0, 'shipped')).toBeNull();
    });

    it('explains every step that is not possible', () => {
      expect(claimStepBlockedReason('ship', 0, 'pending')).toMatch(/not claimed/);
      expect(claimStepBlockedReason('ship', 0, 'shipped')).toMatch(/already been shipped/);
      expect(claimStepBlockedReason('ship', 0, 'delivered')).toMatch(/already been shipped/);
      expect(claimStepBlockedReason('deliver', 0, 'claimed')).toMatch(/shipped first/);
      expect(claimStepBlockedReason('deliver', 0, 'delivered')).toMatch(/already marked as delivered/);
      expect(claimStepBlockedReason('ship', 1, 'credited')).toMatch(/Only gifts/);
    });
  });

  describe('input', () => {
    it('accepts an optional tracking number of up to 100 characters', () => {
      expect(parseTracking({ trackingNumber: '  RO123 ' })).toEqual({ tracking: 'RO123', error: null });
      expect(parseTracking({})).toEqual({ tracking: '', error: null });
      expect(parseTracking({ trackingNumber: 'x'.repeat(101) }).error).toMatch(/100/);
    });

    it('accepts a month and year, or neither', () => {
      expect(parsePeriod('11', '2026')).toEqual({ period: { month: 11, year: 2026 }, error: null });
      expect(parsePeriod(undefined, undefined)).toEqual({ period: null, error: null });
      for (const [m, y] of [['13', '2026'], ['0', '2026'], ['5', ''], ['x', '2026'], ['5', '1999']]) {
        expect(parsePeriod(m, y).error).toBe('Choose a valid month');
      }
    });
  });
});
