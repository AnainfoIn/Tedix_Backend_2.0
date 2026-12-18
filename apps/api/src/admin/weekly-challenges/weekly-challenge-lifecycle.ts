import { hasDbChange } from '../../common/db-changes';
import { baseError } from '../../common/validation-error';
import { closeChallengeSessions } from '../../app-api/weekly-challenge/weekly-challenge.sessions';
import { CHALLENGE_STATUS, upcomingWeek, weekOf } from '../../app-api/weekly-challenge/weekly-challenge.rules';
import type { HookContext, ValidateArgs } from '../records/hooks';

/**
 * Weekly challenge lifecycle, as campaigns (records/rules/lifecycle.ts with frozenWhenLive), checked with it:
 * - the week is always Monday 00:00 to Sunday 23:59:59, India time (APP_TIME_ZONE): the admin picks a week that has not started
 *   (the upcoming one by default), the server sets both dates (assignWeek);
 * - Draft: never shown. Published: scheduled, it goes live by itself when its week starts and ends by itself when the week
 *   ends (the app shows a published challenge only inside its week). Until it goes live everything can be edited: name,
 *   exercise, week, back to Draft. It cannot be published once its week has started;
 * - live: frozen, it can only be force-closed (status Closed), which ends the sessions in progress at once (afterWeeklySave);
 * - closed: final, nothing changes;
 * - one challenge per grade and week, whatever its status: a draft, scheduled, live or closed one keeps its grade's week
 *   (checkOnePerGradeWeek; db change 020 adds a unique index); a published one is never deleted (close it instead).
 */
const time = (v: unknown) => (v instanceof Date ? v : v ? new Date(String(v)) : null);
const same = (a: unknown, b: unknown) => {
  if (a instanceof Date || b instanceof Date) return time(a)?.getTime() === time(b)?.getTime();
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(((a as unknown[]) ?? []).map(String)) === JSON.stringify(((b as unknown[]) ?? []).map(String));
  return String(a ?? '') === String(b ?? '');
};
/** Form-only values that are never saved (see onlyChanged in the admin form). */
const IGNORED = new Set(['status', 'exerciseIds', 'weekStartDate', 'weekEndDate']);

/** Live (published and its week started) or closed: the week and the exercise are fixed. */
export function isFixed(current: Record<string, unknown>, now = new Date()): boolean {
  const status = Number(current.status);
  const start = time(current.weekStartDate);
  return status === CHALLENGE_STATUS.closed || (status === CHALLENGE_STATUS.published && !!start && start <= now);
}

/**
 * The week: the one of the date sent (weekStartDate: any day or time of it), else the upcoming week for a new challenge.
 * Both dates are set from it, Monday to Sunday; the end cannot be sent. Only a week that has not started yet, and only while
 * the challenge is not live or closed. Runs before the other checks.
 */
export function assignWeek({ data, values, current, input, add }: ValidateArgs, now = new Date()): void {
  if ('weekEndDate' in input && (!current || !same(input.weekEndDate, current.weekEndDate))) {
    add('weekEndDate', 'The end is set from the week: Sunday 23:59:59');
  }
  const raw = input.weekStartDate;
  const sent = raw !== undefined && raw !== null && raw !== '';
  let week: { start: Date; end: Date };
  if (sent) {
    const at = time(raw);
    if (!at || Number.isNaN(at.getTime())) return add('weekStartDate', 'Choose a week');
    week = weekOf(at);
    if (current && same(week.start, current.weekStartDate)) return;
  } else if (!current) {
    week = upcomingWeek(now);
  } else return;
  if (current && isFixed(current, now)) return add('weekStartDate', 'The week cannot be changed once the weekly challenge is live or closed');
  if (week.start <= now) return add('weekStartDate', 'Choose a week that has not started yet: the upcoming week or a later one');
  values.weekStartDate = week.start;
  values.weekEndDate = week.end;
  // Rails stores UTC wall-clock times (timestamp without time zone): written as UTC text, whatever the session time zone.
  data.week_start_date = week.start.toISOString();
  data.week_end_date = week.end.toISOString();
}

/**
 * One weekly challenge per grade and week: any other challenge of the grade (draft, published or closed) whose window
 * overlaps this one's blocks it. Checked on create and when the grade (another exercise) or the week changes.
 */
export async function checkOnePerGradeWeek({ prisma }: HookContext, { values, current, add }: ValidateArgs): Promise<void> {
  const grade = values.categoryId;
  const start = time(values.weekStartDate);
  const end = time(values.weekEndDate);
  if (!grade || !start || !end) return;
  if (current && same(current.categoryId, grade) && same(current.weekStartDate, start)) return;
  const rows = await prisma.$queryRawUnsafe<Array<{ title: string; status: number }>>(
    `SELECT title, status FROM weekly_challenges
      WHERE category_id = $1 AND week_start_date < $3::timestamp AND week_end_date > $2::timestamp AND ($4::bigint IS NULL OR id <> $4::bigint)
      ORDER BY id LIMIT 1`,
    BigInt(grade as number), start.toISOString(), end.toISOString(), current ? BigInt(current.id as number) : null,
  );
  if (!rows.length) return;
  const state = ['a draft', 'published', 'closed'][Number(rows[0].status)] ?? 'saved';
  add('exerciseIds', `This grade already has a weekly challenge for this week (“${rows[0].title}”, ${state}). Only one weekly challenge per grade and week is allowed`);
}

/**
 * On top of the shared lifecycle: a challenge is published only for a week that has not started (it then goes live by
 * itself), and a closed one is final. Live ones are frozen by the shared lifecycle (frozenWhenLive): close only.
 */
export function validateWeeklyLock(_ctx: HookContext, { values, current, input, add }: ValidateArgs, now = new Date()): void {
  const status = Number(values.status);
  const start = time(values.weekStartDate);
  const publishing = status === CHALLENGE_STATUS.published && (!current || Number(current.status) !== CHALLENGE_STATUS.published);
  if (publishing && start && start <= now) add('status', 'Its week has already started: choose a later week to publish it');
  if (!current || Number(current.status) !== CHALLENGE_STATUS.closed) return;
  if ('status' in input && status !== CHALLENGE_STATUS.closed) add('status', 'A closed weekly challenge is final: it cannot be published or edited again');
  for (const field of Object.keys(input)) {
    if (IGNORED.has(field) || !(field in current) || same(values[field], current[field])) continue;
    add(field, 'Cannot be changed once the weekly challenge is closed');
  }
}

/** Closing a published challenge ends the sessions still in progress at once (challenge_closed), with their answers kept. */
export async function afterWeeklySave({ prisma }: HookContext, id: bigint, data: Record<string, unknown>, before: Record<string, unknown> | null): Promise<void> {
  if (!before || Number(before.status) === CHALLENGE_STATUS.closed || Number(data.status) !== CHALLENGE_STATUS.closed) return;
  if (!(await hasDbChange(prisma, 'weeklyChallengeFlow'))) return;
  await prisma.$transaction((tx) => closeChallengeSessions(tx, id));
}

/** Only a Draft is deleted: a published (scheduled or live) or closed challenge keeps its grade's week. Close it instead. */
export function refuseDeletePublished(current: Record<string, unknown>): void {
  if (Number(current.status) === CHALLENGE_STATUS.published) baseError('A published weekly challenge cannot be deleted: close it instead');
  if (Number(current.status) === CHALLENGE_STATUS.closed) baseError('A closed weekly challenge cannot be deleted: its grade keeps this week');
}
