import { LOST_PAUSE_CREDIT_SECONDS, STRETCH_CAP_SECONDS } from './session-clock';

/**
 * The clock of the timed competitions: Weekly Challenge, Periodic Arena and Special Arena. Each session has 5 minutes of
 * ACTIVE time, counted by the server as every flow counts it (common/session-clock.ts): the seconds between calls are
 * credited to the exercise on screen (at most STRETCH_CAP_SECONDS a stretch), paused time never counts, and a session
 * opened again without a pause call gets LOST_PAUSE_CREDIT_SECONDS of the time away at most. The time used is the sum of
 * its exercises' time_spent_seconds. Its live window (the challenge's week_end_date, the campaign's to_date) is real time:
 * the session ends with it, whatever active time it has left. An admin closing the challenge or campaign ends it too.
 */
export interface ChallengeClock {
  /** Closed by an admin (or the Rails auto-close). */
  closed: boolean;
  /** Active seconds already credited to the session's exercises. */
  usedSeconds: number;
  limitSeconds: number;
  /** Seconds left of the live window, by the database clock (negative once past). */
  windowLeft: number;
  /** Seconds since the session's time mark (last_activity_at). */
  gapSeconds: number;
  paused: boolean;
}

/** Why a session has to end: its active time is used up, its live window ended, or it was closed. */
export type ClockEnd = 'time_limit' | 'window' | 'closed';

/**
 * - `call`: a call of the student on the session (answer, hint, solution, skip, pause, exit): the stretch since the time
 *   mark, at most STRETCH_CAP_SECONDS.
 * - `away`: the session is opened again (start), read, or ended without a call of the student (admin close, results): the
 *   time since the mark is time away, LOST_PAUSE_CREDIT_SECONDS of it at most.
 */
export type CreditMode = 'call' | 'away';

export interface ClockCredit {
  /** Seconds to add to the exercise on screen (never past the 5 minutes or the end of the live window). */
  seconds: number;
  /** null: the session goes on. */
  end: ClockEnd | null;
}

export function clockCredit(c: ChallengeClock, mode: CreditMode): ClockCredit {
  const cap = mode === 'call' ? STRETCH_CAP_SECONDS : LOST_PAUSE_CREDIT_SECONDS;
  const stretch = c.paused ? 0 : Math.max(0, Math.min(Math.round(c.gapSeconds), cap));
  const remaining = Math.max(0, c.limitSeconds - c.usedSeconds);
  // Seconds from the time mark to the end of the live window: nothing counts past it.
  const toWindowEnd = Math.max(0, Math.round(c.gapSeconds + c.windowLeft));
  const seconds = Math.min(stretch, remaining, toWindowEnd);
  // When each end happened, in seconds after the time mark (Infinity: not reached); the earlier one is the reason.
  const timeUpAt = remaining <= stretch ? remaining : Infinity;
  const windowAt = c.windowLeft <= 0 ? toWindowEnd : Infinity;
  if (timeUpAt === Infinity && windowAt === Infinity) return { seconds, end: c.closed ? 'closed' : null };
  return { seconds, end: timeUpAt <= windowAt ? 'time_limit' : 'window' };
}

/**
 * Seconds left as the app shows them: the active time left (the open stretch of an active session already counted, as a
 * call would count it), never past the end of the live window; 0 once ended.
 */
export function clockRemaining(c: ChallengeClock): number {
  const open = c.paused ? 0 : Math.max(0, Math.min(Math.round(c.gapSeconds), STRETCH_CAP_SECONDS));
  return Math.max(0, Math.min(c.limitSeconds - c.usedSeconds - open, c.windowLeft));
}
