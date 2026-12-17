import { accessOf, ARENAS } from './campaign-arena.rules';
import { arenaCredit, arenaRemaining } from './campaign-arena.sessions';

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

describe('Periodic / Special Arena clocks (5 minutes of active time, the campaign\'s end in real time)', () => {
  const r = (o: Partial<Parameters<typeof arenaCredit>[0]> = {}) => ({ clock_paused: false, gap_seconds: 10, used_seconds: 180, window_left: 5000, ...o });
  it('ends at the first clock, or when the campaign is closed; names the arena reasons', () => {
    expect(arenaCredit(r(), false, 'call')).toEqual({ seconds: 10, end: null });
    expect(arenaCredit(r({ gap_seconds: 200 }), false, 'call')).toEqual({ seconds: 120, end: 'time_limit' });
    expect(arenaCredit(r({ window_left: -1 }), false, 'call')).toEqual({ seconds: 9, end: 'campaign_ended' });
    expect(arenaCredit(r(), true, 'away')).toEqual({ seconds: 10, end: 'campaign_closed' });
  });
  it('paused time never counts; opened again without a pause call: 60 s at most; remaining never past the end', () => {
    expect(arenaCredit(r({ clock_paused: true, gap_seconds: 9000 }), false, 'away')).toEqual({ seconds: 0, end: null });
    expect(arenaCredit(r({ gap_seconds: 9000 }), false, 'away')).toEqual({ seconds: 60, end: null });
    expect(arenaRemaining(r({ gap_seconds: 0, window_left: 30 }))).toBe(30);
    expect(arenaRemaining(r({ used_seconds: 300 }))).toBe(0);
  });
});
