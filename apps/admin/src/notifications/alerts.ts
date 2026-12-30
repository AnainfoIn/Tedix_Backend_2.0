import { useEffect, useState } from 'react';
import { apiFetch, getSession } from '../api';

/** The work that waits for this admin (API: /admin/api/alerts). */
export type AlertGroup = 'prizes' | 'competitions' | 'messages' | 'premium' | 'system';
export interface AlertItem {
  id: number; kind: string; group: AlertGroup; title: string; body: string; action: { label: string; to: string };
  read: boolean; at: string; doneAt: string | null; doneBy: string | null; canMarkDone: boolean;
}
export interface AlertPage { ready: boolean; items: AlertItem[]; total: number; unread: number; page: number; perPage: number }
export const GROUPS: Array<{ key: AlertGroup; label: string }> = [
  { key: 'prizes', label: 'Prizes' }, { key: 'competitions', label: 'Competitions' }, { key: 'messages', label: 'Messages and reports' }, { key: 'premium', label: 'Premium' }, { key: 'system', label: 'System' },
];

const ASK_EVERY_MS = 2 * 60_000;
let unread = 0;
/** Changes when something was read or done, so that the bell and the page show the same. */
let version = 0;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

const setUnread = (n: number) => { if (n !== unread) { unread = n; tell(); } };
/** A question that fails keeps the last number. */
const ask = () => {
  if (!getSession()) return;
  apiFetch<{ data: { unread: number } }>('/alerts/unread-count').then((r) => setUnread(r.data.unread)).catch(() => undefined);
};

export async function loadAlerts(q: { page?: number; group?: AlertGroup | ''; view?: 'open' | 'done' } = {}): Promise<AlertPage> {
  const p = new URLSearchParams({ page: String(q.page ?? 1), ...(q.group ? { group: q.group } : {}), ...(q.view ? { view: q.view } : {}) });
  const { data } = await apiFetch<{ data: AlertPage }>(`/alerts?${p}`);
  setUnread(data.unread);
  return data;
}

async function change(path: string) {
  const { data } = await apiFetch<{ data: { unread: number } }>(`/alerts/${path}`, { method: 'POST' });
  unread = data.unread;
  version += 1;
  tell();
}
export const readAlert = (id: number) => change(`${id}/read`);
export const readAllAlerts = () => change('read-all');
export const doneAlert = (id: number) => change(`${id}/done`);

/** The number on the bell and the version of the list. `poll`: asks when it starts, when the admin comes back to the tab, and every 2 minutes. */
export function useAlerts(poll = false) {
  const [state, setState] = useState({ unread, version });
  useEffect(() => {
    const update = () => setState({ unread, version });
    listeners.add(update);
    update();
    return () => { listeners.delete(update); };
  }, []);
  useEffect(() => {
    if (!poll) return undefined;
    ask();
    const visible = () => { if (document.visibilityState === 'visible') ask(); };
    const timer = setInterval(visible, ASK_EVERY_MS);
    document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [poll]);
  return state;
}
