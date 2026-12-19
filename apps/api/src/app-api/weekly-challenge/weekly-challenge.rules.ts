import { APP_TIME_ZONE, wallClock, zonedInstant } from '../../common/time-zone';

/**
 * Weekly Challenge rules:
 * - an admin publishes one challenge per grade and week, with one AHA exercise (weekly_challenges.exercise_ids; the same
 *   exercise can be used again in another week). The week is set by the server: the upcoming Monday 00:00 to Sunday
 *   23:59:59, India time (APP_TIME_ZONE). A draft, published or closed challenge blocks its grade's week. A published
 *   challenge cannot be edited, only closed. The app lists the published challenges live now, of the student's country
 *   and grade (the challenge's grade, weekly_challenges.category_id, is the grade of the student's profile). Challenges
 *   saved before these rules (several exercises, any window of up to 7 days) keep working as they are.
 * - a student attempts a challenge once: starting it creates the one session, which can be resumed, never started again.
 * - 5 minutes of ACTIVE time per session, counted by the server (common/challenge-clock.ts): paused time never counts, and
 *   a session opened again without a pause call gets 60 s of the time away at most. The student can resume the session as
 *   long as its live window is open; the window is real time and ends the session whatever time is left. The session ends
 *   at whichever comes first (time_limit / window_ended); an admin closing the challenge ends it at once (challenge_closed).
 *   An ended session keeps its answers, XP and time, and can't be resumed.
 * - the session completes when all its exercises are finished (correct, Solution or Skip, whatever the score).
 * - the Weekly Shadow: TWO CONSECUTIVE weekly challenges completed correctly = 1 Shadow to claim. Correctly: completed with
 *   every exercise's final answer right (a right answer after a retry counts; Solution, Skip, time out, exit, window end or
 *   close do not). The challenges are those of the student's country and grade, in week order (a week with no challenge for
 *   the grade is no gap). A challenge missed (its week over, not played) or not done correctly resets the progress; the one
 *   live now and not played yet keeps it. After a Shadow is earned the count starts again. The rule applies from the week of
 *   WEEKLY_SHADOW_RULE_FROM; Shadows earned before under the old monthly rule (2 completed in a calendar month, India time)
 *   stay claimable, and every Shadow earned and not claimed is kept.
 * - XP as the other competitions: 10 per first-try correct answer, 5 after a wrong answer; no joining XP.
 * Rails tables (weekly_challenge_sessions, weekly_challenge_attempts) are written in the Rails format, so monthly winners
 * (finest_weekly_challenger), the profile report and Shadows read them as before.
 */
/** Active seconds per session (paused time never counts). */
export const WEEKLY_TIME_LIMIT_SECONDS = 300;
/** Consecutive challenges completed correctly per Shadow (before WEEKLY_SHADOW_RULE_FROM: completed ones in one calendar month). */
export const WEEKLY_CHALLENGES_PER_SHADOW = 2;
/**
 * The consecutive-correct rule counts the challenges of the weeks from this one (Monday 21 Dec 2026, 00:00 India time); the
 * challenges of earlier weeks keep the old monthly rule, so no Shadow earned under it is lost.
 */
export const WEEKLY_SHADOW_RULE_FROM = '2026-12-20T18:30:00.000Z';
/**
 * The start of the consecutive rule: WEEKLY_SHADOW_RULE_FROM. Outside production (tests, local) the optional
 * WEEKLY_SHADOW_RULE_FROM setting (an ISO time) can move it; in production the agreed start is always used.
 */
export const shadowRuleFrom = (): string => {
  const v = process.env.NODE_ENV === 'production' ? undefined : process.env.WEEKLY_SHADOW_RULE_FROM;
  return v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : WEEKLY_SHADOW_RULE_FROM;
};
/** How many of the latest challenges the progress lists. */
export const WEEKLY_RECENT_RESULTS = 6;
/** The month of the progress: India time, the application's one time zone (common/time-zone.ts), as Rails. */
export const WEEKLY_TIME_ZONE = APP_TIME_ZONE;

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
 * The week of a weekly challenge: Monday 00:00 to Sunday 23:59:59, India time (the application's one time zone), one per
 * grade and week; the admin picks a week that has not started (admin/weekly-challenges/weekly-challenge-lifecycle.ts).
 */
export const WEEKLY_ADMIN_TIME_ZONE = APP_TIME_ZONE;
const DAY_MS = 86_400_000;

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

// ---------------------------------------------------------------- Weekly Shadow (two consecutive correct)

/** A challenge, for the student: done correctly, done but not correctly, missed (over, not played), or pending (live, not done). */
export type WeekResult = 'correct' | 'incorrect' | 'missed' | 'pending';

export interface WeekEntry {
  /** The student's session of it, if any: its status (WEEKLY_STATUS) and flow_version. */
  sessionStatus: number | null;
  flowVersion: number | null;
  /** 2.0 sessions: the final state of each exercise (pending, retrying, correct, solution, skipped). */
  itemStates: string[];
  /** Old Rails sessions: completed with its answer (as the old monthly progress counted them). */
  counted: boolean;
  /** The challenge is over: its week ended or it was closed. */
  over: boolean;
}

/** Completed with every exercise's final answer right (after a retry too); never with Solution or Skip. */
export const allCorrect = (states: string[]) => states.length > 0 && states.every((s) => s === 'correct');

export function weekResultOf(e: WeekEntry): WeekResult {
  if (e.sessionStatus === null) return e.over ? 'missed' : 'pending';
  if (e.flowVersion !== WEEKLY_FLOW_VERSION) return e.counted ? 'correct' : 'incorrect';
  if (e.sessionStatus === WEEKLY_STATUS.completed) return allCorrect(e.itemStates) ? 'correct' : 'incorrect';
  if (e.sessionStatus === WEEKLY_STATUS.started) return e.over ? 'incorrect' : 'pending';
  return 'incorrect';
}

/**
 * The Shadows two consecutive correct challenges earn, oldest first: each correct one adds 1, the 2nd gives a Shadow and
 * starts again; a missed or incorrect one resets; a pending one (live, not done yet) changes nothing.
 */
export function streakOf(results: WeekResult[]): { earned: number; current: number } {
  let current = 0;
  let earned = 0;
  for (const r of results) {
    if (r === 'pending') continue;
    if (r !== 'correct') {
      current = 0;
      continue;
    }
    current += 1;
    if (current === WEEKLY_CHALLENGES_PER_SHADOW) {
      earned += 1;
      current = 0;
    }
  }
  return { earned, current };
}
