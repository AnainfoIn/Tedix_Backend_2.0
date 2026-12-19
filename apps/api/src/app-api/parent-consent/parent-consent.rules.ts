/**
 * Parent consent for physical prizes (db change 022, table parent_consents), kept free of the database so it can be
 * tested on its own. A student who wins a physical prize gives a parent's email and phone; the parent gets an email
 * with a link, sees which details Tedix keeps and why, and accepts or declines. A gift is shipped only after a parent
 * accepted (the claim with the address can come before). One consent per student: asking again (another parent, or
 * after a decline) replaces it. Accepting also sets the Rails profile's parent_verified.
 */

export const CONSENT_STATUSES = ['not_requested', 'pending', 'accepted', 'declined'] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

/** How long the parent's link works. */
export const CONSENT_LINK_DAYS = 14;

export interface ConsentRow {
  status: string;
  tokenExpiresAt: Date | null;
}

/** The student's consent: not asked yet, waiting for the parent, accepted or declined. An unanswered expired link: pending. */
export const consentStatusOf = (row: ConsentRow | null | undefined): ConsentStatus =>
  !row ? 'not_requested' : (CONSENT_STATUSES as readonly string[]).includes(row.status) ? (row.status as ConsentStatus) : 'pending';

/** Why the parent cannot answer with this link now; null when they can. */
export function decideBlockedReason(row: ConsentRow | null, now = new Date()): 'invalid' | 'expired' | 'decided' | null {
  if (!row) return 'invalid';
  if (row.status !== 'pending') return 'decided';
  if (!row.tokenExpiresAt || row.tokenExpiresAt <= now) return 'expired';
  return null;
}

/** Shipping a gift waits for the parent; null when it can be shipped. */
export function shipBlockedByConsent(status: ConsentStatus): string | null {
  if (status === 'accepted') return null;
  if (status === 'declined') return 'The parent declined: physical prizes cannot be sent to this student.';
  if (status === 'pending') return 'Waiting for the parent to confirm (the consent email was sent).';
  return 'The student has not asked a parent to confirm yet.';
}
