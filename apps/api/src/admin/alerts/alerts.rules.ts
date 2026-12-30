import { dayText } from '../../notifications/notification-types';
import { can } from '../ability/ability';

/**
 * The work that waits for an admin: what each kind says, which page of the panel does it and whose role may do it. Free of the database.
 * Rows with a student's name or words also hold `accountId`: they go when the account is deleted.
 */
export interface AlertData {
  prizes_to_ship: { source: 'campaign' | 'tip' | 'monthly'; id: number | null; month: number | null; year: number | null; name: string; count: number };
  parent_declined: { source: 'campaign' | 'tip' | 'monthly'; id: number | null; month: number | null; year: number | null; name: string; student: string; accountId: number };
  tip_needs_prizes: { id: number; name: string; voting: boolean };
  contact_message: { id: number; student: string; text: string; accountId: number | null };
  new_reports: { exerciseId: number | null; lessonId: number | null; count: number; about: string };
  dispute: { subscriptionId: number; student: string; accountId: number; amount: string; respondBy: string | null };
  subscription_review: { subscriptionId: number; student: string; accountId: number; reason: string };
  monthly_job: { month: string; missing: number; failed: boolean };
  arena_results_late: { id: number; name: string };
  weekly_missing: { count: number; grades: string[]; weekStart: string };
}
export type AlertKind = keyof AlertData;
export type AlertGroup = 'prizes' | 'competitions' | 'messages' | 'premium' | 'system';

export interface AlertText {
  title: string;
  body: string;
  action: { label: string; to: string };
}
interface AlertType<K extends AlertKind> {
  group: AlertGroup;
  /** Only admins who may change this see it: the permission of the page where the work is done (admin/ability). */
  resource: string;
  /** An admin closes it by hand: nothing in the data says that it is done. */
  byHand?: boolean;
  text(d: AlertData[K]): AlertText;
}

const winnersPage = (d: { source: string; id: number | null; month: number | null; year: number | null }) =>
  d.source === 'monthly' ? `/monthly_reward_configs?view=winners&month=${d.month}&year=${d.year}` : `/${d.source === 'tip' ? 'tip_competitions' : 'campaigns'}/${d.id}/show`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const short = (s: string, max = 90) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

export const ALERTS: { [K in AlertKind]: AlertType<K> } = {
  prizes_to_ship: { group: 'prizes', resource: 'campaigns', text: (d) => ({ title: `${plural(d.count, 'prize is', 'prizes are')} ready to ship`, body: `${d.name}. The address is in and the parent agreed.`, action: { label: 'Open prizes', to: winnersPage(d) } }) },
  parent_declined: { group: 'prizes', resource: 'campaigns', byHand: true, text: (d) => ({ title: 'A parent said no to a prize', body: `The prize of ${d.student} can’t be sent. ${d.name}.`, action: { label: 'Open prize', to: winnersPage(d) } }) },
  tip_needs_prizes: { group: 'competitions', resource: 'tip_competitions', text: (d) => ({ title: `${d.voting ? 'Voting has ended' : 'Entries are closed'}: ${d.name}`, body: 'Choose the prizes, then finalize the results.', action: { label: 'Finish competition', to: `/tip_competitions/${d.id}/show` } }) },
  contact_message: { group: 'messages', resource: 'contact_messages', byHand: true, text: (d) => ({ title: `New message from ${d.student}`, body: `“${short(d.text)}”`, action: { label: 'Read message', to: `/contact_messages/${d.id}/show` } }) },
  new_reports: {
    group: 'messages', resource: 'report_problems',
    text: (d) => ({ title: `${plural(d.count, 'new report')} on ${d.about}`, body: 'Set the status of each report when it is handled.', action: { label: 'Open reports', to: `/report_problems?filter=${encodeURIComponent(JSON.stringify({ status: 'new', ...(d.exerciseId ? { exerciseId: d.exerciseId } : d.lessonId ? { lessonId: d.lessonId } : {}) }))}` } }),
  },
  dispute: { group: 'premium', resource: 'billing', text: (d) => ({ title: 'A bank dispute needs an answer', body: `${d.student}, ${d.amount}.${d.respondBy ? ` Answer it in Stripe by ${dayText(d.respondBy)}.` : ' Answer it in Stripe.'}`, action: { label: 'Open subscriber', to: `/billing/subscribers/${d.subscriptionId}` } }) },
  subscription_review: { group: 'premium', resource: 'billing', text: (d) => ({ title: 'A subscription needs attention', body: `${d.student}. ${d.reason}.`, action: { label: 'Open subscriber', to: `/billing/subscribers/${d.subscriptionId}` } }) },
  monthly_job: {
    group: 'system', resource: 'monthly_reward_configs',
    text: (d) => ({
      title: `Monthly titles for ${d.month} can’t be given yet`, body: d.missing ? `The thresholds of ${plural(d.missing, 'title')} are missing.` : 'The job failed several times. Its page shows why, and can start it again.',
      action: { label: d.missing ? 'Set thresholds' : 'Open job', to: '/monthly_reward_configs?view=job' },
    }),
  },
  arena_results_late: { group: 'system', resource: 'campaigns', text: (d) => ({ title: `The results of ${d.name} are late`, body: 'Tedix tries again every minute. If this stays, a developer has to look.', action: { label: 'Open campaign', to: `/campaigns/${d.id}/show` } }) },
  weekly_missing: { group: 'system', resource: 'weekly_challenges', text: (d) => ({ title: 'No Weekly Challenge for next week', body: `Missing for ${short(d.grades.join(', '), 120)}. The week starts on ${dayText(d.weekStart)}.`, action: { label: 'New Weekly Challenge', to: '/weekly_challenges/create' } }) },
};
export const ALERT_KINDS = Object.keys(ALERTS) as AlertKind[];
export const ALERT_GROUPS: readonly AlertGroup[] = ['prizes', 'competitions', 'messages', 'premium', 'system'];

/** The monthly prizes are shipped on another page than the arena's, with its own permission. */
export const resourceOf = (kind: AlertKind, data: unknown): string => {
  const source = (data as { source?: string } | null)?.source;
  if ((kind === 'prizes_to_ship' || kind === 'parent_declined') && source) return { campaign: 'campaigns', tip: 'tip_competitions', monthly: 'monthly_reward_configs' }[source] ?? 'campaigns';
  return ALERTS[kind].resource;
};

/** The permissions an admin of this role has among those of the alerts: only work this role may do is shown. */
export const RESOURCES_OF_ALERTS = ['campaigns', 'tip_competitions', 'monthly_reward_configs', 'contact_messages', 'report_problems', 'billing', 'weekly_challenges'] as const;
export const workOf = (roleName: string | null | undefined): string[] => RESOURCES_OF_ALERTS.filter((r) => can(roleName, 'manage', r));

export const alertText = (kind: string, data: unknown): AlertText | null => (kind in ALERTS ? (ALERTS[kind as AlertKind].text as (d: unknown) => AlertText)(data) : null);
