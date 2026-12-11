import { STRETCH_CAP_SECONDS } from '../common/session-clock';

/**
 * Weekly Challenge rules:
 * - an admin publishes challenges (one or several a week), each with the exercises picked for it (weekly_challenges.exercise_ids,
 *   in that order) and a live window: week_start_date to week_end_date, 7 days at most, starting at any time. A published
 *   challenge cannot be edited, only closed. The app lists the published challenges live now, of the student's country and
 *   grade (the challenge's grade, weekly_challenges.category_id, is the grade of the student's profile); several can be live.
 * - a student attempts a challenge once: starting it creates the one session, which can be resumed, never started again.
 * - two clocks, both on the server and never paused (the app going to the background, closing or losing the network
 *   does not stop them): 5 minutes from the start of the session, and the live window. The session ends at whichever
 *   comes first (time_limit / window_ended); an admin closing the challenge ends it too (challenge_closed). An ended
 *   session keeps its answers, XP and time, and can't be resumed.
 * - the session completes when all its exercises are finished (correct, Solution or Skip, whatever the score). Only a
 *   completed session counts for the monthly progress: 1 completed challenge = 1, every 2 in a calendar month (India
 *   time) = 1 Shadow to claim; Shadows earned and not claimed are kept after the month ends.
 * - XP as the other competitions: 10 per first-try correct answer, 5 after a wrong answer; no joining XP.
 * Rails tables (weekly_challenge_sessions, weekly_challenge_attempts) are written in the Rails format, so monthly winners
 * (finest_weekly_challenger), the profile report and Shadows read them as before.
 */
export const WEEKLY_TIME_LIMIT_SECONDS = 300;
/** The longest live window an admin can give a challenge. */
export const WEEKLY_MAX_WINDOW_DAYS = 7;
/** Completed challenges per Shadow, in one calendar month. */
export const WEEKLY_CHALLENGES_PER_SHADOW = 2;
/** The month of the progress: India time, as Rails (Asia/Kolkata). */
export const WEEKLY_TIME_ZONE = 'Asia/Kolkata';

/** weekly_challenges.status, as the Rails enum. */
export const CHALLENGE_STATUS = { draft: 0, published: 1, closed: 2 } as const;
/** weekly_challenge_sessions.status, as the Rails enum. */
export const WEEKLY_STATUS = { started: 0, completed: 1, timeout: 2, exited: 3 } as const;
export const WEEKLY_STATUS_NAME = ['started', 'completed', 'timeout', 'exited'] as const;

/**
 * Why a session ended (weekly_challenge_sessions.ended_reason) and the Rails status written with it:
 * completed (1); exited (3): the student left; time_limit (2): the 5 minutes; window_ended (2): the live window;
 * challenge_closed (3): an admin closed the challenge.
 */
export const ENDED = {
  completed: WEEKLY_STATUS.completed,
  exited: WEEKLY_STATUS.exited,
  time_limit: WEEKLY_STATUS.timeout,
  window_ended: WEEKLY_STATUS.timeout,
  challenge_closed: WEEKLY_STATUS.exited,
} as const;
export type EndedReason = keyof typeof ENDED;

/** Rails competition_type in the XP events of Weekly Challenge answers. */
export const COMPETITION_TYPE = 'weekly_challenge';
export const WEEKLY_FLOW_VERSION = 2;

/** The clocks of a session as the database reports them (seconds, negative once past). */
export interface DeadlineState {
  /** The challenge is closed (by an admin, or the Rails auto-close). */
  closed: boolean;
  /** Seconds left of the 5 minutes (started_at + 300 - now). */
  timeLeft: number;
  /** Seconds left of the live window (week_end_date - now). */
  windowLeft: number;
  /** Seconds since the session's time mark (last_activity_at). */
  gapSeconds: number;
  paused: boolean;
}


/**
 * Whether the session has to end now, and why: the clock that ran out first (time_limit or window_ended), or the
 * challenge closed. null: it goes on.
 */
export function endOf(s: DeadlineState): EndedReason | null {
  const first = Math.min(s.timeLeft, s.windowLeft);
  if (first <= 0) return s.timeLeft <= s.windowLeft ? 'time_limit' : 'window_ended';
  return s.closed ? 'challenge_closed' : null;
}

/**
 * Seconds to credit to the exercise on screen for the stretch since the time mark: none while paused (the app is away;
 * the clocks still run), never past the end of the session (the earlier clock), at most STRETCH_CAP_SECONDS.
 */
export function stretchOf(s: DeadlineState): number {
  if (s.paused) return 0;
  const toEnd = s.gapSeconds + Math.min(s.timeLeft, s.windowLeft);
  return Math.max(0, Math.min(Math.round(s.gapSeconds), Math.round(toEnd), STRETCH_CAP_SECONDS));
}

/** Seconds left as the app shows them: the earlier of the two clocks; 0 once ended. */
export const remainingOf = (s: DeadlineState) => Math.max(0, Math.min(s.timeLeft, s.windowLeft));
