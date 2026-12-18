/**
 * Weekly Challenge rules:
 * - an admin publishes one challenge per grade and week, with one AHA exercise (weekly_challenges.exercise_ids; the same
 *   exercise can be used again in another week). The week is set by the server: the upcoming Monday 00:00 to Sunday
 *   23:59:59 (WEEKLY_ADMIN_TIME_ZONE). A draft, published or closed challenge blocks its grade's week. A published
 *   challenge cannot be edited, only closed. The app lists the published challenges live now, of the student's country
 *   and grade (the challenge's grade, weekly_challenges.category_id, is the grade of the student's profile). Challenges
 *   saved before these rules (several exercises, any window of up to 7 days) keep working as they are.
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

/**
 * The admin's week: one weekly challenge per grade and week, Monday 00:00 to Sunday 23:59:59 of this one time zone (all
 * countries for now). The admin cannot pick the dates: a new challenge is always for the upcoming week.
 */
export const WEEKLY_ADMIN_TIME_ZONE = 'Europe/Bucharest';
const DAY_MS = 86_400_000;
const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The wall clock of an instant in a time zone: year, month (1-12), day, weekday (0 = Sunday), hour, minute, second. */
function wallClock(t: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(t));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  return { y: +get('year'), m: +get('month'), d: +get('day'), dow: WEEKDAY[get('weekday')] ?? 0, h: +get('hour'), min: +get('minute'), s: +get('second') };
}

/** The instant of a wall-clock time in a time zone (daylight saving included). */
export function zonedInstant(y: number, m: number, d: number, h: number, min: number, s: number, timeZone: string): Date {
  const wanted = Date.UTC(y, m - 1, d, h, min, s);
  const offsetAt = (t: number) => {
    const w = wallClock(t, timeZone);
    return Date.UTC(w.y, w.m - 1, w.d, w.h, w.min, w.s) - t;
  };
  let t = wanted - offsetAt(wanted);
  t = wanted - offsetAt(t);
  return new Date(t);
}

/** Monday 00:00 to Sunday 23:59:59 (in the time zone) of the week that starts `weeksAhead` Mondays after the one of `at`. */
function weekFrom(at: Date, weeksAhead: number, timeZone: string) {
  const w = wallClock(at.getTime(), timeZone);
  const monday = new Date(Date.UTC(w.y, w.m - 1, w.d) - ((w.dow + 6) % 7) * DAY_MS + weeksAhead * 7 * DAY_MS);
  const sunday = new Date(monday.getTime() + 6 * DAY_MS);
  return {
    start: zonedInstant(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate(), 0, 0, 0, timeZone),
    end: zonedInstant(sunday.getUTCFullYear(), sunday.getUTCMonth() + 1, sunday.getUTCDate(), 23, 59, 59, timeZone),
  };
}

/** The week a new weekly challenge gets: the next Monday to Sunday (from a Monday too, the following one). */
export const upcomingWeek = (now = new Date(), timeZone = WEEKLY_ADMIN_TIME_ZONE) => weekFrom(now, 1, timeZone);
/** The week an instant falls in (to find the grade's challenge of the same week). */
export const weekOf = (at: Date, timeZone = WEEKLY_ADMIN_TIME_ZONE) => weekFrom(at, 0, timeZone);
