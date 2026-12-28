/**
 * Guest Flow rules (db/changes/019, docs/APP_API.md "Guest Flow"):
 * - Explore → an AHA exercise of Romania (POST /guest/aha, graded by the server; none: the app's own one and POST
 *   /guest/aha-completed; 50 XP once in both cases) → the landing
 *   screen. A guest is a normal accounts row (Rails type EmailAccount, not activated, guest-<uuid>@guest.invalid, no
 *   leaderboard row) with an app_guest_accounts row beside it. One live guest per device (the app's device id).
 * - 3 minutes on the server clock, started once: by POST /guest/timer/start (the app sends it when the curriculum is
 *   loaded) or by the guest's first learning write. Lessons, Puzzle Mix, Training Arena and Weekly Challenge only; every
 *   other route answers 403 ACCOUNT_REQUIRED. After the 3 minutes: reads and pause only (403 GUEST_WINDOW_ENDED), with 5
 *   seconds of grace for an answer already on its way (never for a start).
 * - Activity time is the shared session clock's: nothing special for guests. Registering turns the SAME account into a
 *   real one; the student opens the activity again and its start call resumes it (60 s of the time away at most).
 * - Deadline (delete_after): created + 30 min until the 3 minutes start, then their end + 20 min (registration and email
 *   verification). An email verification link of a guest is valid until it. Past it (and CLEANUP_MARGIN_SECONDS more), the
 *   guest and all its data are deleted by GuestCleanupService.
 * - Logging in to an existing account never moves anything from the guest: the guest is deleted afterwards.
 */
export const GUEST_WINDOW_SECONDS = 180;
/** After the 3 minutes: time to register (Google) or sign up and open the verification link (email). */
export const GUEST_GRACE_SECONDS = 20 * 60;
/** A guest whose 3 minutes never started is deleted this long after it was created. */
export const GUEST_UNSTARTED_SECONDS = 30 * 60;
/** An answer already on its way when the 3 minutes end is still taken (never a start). */
export const GUEST_ANSWER_GRACE_SECONDS = 5;
/** The cleanup deletes a guest only this long after its deadline: a registration that started in time always finishes. */
export const GUEST_CLEANUP_MARGIN_SECONDS = 120;
/** Guests deleted per cleanup run, and how often it runs. */
export const GUEST_CLEANUP_BATCH = 50;
export const GUEST_CLEANUP_INTERVAL_MS = 60_000;
/** The reserved email domain of guest accounts (.invalid never delivers; sign-up refuses it). */
export const GUEST_EMAIL_DOMAIN = 'guest.invalid';
export const isGuestEmail = (email: string | null | undefined) => !!email && email.toLowerCase().endsWith(`@${GUEST_EMAIL_DOMAIN}`);
/** The XP event of the guest's AHA exercise (50 XP, db/changes/019). */
export const GUEST_AHA_EVENT_KEY = 'guest_aha_completed';

export type GuestState = 'not_started' | 'active' | 'ended';

/** The guest's 3 minutes as the database reports them (seconds; negative once past). */
export interface GuestClock {
  windowStarted: boolean;
  /** Seconds left of the 3 minutes (window_ends_at - now); null before they start. */
  windowLeft: number | null;
  /** Seconds left before the guest is deleted (delete_after - now). */
  deleteLeft: number;
}

export const stateOf = (c: GuestClock): GuestState => (!c.windowStarted ? 'not_started' : (c.windowLeft ?? 0) > 0 ? 'active' : 'ended');

/** Seconds of the 3 minutes left as the app shows them (180 before they start, 0 once ended). */
export const remainingOf = (c: GuestClock) => (!c.windowStarted ? GUEST_WINDOW_SECONDS : Math.max(0, c.windowLeft ?? 0));

/**
 * What the guard does with a guest's call: `ok`; `start-window` (a write before the 3 minutes started: they start now);
 * `ended` (403 GUEST_WINDOW_ENDED). Reads are always ok.
 */
export function guestCallOutcome(c: GuestClock, method: string, access: { start?: boolean; pause?: boolean; anytime?: boolean }): 'ok' | 'start-window' | 'ended' {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return 'ok';
  if (access.anytime || access.pause) return 'ok';
  if (!c.windowStarted) return 'start-window';
  const left = c.windowLeft ?? 0;
  if (left > 0) return 'ok';
  if (!access.start && left > -GUEST_ANSWER_GRACE_SECONDS) return 'ok';
  return 'ended';
}
