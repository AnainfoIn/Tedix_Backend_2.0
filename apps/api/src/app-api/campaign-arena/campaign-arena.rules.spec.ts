import { accessOf, ARENAS, profileMessage } from './campaign-arena.rules';
import { entitlementOf } from '../entitlements/entitlements.rules';
import { arenaCredit, arenaRemaining } from './campaign-arena.sessions';

type Account = { paymentPremium: boolean; totalXp: number; shadows: number; freeEntriesUsed: number; profileMissing: Array<'firstName' | 'lastName' | 'city' | 'school'> };
const account = ({ paymentPremium = false, totalXp = 0, ...o }: Partial<Account> = {}) => ({
  entitlement: entitlementOf({ paymentPremium, totalXp, hasGrants: false, grants: [] }), shadows: 0, freeEntriesUsed: 0, profileMissing: [], ...o,
});

describe('Periodic / Special Arena entry', () => {
  it('Periodic: 3 free competitions for life, then Premium', () => {
    expect(accessOf(ARENAS.periodic, account())).toMatchObject({ canEnter: true, reason: 'FREE_ENTRY', usesFreeEntry: true, freeEntries: { limit: 3, used: 0, left: 3 } });
    expect(accessOf(ARENAS.periodic, account({ freeEntriesUsed: 2 }))).toMatchObject({ canEnter: true, usesFreeEntry: true, freeEntries: { left: 1 } });
    expect(accessOf(ARENAS.periodic, account({ freeEntriesUsed: 3 }))).toMatchObject({ canEnter: false, reason: 'FREE_ENTRIES_USED', usesFreeEntry: false, freeEntries: { used: 3, left: 0 } });
    expect(accessOf(ARENAS.periodic, account({ freeEntriesUsed: 9 })).freeEntries).toEqual({ limit: 3, used: 3, left: 0 });
  });

  it('Paid and Learning Premium (1000 XP, no Shadows needed) count the same; a Premium student never uses a free entry', () => {
    for (const premium of [{ paymentPremium: true }, { totalXp: 1000 }]) {
      const periodic = accessOf(ARENAS.periodic, account({ ...premium, freeEntriesUsed: 3 }));
      expect(periodic).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED', usesFreeEntry: false, subscription: { active: true } });
    }
    expect(accessOf(ARENAS.periodic, account({ totalXp: 999, shadows: 12, freeEntriesUsed: 3 }))).toMatchObject({ canEnter: false, reason: 'FREE_ENTRIES_USED' });
    expect(accessOf(ARENAS.periodic, account({ totalXp: 1200 })).subscription).toMatchObject({ paid: false, learning: true, learningProgress: { xp: 1200, xpNeeded: 1000, shadowsNeeded: 0 } });
  });

  it('Special: Premium AND 5 Shadows, no free entry', () => {
    expect(accessOf(ARENAS.special, account())).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED', freeEntries: { limit: 0, used: 0, left: 0 } });
    expect(accessOf(ARENAS.special, account({ shadows: 12 }))).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED' });
    for (const premium of [{ paymentPremium: true }, { totalXp: 1000 }]) {
      expect(accessOf(ARENAS.special, account({ ...premium, shadows: 4 }))).toMatchObject({ canEnter: false, reason: 'SHADOWS_REQUIRED', usesFreeEntry: false });
      expect(accessOf(ARENAS.special, account({ ...premium, shadows: 5 }))).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED' });
    }
    expect(accessOf(ARENAS.special, account({ totalXp: 640, shadows: 3 })).subscription.learningProgress).toEqual({ xp: 640, xpNeeded: 1000, shadows: 3, shadowsNeeded: 5 });
  });

  it('both arenas need first name, last name, city and school first', () => {
    for (const arena of [ARENAS.periodic, ARENAS.special]) {
      const state = accessOf(arena, account({ paymentPremium: true, shadows: 9, profileMissing: ['city', 'school'] }));
      expect(state).toMatchObject({ canEnter: false, reason: 'PROFILE_REQUIRED', usesFreeEntry: false, profile: { complete: false, missing: ['city', 'school'] } });
      expect(accessOf(arena, account({ paymentPremium: true, shadows: 9 })).profile).toEqual({ complete: true, missing: [] });
    }
    expect(profileMessage(ARENAS.periodic, ['firstName', 'school'])).toBe('Complete your profile to enter Periodic Arena: first name, school are missing.');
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
