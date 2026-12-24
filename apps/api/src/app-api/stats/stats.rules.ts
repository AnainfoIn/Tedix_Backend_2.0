import { lessonGrade } from '../achievements/monthly-job.rules';
import { addDays } from '../streak/streak.rules';

/**
 * Profile > Collection > Stats: the rules, kept free of the database so they can be tested. Days are India-time dates
 * (YYYY-MM-DD, common/time-zone.ts), so every period is plain calendar arithmetic.
 *
 * - AVERAGE GRADE: the average of the completed Lessons' grades (1 to 10, the result screen's grade). A Lesson repeated in the
 *   period counts once, with its best grade, as the monthly title "Performer of the Month".
 * - LESSONS FINISHED: different completed Lessons (a repeat counts once per period, as the daily goal).
 * - MINUTES SPENT: the active time on exercises in all six flows, left sessions included. Seconds are added first, then rounded down.
 * - XP EARNED: everything added to the XP history (rewards and Shield boost included); penalties are not subtracted.
 * - CHALLENGES BEATEN: every successful Puzzle Mix, Training Arena and Weekly Challenge run (stats.sources.ts).
 * Because repeats count once per period, weeks do not have to add up to their month.
 */

export const PERIOD_TYPES = ['week', 'month', 'year'] as const;
export type PeriodType = (typeof PERIOD_TYPES)[number];
/** What the best part of a period is: the best day of a week, week of a month, month of a year. */
export const BEST_UNIT = { week: 'day', month: 'week', year: 'month' } as const satisfies Record<PeriodType, string>;

/** Calendar days, both included. */
export interface DayRange {
  from: string;
  to: string;
}

/** A completed Lesson session: its day, and its exercises (all, and right the first time). */
export interface LessonDone {
  lessonId: string;
  day: string;
  firstTry: number;
  total: number;
}

/** Everything the statistics need of one student except the XP, which is read for the period asked for. */
export interface StatsHistory {
  lessons: LessonDone[];
  /** Active seconds per day (a day with a finished exercise and no time has 0). */
  seconds: Array<{ day: string; seconds: number }>;
  /** Challenges beaten per day. */
  beaten: Array<{ day: string; count: number }>;
}

const pad = (n: number) => String(n).padStart(2, '0');
const within = (day: string, r: DayRange) => day >= r.from && day <= r.to;
const round1 = (v: number) => Math.round(v * 10) / 10;

