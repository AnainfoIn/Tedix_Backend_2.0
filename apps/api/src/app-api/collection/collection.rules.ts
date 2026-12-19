/**
 * Shields and Shadows of the Collection (Profile > Collection), as Rails ShieldsController:
 * - a Shield has a fixed set of Shadows (through its shadow categories) and can be claimed once all of them are unlocked;
 * - a claimed Shield is the student's for good: it is never recalculated;
 * - a claimed Shield can be activated once, ever, and only while no other Shield is active: its XP boost then runs for the
 *   Shield's duration (Rails shields/:id/activate).
 */
export const SHIELD_STATUSES = ['coming_soon', 'locked', 'claimable', 'unlocked'] as const;
export type ShieldStatus = (typeof SHIELD_STATUSES)[number];

export interface ShieldState {
  /** shields.active: only an active Shield can be claimed. */
  active: boolean;
  /** The student has the Shield (an account_shields row). */
  claimed: boolean;
  totalShadows: number;
  unlockedShadows: number;
}

export function shieldStatus(s: ShieldState): ShieldStatus {
  if (s.claimed) return 'unlocked';
  if (s.totalShadows === 0) return 'coming_soon';
  return s.active && s.unlockedShadows >= s.totalShadows ? 'claimable' : 'locked';
}

export const BOOST_STATUSES = ['locked', 'available', 'active', 'expired'] as const;
export type BoostStatus = (typeof BOOST_STATUSES)[number];

/** `running`: active and before its end. `activated`: it was started, now or in the past. */
export function boostStatus(b: { claimed: boolean; activated: boolean; running: boolean }): BoostStatus {
  if (!b.claimed) return 'locked';
  if (b.running) return 'active';
  return b.activated ? 'expired' : 'available';
}
