/**
 * Weekly Challenge rules:
 * - an admin publishes challenges (one or several a week), each with the exercises picked for it (weekly_challenges.exercise_ids,
 *   in that order) and a live window: week_start_date to week_end_date, 7 days at most, starting at any time. A published
 *   challenge cannot be edited, only closed. The app lists the published challenges live now, of the student's country and
 *   grade (the challenge's grade, weekly_challenges.category_id, is the grade of the student's profile); several can be live.
 * - a student attempts a challenge once: starting it creates the one session, which can be resumed, never started again.
 * - 5 minutes of ACTIVE time per session, counted by the server (common/challenge-clock.ts): paused time never counts, and
 *   a session opened again without a pause call gets 60 s of the time away at most. The student can resume the session as
 *   long as its live window is open; the window is real time and ends the session whatever time is left. The session ends
 *   at whichever comes first (time_limit / window_ended); an admin closing the challenge ends it at once (challenge_closed).
 *   An ended session keeps its answers, XP and time, and can't be resumed.
 * - the session completes when all its exercises are finished (correct, Solution or Skip, whatever the score). Only a
 *   completed session counts for the monthly progress: 1 completed challenge = 1, every 2 in a calendar month (India
 *   time) = 1 Shadow to claim; Shadows earned and not claimed are kept after the month ends.
 * - XP as the other competitions: 10 per first-try correct answer, 5 after a wrong answer; no joining XP.
 * Rails tables (weekly_challenge_sessions, weekly_challenge_attempts) are written in the Rails format, so monthly winners
 * (finest_weekly_challenger), the profile report and Shadows read them as before.
 */
/** Active seconds per session (paused time never counts). */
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
 * challenge_closed (2): an admin closed the challenge (timeout, as Periodic and Special Arena write it for a closed campaign).
 */
export const ENDED = {
  completed: WEEKLY_STATUS.completed,
  exited: WEEKLY_STATUS.exited,
  time_limit: WEEKLY_STATUS.timeout,
  window_ended: WEEKLY_STATUS.timeout,
  challenge_closed: WEEKLY_STATUS.timeout,
} as const;
export type EndedReason = keyof typeof ENDED;

/** Rails competition_type in the XP events of Weekly Challenge answers. */
export const COMPETITION_TYPE = 'weekly_challenge';
export const WEEKLY_FLOW_VERSION = 2;
