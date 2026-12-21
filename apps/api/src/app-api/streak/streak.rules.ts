/**
 * Streak and daily goal rules (2.0; the Rails sign-in streak is not used):
 * - an ACTIVE DAY is an India-time day (APP_TIME_ZONE) on which the student completed at least one learning session
 *   (Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic or Special Arena), counted once however many they
 *   completed. Exited, timed-out and replaced sessions do not count; signing in does not count.
 * - the CURRENT STREAK is the number of active days in a row ending today, or yesterday while today is still open (the
 *   streak is not lost before the day ends). A whole India-time day without an active day resets it to 0; the next active
 *   day starts it again at 1. It keeps counting after the goal is reached.
 * - the STREAK GOAL is 2, 4, 7 or 10 days (profile streak_goal, Rails enum; default 2). When the current streak reaches it,
 *   the matching XP event is awarded once for that streak (its first day identifies it), e.g. streak_goal_4_days.
 * - the DAILY GOAL is 1-4 Lessons a day (profile daily_goal, Rails enum; default 1): different lessons completed that day,
 *   as Rails counted them. When reached, the matching XP event is awarded once a day (daily_goal_1_lesson...).
 * - goals can change at any time; a change counts from the next completed session.
 */

/** Rails BxBlockProfile::Profile::DAILY_GOAL_LESSON_MAPPING (profile daily_goal → lessons a day). */
export const DAILY_GOAL_LESSONS = { super_easy: 1, easy: 2, really_committed: 3, totally_dedicated: 4 } as const;
/** Rails BxBlockProfile::Profile::STREAK_GOAL_DATES_MAPPING (profile streak_goal → days in a row). */
export const STREAK_GOAL_DAYS = { easy: 2, dedicated: 4, super_dedicated: 7, wow_look_at_you: 10 } as const;

export type DailyGoalKey = keyof typeof DAILY_GOAL_LESSONS;
export type StreakGoalKey = keyof typeof STREAK_GOAL_DAYS;

/** The defaults (also the database defaults of bx_block_profile_profiles). */
export const DEFAULT_DAILY_GOAL: DailyGoalKey = 'super_easy';
export const DEFAULT_STREAK_GOAL: StreakGoalKey = 'easy';

export const DAILY_GOAL_VALUES = Object.values(DAILY_GOAL_LESSONS) as number[];
export const STREAK_GOAL_VALUES = Object.values(STREAK_GOAL_DAYS) as number[];

/** XP events (bx_block_educational_gamification_event_points.key), as Rails realigned them. */
export const DAILY_GOAL_EVENT: Record<number, string> = { 1: 'daily_goal_1_lesson', 2: 'daily_goal_2_lessons', 3: 'daily_goal_3_lessons', 4: 'daily_goal_4_lessons' };
export const STREAK_GOAL_EVENT: Record<number, string> = { 2: 'streak_goal_2_days', 4: 'streak_goal_4_days', 7: 'streak_goal_7_days', 10: 'streak_goal_10_days' };

/** A stored goal (unknown or empty: the default) as its number. */
export const dailyGoalOf = (key: string | null | undefined): number => DAILY_GOAL_LESSONS[key as DailyGoalKey] ?? DAILY_GOAL_LESSONS[DEFAULT_DAILY_GOAL];
export const streakGoalOf = (key: string | null | undefined): number => STREAK_GOAL_DAYS[key as StreakGoalKey] ?? STREAK_GOAL_DAYS[DEFAULT_STREAK_GOAL];

/** A number from the app → the Rails enum value to store; null when it is not one of the options. */
export const dailyGoalKeyOf = (lessons: number): DailyGoalKey | null =>
  (Object.entries(DAILY_GOAL_LESSONS).find(([, v]) => v === lessons)?.[0] as DailyGoalKey | undefined) ?? null;
export const streakGoalKeyOf = (days: number): StreakGoalKey | null =>
  (Object.entries(STREAK_GOAL_DAYS).find(([, v]) => v === days)?.[0] as StreakGoalKey | undefined) ?? null;

/** YYYY-MM-DD plus `n` days (calendar arithmetic on the date itself, no time zone involved). */
export function addDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export interface StreakState {
  /** Active days in a row ending today, or yesterday while today is still open; 0 once a whole day was missed. */
  current: number;
  /** The first day of the current streak (null when it is 0): what identifies the streak for its goal XP. */
  startedOn: string | null;
  /** The last active day (any time ago), or null. */
  lastActiveOn: string | null;
  /** Whether today already counts. */
  todayActive: boolean;
  /** The longest run of active days ever. */
  longest: number;
}

/**
 * The streak from the student's active days (YYYY-MM-DD, India time, any order, duplicates allowed) and today (India time).
 * Days after today (clock skew) are ignored.
 */
export function streakOf(activeDays: string[], today: string): StreakState {
  const days = [...new Set(activeDays)].filter((d) => d <= today).sort();
  let longest = 0;
  let run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && addDays(days[i - 1], 1) === days[i] ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  const last = days.length ? days[days.length - 1] : null;
  const alive = last === today || last === addDays(today, -1);
  const current = alive ? run : 0;
  return {
    current,
    startedOn: current ? addDays(last!, -(current - 1)) : null,
    lastActiveOn: last,
    todayActive: last === today,
    longest,
  };
}

/** The month asked for (YYYY-MM), or the current one (India time); null when it is not a valid month. */
export function monthOf(value: string | undefined, today: string): string | null {
  if (value === undefined || value === '') return today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  return value;
}

/** The first day of a month (YYYY-MM-01) and the first day of the next one. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { from: `${month}-01`, to: `${next}-01` };
}
