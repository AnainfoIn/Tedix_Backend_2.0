/**
 * Pure rules of App Users in the admin panel (no database, no Node APIs: the admin UI imports this file too).
 * Unit tested in app-users.rules.spec.ts.
 */

/** Rails `status` enum of accounts. */
export const ACCOUNT_STATUS = { regular: 0, suspended: 1, deleted: 2 } as const;

/**
 * What the panel shows for an account, in the order the app checks it at sign-in (AccountsRepository.isDisabled):
 * - deleted: anonymised (by the user or an admin); kept for leaderboards and history, can never sign in;
 * - suspended: can't sign in or use the app: suspended indefinitely (status), until a day (suspend_until, that day
 *   included, India time) or blocked by the old admin (is_blacklisted);
 * - unverified: signed up, but the email was never verified (can't sign in yet);
 * - active: everything else.
 */
export type AppUserState = 'active' | 'unverified' | 'suspended' | 'deleted';

export const APP_USER_STATES: Array<{ id: AppUserState; name: string }> = [
  { id: 'active', name: 'Active' },
  { id: 'unverified', name: 'Not verified' },
  { id: 'suspended', name: 'Suspended' },
  { id: 'deleted', name: 'Deleted' },
];

/** The same as `stateOf`, in SQL (`t` = accounts), for the list filter. */
export const APP_USER_STATE_SQL = `CASE
  WHEN t.status = ${ACCOUNT_STATUS.deleted} THEN 'deleted'
  WHEN t.status = ${ACCOUNT_STATUS.suspended} OR t.is_blacklisted IS TRUE OR t.suspend_until >= (now() AT TIME ZONE 'Asia/Kolkata')::date THEN 'suspended'
  WHEN t.activated IS NOT TRUE THEN 'unverified'
  ELSE 'active' END`;

export interface AccountFlags {
  status: number | null;
  activated: boolean | null;
  isBlacklisted: boolean | null;
  /** suspend_until as YYYY-MM-DD, or null. */
  suspendUntil: string | null;
}

/** How the account is suspended, when it is. */
export type Suspension = { kind: 'indefinite' } | { kind: 'until'; until: string } | { kind: 'blocked' };

/** `today`: the India day, YYYY-MM-DD. */
export function stateOf(a: AccountFlags, today: string): { state: AppUserState; suspension: Suspension | null } {
  if (a.status === ACCOUNT_STATUS.deleted) return { state: 'deleted', suspension: null };
  if (a.status === ACCOUNT_STATUS.suspended) return { state: 'suspended', suspension: { kind: 'indefinite' } };
  if (a.isBlacklisted) return { state: 'suspended', suspension: { kind: 'blocked' } };
  if (a.suspendUntil && a.suspendUntil >= today) return { state: 'suspended', suspension: { kind: 'until', until: a.suspendUntil } };
  return { state: a.activated ? 'active' : 'unverified', suspension: null };
}

/** The longest suspension with an end date; longer ones are "until reactivated". */
export const MAX_SUSPENSION_DAYS = 3650;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The body of POST /app_users/:id/suspend: `{ until: 'YYYY-MM-DD' }` (suspended through that day, India time) or
 * `{ until: null }` / `{}` (until an admin reactivates the account). The day can't be in the past.
 */
export function suspensionInput(body: unknown, today: string): { until: string | null; errors: Record<string, string[]> } {
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).until : undefined;
  if (raw === undefined || raw === null || raw === '') return { until: null, errors: {} };
  if (typeof raw !== 'string' || !DAY.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw) {
    return { until: null, errors: { until: ['Enter a valid date'] } };
  }
  if (raw < today) return { until: null, errors: { until: ['Choose today or a later day'] } };
  if (raw > addDays(today, MAX_SUSPENSION_DAYS)) return { until: null, errors: { until: ['Choose a day within 10 years, or suspend until reactivated'] } };
  return { until: raw, errors: {} };
}

/** The fields an admin edits (PUT /app_users/:id). Anything else in the body is ignored (the panel sends whole records). */
export const EDITABLE_TEXT = ['userName', 'firstName', 'lastName', 'phone', 'parentPhone', 'parentEmail', 'teacherEmail'] as const;
export const EDITABLE_PLACE = ['countryId', 'gradeId', 'cityId', 'schoolId'] as const;
export const EDITABLE_ACCOUNT = ['email', 'roleId', 'appLanguageId'] as const;

/** An id from the form: a positive whole number (or its text), null when `nullable`; undefined = not sent. */
export function idInput(value: unknown, nullable: boolean): { value?: number | null; error?: string } {
  if (value === undefined) return {};
  if (value === null || value === '') return nullable ? { value: null } : { error: 'Choose a value' };
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) return { error: 'Choose a valid value' };
  return { value: n };
}

/** A text from the form: undefined = not sent, null = cleared. */
export function textInput(value: unknown): { value?: string | null; error?: string } {
  if (value === undefined) return {};
  if (value === null) return { value: null };
  if (typeof value !== 'string') return { error: 'Must be text' };
  if (value.length > 200) return { error: 'Too long' };
  return { value };
}

/** How the user signs in: a password they set, Google, or both. Rails' `social_auto` is a password nobody knows. */
export function signInMethods(passwordSource: string | null, googleLinked: boolean): string[] {
  const methods: string[] = [];
  if (passwordSource !== 'social_auto') methods.push('password');
  if (googleLinked) methods.push('google');
  return methods;
}
