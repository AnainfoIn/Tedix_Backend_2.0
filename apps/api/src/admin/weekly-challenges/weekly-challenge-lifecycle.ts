import { hasDbChange } from '../../common/db-changes';
import { baseError } from '../../common/validation-error';
import { closeChallengeSessions } from '../../app-api/weekly-challenge/weekly-challenge.sessions';
import { CHALLENGE_STATUS, upcomingWeek } from '../../app-api/weekly-challenge/weekly-challenge.rules';
import type { HookContext, ValidateArgs } from '../records/hooks';

/**
 * Weekly challenge rules stricter than the shared competition lifecycle (records/rules/lifecycle.ts):
 * - the week is set by the server, never by the admin: a new challenge gets the upcoming Monday 00:00 to Sunday 23:59:59
 *   (WEEKLY_ADMIN_TIME_ZONE) and keeps it (assignWeek);
 * - one challenge per grade and week, whatever its status: a draft, published or closed one blocks the grade's week, and no
 *   replacement can be made (checkOnePerGradeWeek);
 * - once published it cannot be edited at all (no new name or exercise): it can only be closed; once closed, nothing
 *   changes (no reopening);
 * - closing it ends the students' sessions in progress at once (afterClose), and a published one cannot be deleted.
 */
const time = (v: unknown) => (v instanceof Date ? v : v ? new Date(String(v)) : null);
const same = (a: unknown, b: unknown) => {
  if (a instanceof Date || b instanceof Date) return time(a)?.getTime() === time(b)?.getTime();
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(((a as unknown[]) ?? []).map(String)) === JSON.stringify(((b as unknown[]) ?? []).map(String));
  return String(a ?? '') === String(b ?? '');
};
/** Form-only values that are never saved (see onlyChanged in the admin form). */
const IGNORED = new Set(['status', 'exerciseIds']);

/** A new challenge gets the upcoming week; the dates of a saved one never change. Runs before the other checks. */
export function assignWeek({ data, values, current, input, add }: ValidateArgs, now = new Date()): void {
  for (const f of ['weekStartDate', 'weekEndDate']) {
    if (f in input && (!current || !same(input[f], current[f]))) add(f, 'The week is set automatically: the upcoming Monday to Sunday');
  }
  if (current) return;
  const { start, end } = upcomingWeek(now);
  values.weekStartDate = start;
  values.weekEndDate = end;
  // Rails stores UTC wall-clock times (timestamp without time zone): written as UTC text, whatever the session time zone.
  data.week_start_date = start.toISOString();
  data.week_end_date = end.toISOString();
}

/**
 * One weekly challenge per grade and week: any other challenge of the grade (draft, published or closed) whose window
 * overlaps this one's blocks it. Checked on create and when the grade changes (a draft's exercise from another grade).
 */
export async function checkOnePerGradeWeek({ prisma }: HookContext, { values, current, add }: ValidateArgs): Promise<void> {
  const grade = values.categoryId;
  const start = time(values.weekStartDate);
  const end = time(values.weekEndDate);
  if (!grade || !start || !end) return;
  if (current && same(current.categoryId, grade)) return;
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

export function validateWeeklyLock(_ctx: HookContext, { values, current, input, add }: ValidateArgs): void {
  if (!current) return;
  const was = Number(current.status);
  if (was === CHALLENGE_STATUS.draft) return;
  const status = Number(values.status);
  if (was === CHALLENGE_STATUS.closed) {
    if ('status' in input && status !== was) add('status', 'A closed weekly challenge is final: it cannot be published or edited again');
  } else if ('status' in input && status !== was && status !== CHALLENGE_STATUS.closed) {
    add('status', 'A published weekly challenge can only be closed');
  }
  for (const field of Object.keys(input)) {
    if (IGNORED.has(field) || !(field in current) || same(values[field], current[field])) continue;
    add(field, `Cannot be changed once the weekly challenge is ${was === CHALLENGE_STATUS.closed ? 'closed' : 'published (it can only be closed)'}`);
  }
  if ('exerciseIds' in input && input.exerciseIds !== undefined) {
    add('exerciseIds', `The exercises cannot change once the weekly challenge is ${was === CHALLENGE_STATUS.closed ? 'closed' : 'published'}`);
  }
}

/** Closing a published challenge ends the sessions still in progress at once (challenge_closed), with their answers kept. */
export async function afterWeeklySave({ prisma }: HookContext, id: bigint, data: Record<string, unknown>, before: Record<string, unknown> | null): Promise<void> {
  if (!before || Number(before.status) === CHALLENGE_STATUS.closed || Number(data.status) !== CHALLENGE_STATUS.closed) return;
  if (!(await hasDbChange(prisma, 'weeklyChallengeFlow'))) return;
  await prisma.$transaction((tx) => closeChallengeSessions(tx, id));
}

/** A published challenge is never deleted (students may see it, or have played it): close it instead. */
export function refuseDeletePublished(current: Record<string, unknown>): void {
  if (Number(current.status) === CHALLENGE_STATUS.published) baseError('A published weekly challenge cannot be deleted: close it instead');
}
