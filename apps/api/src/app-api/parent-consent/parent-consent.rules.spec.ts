import { consentStatusOf, decideBlockedReason, shipBlockedByConsent } from './parent-consent.rules';

const now = new Date('2027-01-20T10:00:00Z');
const later = new Date('2027-01-30T10:00:00Z');
const before = new Date('2027-01-10T10:00:00Z');

describe('Parent consent rules', () => {
  it('reads the status of a student, not asked yet without a row', () => {
    expect(consentStatusOf(null)).toBe('not_requested');
    expect(consentStatusOf({ status: 'pending', tokenExpiresAt: later })).toBe('pending');
    expect(consentStatusOf({ status: 'accepted', tokenExpiresAt: null })).toBe('accepted');
    expect(consentStatusOf({ status: 'declined', tokenExpiresAt: null })).toBe('declined');
    expect(consentStatusOf({ status: 'odd', tokenExpiresAt: null })).toBe('pending');
  });

  it('lets the parent answer once, with a link that has not expired', () => {
    expect(decideBlockedReason({ status: 'pending', tokenExpiresAt: later }, now)).toBeNull();
    expect(decideBlockedReason({ status: 'pending', tokenExpiresAt: before }, now)).toBe('expired');
    expect(decideBlockedReason({ status: 'pending', tokenExpiresAt: null }, now)).toBe('expired');
    expect(decideBlockedReason({ status: 'accepted', tokenExpiresAt: later }, now)).toBe('decided');
    expect(decideBlockedReason(null, now)).toBe('invalid');
  });

  it('ships a physical prize only after the parent accepted', () => {
    expect(shipBlockedByConsent('accepted')).toBeNull();
    expect(shipBlockedByConsent('declined')).toMatch(/declined/);
    expect(shipBlockedByConsent('pending')).toMatch(/Waiting/);
    expect(shipBlockedByConsent('not_requested')).toMatch(/not asked/);
  });
});
