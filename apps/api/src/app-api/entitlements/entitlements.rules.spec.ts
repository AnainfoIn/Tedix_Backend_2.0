import { EntitlementInput, entitlementOf } from './entitlements.rules';

const NOW = Date.now();
const at = (days: number) => new Date(NOW + days * 86_400_000);
const student = (o: Partial<EntitlementInput> = {}) => entitlementOf({ totalXp: 0, paymentPremium: false, hasGrants: (o.grants ?? []).length > 0, grants: [], ...o });

describe('entitlementOf', () => {
  it('Freemium by default, Learning Premium from 1,000 XP', () => {
    expect(student()).toEqual({ tier: 'freemium', premium: false, learning: { active: false, xp: 0, xpNeeded: 1000 }, paid: { active: false, sources: [], until: null } });
    expect(student({ totalXp: 999 }).tier).toBe('freemium');
    expect(student({ totalXp: 1000 })).toMatchObject({ tier: 'learning', premium: true, learning: { active: true }, paid: { active: false } });
  });

  it('Paid Premium while a grant counts; both show, the tier is paid', () => {
    expect(student({ grants: [{ source: 'subscription', endsAt: at(30) }] })).toMatchObject({ tier: 'paid', premium: true, learning: { active: false }, paid: { active: true, sources: ['subscription'], until: at(30) } });
    expect(student({ totalXp: 1500, grants: [{ source: 'gift', endsAt: at(1) }] })).toMatchObject({ tier: 'paid', learning: { active: true } });
  });

  it('several grants: the latest end; one without an end has no end', () => {
    const two = [{ source: 'subscription' as const, endsAt: at(30) }, { source: 'prize' as const, endsAt: at(60) }];
    expect(student({ grants: two }).paid).toEqual({ active: true, sources: ['subscription', 'prize'], until: at(60) });
    expect(student({ grants: [...two, { source: 'legacy', endsAt: null }] }).paid.until).toBeNull();
  });

  it('payment_premium without any grant is legacy Premium; with grants only they decide', () => {
    expect(student({ paymentPremium: true })).toMatchObject({ tier: 'paid', paid: { active: true, sources: ['legacy'], until: null } });
    expect(student({ paymentPremium: true, hasGrants: true })).toMatchObject({ tier: 'freemium', premium: false });
    expect(student({ paymentPremium: true, hasGrants: true, totalXp: 1000 }).tier).toBe('learning');
  });
});
