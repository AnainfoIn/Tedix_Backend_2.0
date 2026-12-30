import { ApiError, apiFetch, getSession } from '../api';
import { errorText } from '../billing/shared';
import { State } from '../resources/leadership/shared';

/** Announcements (API: /admin/api/notifications). */
export interface Delivery { delivered: number; read: number; emailsSent: number; emailsWaiting: number; emailsFailed: number }
export interface Announcement {
  id: number; type: 'news' | 'service' | null; title: string; text: string; buttonText: string | null; buttonScreen: string | null; email: boolean;
  countries: string[]; cities: string[]; schools: string[]; grades: string[]; premium: string[]; accountIds: number[]; audienceText: string;
  status: 'draft' | 'scheduled' | 'sending' | 'sent' | 'withdrawn'; stopped: boolean; fromOldPage: boolean; scheduledAt: string | null; sentAt: string | null; withdrawnAt: string | null; createdBy: string | null; createdAt: string; updatedAt: string;
  students: number | null; delivery: Delivery | null; failedEmails?: Array<{ id: number; student: string | null; email: string; reason: string | null; tries: number; lastTryAt: string }>;
}
export const TYPES = { news: 'News', service: 'Service message' } as const;
export const SCREENS: Record<string, string> = {
  home: 'Home', competitions: 'Competitions', periodic: 'Periodic Arena', special: 'Special Arena', weekly: 'Weekly Challenge', tip: 'TIP Competitions', titles: 'Monthly titles', shields: 'Shields and Shadows', subscription: 'Premium',
};
export const count = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('en-GB'));
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
export const kindText = (a: Announcement) => (a.type ? `${TYPES[a.type]} · ${a.email ? 'app and email' : 'app'}` : 'From the old page, never sent');
export const canManage = () => { const p = getSession()?.admin.permissions; return !!p && (p.manageAll || p.manage.includes('notifications')); };

export function stateOf(a: Announcement): State {
  const failed = a.delivery?.emailsFailed ?? 0;
  if (a.status === 'withdrawn') return { key: 'withdrawn', label: 'Withdrawn', tone: 'danger', note: 'Taken out of every student’s list.' };
  if (a.status === 'sending') return { key: 'sending', label: 'Sending', tone: 'info' };
  if (a.status === 'scheduled') return { key: 'scheduled', label: 'Scheduled', tone: 'info' };
  if (a.status === 'draft') return { key: 'draft', label: 'Draft', tone: 'draft' };
  if (failed) return { key: 'problems', label: `Sent, ${plural(failed, 'email')} failed`, tone: 'warn' };
  return a.stopped ? { key: 'stopped', label: 'Stopped', tone: 'warn', note: 'An admin stopped it before everybody had it.' } : { key: 'sent', label: 'Sent', tone: 'success' };
}

const call = async <T,>(path: string, method = 'GET', body?: unknown) => (await apiFetch<{ data: T }>(`/notifications${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).data;
export const api = {
  list: (q: { page: number; perPage: number; status?: string; problems?: boolean; q?: string }) =>
    apiFetch<{ data: Announcement[]; total: number }>(`/notifications?${new URLSearchParams({ page: String(q.page), perPage: String(q.perPage), ...(q.status ? { status: q.status } : {}), ...(q.problems ? { problems: 'true' } : {}), ...(q.q ? { q: q.q } : {}) })}`),
  get: (id: string | number) => call<Announcement>(`/${id}`),
  save: (id: number | null, body: unknown) => (id === null ? call<Announcement>('', 'POST', body) : call<Announcement>(`/${id}`, 'PUT', body)),
  audience: (body: unknown) => call<{ students: number }>('/audience', 'POST', body),
  options: (type: string, q: Record<string, string[]>) => {
    const p = new URLSearchParams({ type });
    for (const [k, values] of Object.entries(q)) for (const v of values) p.append(k, v);
    return call<string[]>(`/targeting-options?${p}`);
  },
  send: (id: number, students: number, at: string | null) => call<Announcement>(`/${id}/send`, 'POST', { students, ...(at ? { at } : {}) }),
  step: (id: number, step: 'cancel' | 'stop' | 'withdraw' | 'duplicate' | 'retry-emails') => call<Announcement>(`/${id}/${step}`, 'POST'),
  test: (id: number) => call<{ message: string }>(`/${id}/test`, 'POST'),
  remove: (id: number) => call<Announcement>(`/${id}`, 'DELETE'),
};
export const needsDbChange = (e: unknown) => e instanceof ApiError && (e.body as { code?: string } | null)?.code === 'NEEDS_DB_CHANGE';
export const fieldErrors = (e: unknown): Record<string, string[]> => (e instanceof ApiError && (e.body as { errors?: Record<string, string[]> } | null)?.errors) || {};
/** What went wrong, for a message: the reason itself, not "Validation failed". */
export const reasonOf = (e: unknown) => fieldErrors(e).base?.join(' ') || errorText(e);
