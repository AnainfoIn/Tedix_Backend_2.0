/**
 * The admin's one time zone: India (Indian Standard Time, UTC+05:30, no daylight saving), the same as the API
 * (apps/api/src/common/time-zone.ts) and Rails. Every date and time the admin shows or types is India time, whatever the
 * time zone of the admin's computer; the API receives and sends instants (ISO, UTC).
 */
export const APP_TIME_ZONE = 'Asia/Kolkata';
export const APP_TIME_ZONE_LABEL = 'India time (IST)';
const OFFSET_MS = 330 * 60_000; // +05:30, all year

const pad = (n: number) => String(n).padStart(2, '0');
/** The India wall clock of an instant, read with the UTC getters. */
const wall = (at: Date) => new Date(at.getTime() + OFFSET_MS);

/** "YYYY-MM-DD" of the India day of an instant (today by default), moved by `offsetDays`. */
export function dayIso(at: Date = new Date(), offsetDays = 0): string {
  const w = wall(new Date(at.getTime() + offsetDays * 86_400_000));
  return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}`;
}

/** 00:00 India time of the day of an instant (today by default). */
export function startOfDayIst(at: Date = new Date()): Date {
  return new Date(Date.parse(`${dayIso(at)}T00:00:00+05:30`));
}

/** An instant (ISO, Date) → the "YYYY-MM-DDTHH:mm" of a date-time field, India time. */
export function toIstInput(value: unknown): string {
  if (value == null || value === '') return '';
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return '';
  const w = wall(d);
  return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}T${pad(w.getUTCHours())}:${pad(w.getUTCMinutes())}`;
}

/** "YYYY-MM-DDTHH:mm" typed in a date-time field (India time) → the instant, ISO; null when empty. */
export function fromIstInput(value: unknown): string | null {
  if (value == null || value === '') return null;
  const s = String(value);
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? `${s}:00+05:30` : s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** format / parse for react-admin DateTimeInput: the field shows and takes India time. */
export const istDateTime = { format: toIstInput, parse: fromIstInput };
