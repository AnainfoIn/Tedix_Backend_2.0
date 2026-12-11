import { hasDbChange } from '../../common/db-changes';
import { baseError } from '../../common/validation-error';
import { closeChallengeSessions } from '../../app-api/weekly-challenge/weekly-challenge.sessions';
import { CHALLENGE_STATUS, WEEKLY_MAX_WINDOW_DAYS } from '../../app-api/weekly-challenge/weekly-challenge.rules';
import type { HookContext, ValidateArgs } from '../records/hooks';

/**
 * Weekly challenge rules stricter than the shared competition lifecycle (records/rules/lifecycle.ts), checked after it:
 * - the live window (start to end) is 7 days at most; it can start at any time (not only on a Monday);
 * - once published it cannot be edited at all (no new name, week, lesson or exercises, no extension): it can only be
 *   closed; once closed, nothing changes (no reopening);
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

export function validateWeeklyLock(_ctx: HookContext, { values, current, input, add }: ValidateArgs): void {
  const start = time(values.weekStartDate);
  const end = time(values.weekEndDate);
  const datesChanged = !current || ['weekStartDate', 'weekEndDate'].some((f) => f in input && !same(values[f], current[f]));
  if (start && end && datesChanged && end.getTime() - start.getTime() > WEEKLY_MAX_WINDOW_DAYS * 86_400_000) {
    add('weekEndDate', `A weekly challenge runs ${WEEKLY_MAX_WINDOW_DAYS} days at most: the end must be within ${WEEKLY_MAX_WINDOW_DAYS} days of the start`);
  }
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