/** The last day of a month (1-12). */
const lastDay = (year: number, month: number) => `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;

/** The week (Monday to Sunday), calendar month or calendar year a day is in. */
export function periodOf(type: PeriodType, day: string): DayRange {
  const [y, m] = day.split('-').map(Number);
  if (type === 'year') return { from: `${y}-01-01`, to: `${y}-12-31` };
  if (type === 'month') return { from: `${y}-${pad(m)}-01`, to: lastDay(y, m) };
  const sinceMonday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  const from = addDays(day, -sinceMonday);
  return { from, to: addDays(from, 6) };
}
export const periodBefore = (type: PeriodType, p: DayRange) => periodOf(type, addDays(p.from, -1));
export const periodAfter = (type: PeriodType, p: DayRange) => periodOf(type, addDays(p.to, 1));

/** The parts a period is compared by: its days, its weeks (Monday to Sunday, cut at the month's edges) or its months. */
export function partsOf(type: PeriodType, p: DayRange): DayRange[] {
  const parts: DayRange[] = [];
  for (let from = p.from; from <= p.to; from = addDays(parts[parts.length - 1].to, 1)) {
    const end = type === 'week' ? from : periodOf(type === 'month' ? 'week' : 'month', from).to;
    parts.push({ from, to: end < p.to ? end : p.to });
  }
  return parts;
}

/** The same day a month earlier; the month's last day when it is shorter (31 March: 28 February). */
export function monthBefore(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const [year, month] = m === 1 ? [y - 1, 12] : [y, m - 1];
  const last = lastDay(year, month);
  const same = `${year}-${pad(month)}-${pad(d)}`;
  return same < last ? same : last;
}

/** The average grade of the Lessons completed in a range (one decimal), each with its best grade; null without a graded one. */
export function averageGrade(lessons: LessonDone[], range: DayRange): number | null {
  const best = new Map<string, number>();
  for (const l of lessons) {
    const grade = within(l.day, range) ? lessonGrade(l.firstTry, l.total) : null;
    if (grade != null) best.set(l.lessonId, Math.max(best.get(l.lessonId) ?? 0, grade));
  }
  return best.size ? round1([...best.values()].reduce((a, b) => a + b, 0) / best.size) : null;
}

export const lessonsFinished = (lessons: LessonDone[], range: DayRange) => new Set(lessons.filter((l) => within(l.day, range)).map((l) => l.lessonId)).size;

/** The change between two average grades as shown (so 8.1 and 7.8 always give 0.3); null when one of them is missing. */
export function compareGrades(current: number | null, before: number | null) {
  if (current == null || before == null) return null;
  const change = round1(current - before);
  return { averageGrade: before, change, trend: change > 0 ? ('up' as const) : change < 0 ? ('down' as const) : ('same' as const) };
}

/** The part of the period with the best average grade (the latest one when equal); null without a graded Lesson. */
export function bestPart(type: PeriodType, period: DayRange, lessons: LessonDone[]) {
  let best: { unit: (typeof BEST_UNIT)[PeriodType]; from: string; to: string; averageGrade: number } | null = null;
  for (const part of partsOf(type, period)) {
    const grade = averageGrade(lessons, part);
    if (grade != null && (!best || grade >= best.averageGrade)) best = { unit: BEST_UNIT[type], ...part, averageGrade: grade };
  }
  return best;
}

/**
 * The first day of the student's statistics: the first recorded activity (a Lesson, an exercise or XP earned), never before
 * the account was created; today when there is none yet.
 */
export function firstDayOf(history: StatsHistory, firstXpDay: string | null, accountDay: string, today: string): string {
  const days = [...history.lessons, ...history.seconds, ...history.beaten].map((x) => x.day);
  if (firstXpDay) days.push(firstXpDay);
  const first = days.reduce((a, b) => (b < a ? b : a), today);
  return first > accountDay ? first : accountDay < today ? accountDay : today;
}

/** A date whose period is before the student's first one or after the current one. */
export class PeriodOutOfRange extends Error {
  constructor(readonly allowed: DayRange) {
    super(`Statistics can be viewed from ${allowed.from} to ${allowed.to}.`);
  }
}

/** The period to show: the one `date` is in (today by default). `first`: the first day of the student's statistics. */
export function resolvePeriod(type: PeriodType, date: string | undefined, first: string, today: string) {
  const period = periodOf(type, date ?? today);
  if (period.to < first || period.from > today) throw new PeriodOutOfRange({ from: periodOf(type, first).from, to: today });
  const previous = periodBefore(type, period);
  const next = periodAfter(type, period);
  return {
    period,
    inProgress: period.to >= today,
    navigation: { previous: previous.to >= first ? previous.from : null, next: next.from <= today ? next.from : null },
  };
}

const sumIn = <T extends { day: string }>(rows: T[], range: DayRange, of: (row: T) => number) => rows.reduce((n, r) => (within(r.day, range) ? n + of(r) : n), 0);

/** The statistics of one period; the XP is added by the service. */
export function periodStats(type: PeriodType, period: DayRange, history: StatsHistory) {
  const grade = averageGrade(history.lessons, period);
  return {
    averageGrade: grade,
    lessonsFinished: lessonsFinished(history.lessons, period),
    minutesSpent: Math.floor(sumIn(history.seconds, period, (r) => r.seconds) / 60),
    challengesBeaten: sumIn(history.beaten, period, (r) => r.count),
    comparison: compareGrades(grade, averageGrade(history.lessons, periodBefore(type, period))),
    best: bestPart(type, period, history.lessons),
  };
}

/** The Collection tab: the whole history, its average grade compared with the one of a month ago. */
export function overviewStats(history: Pick<StatsHistory, 'lessons' | 'beaten'>, today: string) {
  const until = (to: string): DayRange => ({ from: '0000-01-01', to });
  const grade = averageGrade(history.lessons, until(today));
  return {
    averageGrade: grade,
    comparison: compareGrades(grade, averageGrade(history.lessons, until(monthBefore(today)))),
    lessonsFinished: lessonsFinished(history.lessons, until(today)),
    challengesBeaten: sumIn(history.beaten, until(today), (r) => r.count),
  };
}
