import { Prisma } from '@prisma/client';

/**
 * The server's clock for every learning session: lesson flow and Puzzle Mix (no limit); Training Arena, Weekly
 * Challenge and Periodic / Special Arena (5 minutes of this active time; the two challenges also end with their live
 * window, which is real time). The app sends no time: the server counts the active time itself, from its own
 * timestamps, and credits it to what was on screen.
 *
 * Each session has a time mark (`last_activity_at`). A call that ends a stretch of activity credits the
 * seconds since the mark (`gap_seconds`, computed by the database) and moves the mark to now. A paused
 * session (`paused_at` set) counts nothing until it is resumed by the flow's start call.
 */

/** One stretch between two calls counts at most this: a phone left open on a question does not add hours. */
export const STRETCH_CAP_SECONDS = 300;
/**
 * Every flow: a session resumed without a pause call (no network when the app went to the background, or the
 * app was closed) gets this much of the gap counted, a reasonable guess for the time still on screen; the
 * rest of the gap is time away.
 */
export const LOST_PAUSE_CREDIT_SECONDS = 60;
/** Rails attempt rows validate time_taken_in_seconds 0..300 (arena, Puzzle Mix, weekly): never more there. */
export const RAILS_ATTEMPT_MAX_SECONDS = 300;

/** The columns every session query adds: whether it is paused, and the seconds since its time mark. */
export const CLOCK_COLUMNS = Prisma.sql`paused_at,
  GREATEST(0, EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'UTC') - COALESCE(last_activity_at, started_at, (now() AT TIME ZONE 'UTC')))))::int AS gap_seconds`;

export interface ClockState {
  pausedAt: Date | null;
  /** Seconds since the time mark, by the database clock. */
  gapSeconds: number;
  /** Active seconds already counted in the session (time-limited flows). */
  usedSeconds?: number;
  /** The participation limit (Training Arena: 300); undefined for an open flow. */
  limitSeconds?: number;
}

export interface Credit {
  /** Seconds to add to what was on screen. */
  seconds: number;
  /** The limit is used up: the session ends as timeout / time_limit, and the action is not taken. */
  limitReached: boolean;
}

const remainingOf = (s: ClockState) => (s.limitSeconds == null ? Infinity : Math.max(0, s.limitSeconds - (s.usedSeconds ?? 0)));

/** A call while the session is active (answer, hint, solution, skip, reveal, content time, pause, exit). */
export function creditForCall(s: ClockState): Credit {
  if (s.pausedAt) return { seconds: 0, limitReached: remainingOf(s) <= 0 };
  const stretch = Math.max(0, Math.min(Math.round(s.gapSeconds), STRETCH_CAP_SECONDS));
  const remaining = remainingOf(s);
  if (stretch >= remaining) return { seconds: remaining, limitReached: true };
  return { seconds: stretch, limitReached: false };
}

/**
 * The start call on a session still open (the student opens the flow again, e.g. after the app went to the
 * background or was closed, or after a guest registered).
 * - Paused: the time away never counts.
 * - Left active (the pause call never arrived): LOST_PAUSE_CREDIT_SECONDS of the gap at most is counted, the same
 *   adjustment for every flow; a time-limited flow never past its remaining time (reaching it ends the session).
 */
export function creditOnResume(s: ClockState): Credit {
  const remaining = remainingOf(s);
  if (remaining <= 0) return { seconds: 0, limitReached: true };
  if (s.pausedAt) return { seconds: 0, limitReached: false };
  const seconds = Math.max(0, Math.min(Math.round(s.gapSeconds), LOST_PAUSE_CREDIT_SECONDS));
  if (seconds >= remaining) return { seconds: remaining, limitReached: true };
  return { seconds, limitReached: false };
}

/**
 * Seconds left of the limit as of now, for display (null for an open flow). An active session's open
 * stretch already counts (capped as a call would count it); a paused one keeps its time.
 */
export function remainingSeconds(s: ClockState): number | null {
  if (s.limitSeconds == null) return null;
  const open = s.pausedAt ? 0 : Math.max(0, Math.min(Math.round(s.gapSeconds), STRETCH_CAP_SECONDS));
  return Math.max(0, s.limitSeconds - (s.usedSeconds ?? 0) - open);
}

/** Whether a live session's limit is already used up as of now (lazy expiry on reads and starts). */
export const limitUsedUp = (s: ClockState) => s.limitSeconds != null && remainingSeconds(s) === 0;
