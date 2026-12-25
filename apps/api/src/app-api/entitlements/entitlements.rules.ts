/**
 * What a student has: Freemium, Learning Premium or Paid Premium. The only place that decides it (EntitlementsService reads
 * the data, every flow asks it):
 * - Freemium: by default.
 * - Learning Premium: 1,000 XP or more now (accounts.total_xp). It follows the XP: the inactivity penalty can take it away.
 * - Paid Premium: while a grant counts (premium_grants: a subscription, a gift, a prize, or legacy). An account with
 *   accounts.payment_premium and no grant at all has it too: Paid Premium from before the grants, never taken away.
 * Learning and Paid Premium give the same. What they change:
 * - Periodic Arena: Freemium enters 3 competitions (campaigns) in all, each with its 3 attempts; Premium is unlimited.
 * - Special Arena: Premium (either) and 5 Shadows. Never without Premium.
 * Everything else is unlimited for everybody: no other flow asks for Premium. The entry itself: campaign-arena.rules.ts.
 */
export const LEARNING_PREMIUM_XP = 1000;

/** premium_grants.source. */
export const GRANT_SOURCES = ['subscription', 'gift', 'prize', 'legacy'] as const;
export type GrantSource = (typeof GRANT_SOURCES)[number];

export const TIERS = ['freemium', 'learning', 'paid'] as const;
export type Tier = (typeof TIERS)[number];

export interface EntitlementInput {
  totalXp: number;
  /** accounts.payment_premium: counts only for an account without any grant. */
  paymentPremium: boolean;
  /** The account has a grant, whether it still counts or not. */
  hasGrants: boolean;
  /** The grants that count now. `endsAt` null: no end. */
  grants: Array<{ source: GrantSource; endsAt: Date | null }>;
}

export interface Entitlement {
  /** `paid` when the student has both. */
  tier: Tier;
  /** Learning or Paid: what the flows check. */
  premium: boolean;
  learning: { active: boolean; xp: number; xpNeeded: number };
  /** `until`: when Paid Premium ends if nothing changes; null: no end, or no Paid Premium. */
  paid: { active: boolean; sources: GrantSource[]; until: Date | null };
}

export function entitlementOf(i: EntitlementInput): Entitlement {
  const learning = { active: i.totalXp >= LEARNING_PREMIUM_XP, xp: i.totalXp, xpNeeded: LEARNING_PREMIUM_XP };
  const legacy = !i.hasGrants && i.paymentPremium;
  const active = legacy || i.grants.length > 0;
  const sources = legacy ? (['legacy'] as GrantSource[]) : GRANT_SOURCES.filter((s) => i.grants.some((g) => g.source === s));
  const endless = legacy || i.grants.some((g) => !g.endsAt);
  const until = !active || endless ? null : new Date(Math.max(...i.grants.map((g) => g.endsAt!.getTime())));
  return { tier: active ? 'paid' : learning.active ? 'learning' : 'freemium', premium: active || learning.active, learning, paid: { active, sources, until } };
}
