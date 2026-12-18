/**
 * The one time zone of the whole application: India (Indian Standard Time, UTC+05:30, no daylight saving), as Rails
 * (config.time_zone = 'Asia/Kolkata'). Every day, week and month boundary the API counts uses it: Weekly Challenge weeks and
 * monthly progress, Puzzle Mix days, Training Arena daily XP, campaign start days, sign-in streaks, admin date filters and
 * analytics. Instants are stored as Rails stores them (UTC wall clock in `timestamp without time zone`) and sent as ISO UTC.
 */
export const APP_TIME_ZONE = 'Asia/Kolkata';

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The wall clock of an instant in a time zone: year, month (1-12), day, weekday (0 = Sunday), hour, minute, second. */
export function wallClock(t: number, timeZone: string = APP_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(t));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  return { y: +get('year'), m: +get('month'), d: +get('day'), dow: WEEKDAY[get('weekday')] ?? 0, h: +get('hour'), min: +get('minute'), s: +get('second') };
}

/** The instant of a wall-clock time in a time zone (daylight saving included, where the zone has it). */
export function zonedInstant(y: number, m: number, d: number, h: number, min: number, s: number, timeZone: string = APP_TIME_ZONE): Date {
  const wanted = Date.UTC(y, m - 1, d, h, min, s);
  const offsetAt = (t: number) => {
    const w = wallClock(t, timeZone);
    return Date.UTC(w.y, w.m - 1, w.d, w.h, w.min, w.s) - t;
  };
  let t = wanted - offsetAt(wanted);
  t = wanted - offsetAt(t);
  return new Date(t);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The day (YYYY-MM-DD) an instant falls on, India time. */
export function dayOf(at: Date, timeZone: string = APP_TIME_ZONE): string {
  const w = wallClock(at.getTime(), timeZone);
  return `${w.y}-${pad(w.m)}-${pad(w.d)}`;
}

/** 00:00 India time of the day an instant falls on (today by default), as an instant. */
export function startOfDay(at: Date = new Date(), timeZone: string = APP_TIME_ZONE): Date {
  const w = wallClock(at.getTime(), timeZone);
  return zonedInstant(w.y, w.m, w.d, 0, 0, 0, timeZone);
}

/** Whole days between the days (India time) of two instants: 0 the same day, 1 the day after... */
export function daysBetween(from: Date, to: Date, timeZone: string = APP_TIME_ZONE): number {
  return Math.round((Date.parse(`${dayOf(to, timeZone)}T00:00:00Z`) - Date.parse(`${dayOf(from, timeZone)}T00:00:00Z`)) / 86_400_000);
}

/**
 * SQL: a day (YYYY-MM-DD) given by the admin → the UTC wall clock of 00:00 India time that day, to compare with Rails'
 * `timestamp without time zone` columns. `param` is the placeholder of the day ($1...).
 */
export const sqlDayStart = (param: string) => `((${param}::date)::timestamp AT TIME ZONE '${APP_TIME_ZONE}' AT TIME ZONE 'UTC')`;
/** SQL: the UTC wall clock of 00:00 India time the day AFTER the given day (an exclusive end). */
export const sqlDayEnd = (param: string) => `(((${param}::date) + 1)::timestamp AT TIME ZONE '${APP_TIME_ZONE}' AT TIME ZONE 'UTC')`;
/** SQL: a Rails UTC wall-clock column read as India local time (for day / month grouping). */
export const sqlLocal = (column: string) => `((${column}) AT TIME ZONE 'UTC' AT TIME ZONE '${APP_TIME_ZONE}')`;
