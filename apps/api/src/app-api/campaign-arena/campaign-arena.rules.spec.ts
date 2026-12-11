import { accessOf, ARENAS, endOf, remainingOf, stretchOf } from './campaign-arena.rules';

const account = (o: Partial<{ paymentPremium: boolean; totalXp: number; shadows: number; freeEntriesUsed: number }> = {}) => ({
  paymentPremium: false, totalXp: 0, shadows: 0, freeEntriesUsed: 0, ...o,
});

describe('Periodic / Special Arena entry', () => {
  it('Periodic: 3 free entries for life, then a subscription', () => {
    expect(accessOf(ARENAS.periodic, account())).toMatchObject({ canEnter: true, reason: 'FREE_ENTRY', usesFreeEntry: true, freeEntries: { limit: 3, used: 0, left: 3 } });
    expect(accessOf(ARENAS.periodic, account({ freeEntriesUsed: 2 }))).toMatchObject({ canEnter: true, usesFreeEntry: true, freeEntries: { left: 1 } });
    expect(accessOf(ARENAS.periodic, account({ freeEntriesUsed: 3 }))).toMatchObject({ canEnter: false, reason: 'FREE_ENTRIES_USED', usesFreeEntry: false, freeEntries: { used: 3, left: 0 } });
    expect(accessOf(ARENAS.periodic, account({ freeEntriesUsed: 9 })).freeEntries).toEqual({ limit: 3, used: 3, left: 0 });
  });

  it('Special: no free entry, a subscription only', () => {
    expect(accessOf(ARENAS.special, account())).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED', freeEntries: { limit: 0, used: 0, left: 0 } });
    expect(accessOf(ARENAS.special, account({ freeEntriesUsed: 1 })).canEnter).toBe(false);
  });

  it('Paid and Learning subscriptions count the same; a subscriber never uses a free entry', () => {
    for (const arena of [ARENAS.periodic, ARENAS.special]) {
      const paid = accessOf(arena, account({ paymentPremium: true }));
      expect(paid).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED', usesFreeEntry: false, subscription: { active: true, paid: true, learning: false } });
      const learning = accessOf(arena, account({ totalXp: 1000, shadows: 5, freeEntriesUsed: 3 }));
      expect(learning).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED', usesFreeEntry: false, subscription: { active: true, paid: false, learning: true } });
    }
  });

  it('Learning needs 1000 XP AND 5 Shadows together', () => {
    expect(accessOf(ARENAS.special, account({ totalXp: 5000, shadows: 4 })).subscription.learning).toBe(false);
    expect(accessOf(ARENAS.special, account({ totalXp: 999, shadows: 12 })).subscription.learning).toBe(false);
    expect(accessOf(ARENAS.special, account({ totalXp: 640, shadows: 3 })).subscription.learningProgress).toEqual({ xp: 640, xpNeeded: 1000, shadows: 3, shadowsNeeded: 5 });
  });
});

describe('Periodic / Special Arena clocks', () => {
  const d = (o: Partial<Parameters<typeof endOf>[0]> = {}) => ({ closed: false, timeLeft: 120, windowLeft: 5000, gapSeconds: 10, paused: false, ...o });
  it('ends at the first clock, or when the campaign is closed', () => {
    expect(endOf(d())).toBeNull();
    expect(endOf(d({ timeLeft: 0 }))).toBe('time_limit');
    expect(endOf(d({ timeLeft: 50, windowLeft: -1 }))).toBe('campaign_ended');
    expect(endOf(d({ timeLeft: -5, windowLeft: -1 }))).toBe('time_limit');
    expect(endOf(d({ closed: true }))).toBe('campaign_closed');
  });
  it('never credits past the end, nothing while paused; remaining is the earlier clock', () => {
    expect(stretchOf(d())).toBe(10);
    expect(stretchOf(d({ gapSeconds: 40, timeLeft: -20 }))).toBe(20);
    expect(stretchOf(d({ paused: true }))).toBe(0);
    expect(remainingOf(d({ timeLeft: 120, windowLeft: 30 }))).toBe(30);
    expect(remainingOf(d({ timeLeft: -3 }))).toBe(0);
  });
});
