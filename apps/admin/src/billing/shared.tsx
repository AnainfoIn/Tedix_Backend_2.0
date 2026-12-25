import { Box, Button, Stack, Typography } from '@mui/material';
import { ReactNode } from 'react';
import { Title } from 'react-admin';
import { State, fmtDate } from '../resources/leadership/shared';

/** What the pages under Subscriptions have in common. */
export type StateKey = 'none' | 'processing' | 'active' | 'renewing' | 'cancelling' | 'payment_problem' | 'checking' | 'ended';
export interface Subscriber {
  id: number; accountId: number; email: string; userName: string | null; stripeId: string; state: StateKey; stripeStatus: string; startedAt: string | null; periodEnd: string | null; cancelAt: string | null; endedAt: string | null; graceUntil: string | null; accountBlocked: boolean; renewalOffPending: boolean; canTurnOff: boolean;
  dispute: { stage: 'question' | 'open' | 'lost' | 'won' | 'prevented'; reason: string | null; amount: string; currency: string; respondBy: string | null } | null;
  review: { code: string; text: string } | null; plan: { name: string; amount: string; currency: string; interval: string | null; intervalCount: number | null } | null; paid: string | null; paidInvoices: number;
}

export const STATES: Record<StateKey, State> = {
  none: { key: 'none', label: 'Not started', tone: 'neutral' },
  processing: { key: 'processing', label: 'Waiting for payment', tone: 'info' },
  active: { key: 'active', label: 'Active', tone: 'success' },
  renewing: { key: 'renewing', label: 'Renewal being charged', tone: 'info' },
  cancelling: { key: 'cancelling', label: 'Ends, no renewal', tone: 'neutral' },
  payment_problem: { key: 'payment_problem', label: 'Payment refused', tone: 'warn' },
  checking: { key: 'checking', label: 'To be checked', tone: 'danger' },
  ended: { key: 'ended', label: 'Ended', tone: 'neutral' },
};
const DISPUTES = {
  question: 'The bank asks about a payment. Answer it in Stripe.',
  open: 'A payment is disputed. Renewal is off. Answer it in Stripe.',
  lost: 'Dispute lost: the bank returned the payment.',
  won: 'Dispute won.',
  prevented: 'A dispute was settled early, usually by a refund. Check it in Stripe.',
};
export const disputeText = (d: NonNullable<Subscriber['dispute']>) => `${DISPUTES[d.stage]} ${d.amount} ${d.currency}${d.reason ? `, reason: ${d.reason.replace(/_/g, ' ')}` : ''}${d.respondBy && (d.stage === 'question' || d.stage === 'open') ? `, answer by ${fmtDate(d.respondBy)}` : ''}`;
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
export const next = (s: Subscriber) => {
  if (s.state === 'ended') return s.endedAt ? `Ended ${fmtDate(s.endedAt)}` : '—';
  if (s.state === 'cancelling') return `Ends ${fmtDate(s.cancelAt ?? s.periodEnd)}`;
  if (s.state === 'payment_problem' && s.graceUntil) return new Date(s.graceUntil) > new Date() ? `Premium until ${fmtDate(s.graceUntil)}` : `Premium ended ${fmtDate(s.graceUntil)}`;
  return s.state === 'active' && s.periodEnd ? `Renews ${fmtDate(s.periodEnd)}` : '—';
};
export const planText = (p: Subscriber['plan']) => (p ? `${p.amount} ${p.currency}${p.interval ? (p.intervalCount === 1 ? ` per ${p.interval}` : ` every ${p.intervalCount} ${p.interval}s`) : ''}` : '');


export function Pager({ page, total, perPage, onPage }: { page: number; total: number; perPage: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (pages < 2) return null;
  return (
    <Stack direction="row" spacing={2} alignItems="center" justifyContent="flex-end" sx={{ mt: 2 }}>
      <Button size="small" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <Typography variant="body2">Page {page} of {pages}</Typography>
      <Button size="small" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
    </Stack>
  );
}

export const BillingPage = ({ title, children }: { title: string; children: ReactNode }) => (
  <Box sx={{ maxWidth: 1100, py: 2 }}>
    <Title title={title} />
    {children}
  </Box>
);

/** The actions of the history, in words. One that is not here is shown as it is stored. */
export const ACTIONS: Record<string, string> = {
  'premium_grant.given': 'Premium given', 'premium_grant.ended': 'Premium ended', 'premium_grant.period_changed': 'Premium period changed', 'premium_grant.legacy_recorded': 'Premium from the old app recorded',
  'subscription.created': 'Subscription started', 'subscription.changed': 'Subscription changed', 'subscription.checked': 'Second subscription checked', 'checkout.opened': 'Payment page opened', 'checkout.completed': 'Payment completed', 'checkout.expired': 'Payment page closed without paying', 'checkout.failed': 'Payment not completed', 'checkout.processing': 'Payment on its way', 'checkout.review': 'Paid, to be checked', 'dispute.changed': 'Bank dispute changed',
  'account_blocked.renewal_off': 'Suspended: renewal off', 'account_blocked.renewal_kept': 'Suspended: renewal kept', 'previous_app.updated': 'Old app subscription updated', 'previous_app.renewal_off': 'Old app subscription: renewal off', 'previous_app.renewal_on': 'Old app subscription: renewal on', 'messages.retried': 'Stripe messages handled again', 'settings.changed': 'Settings changed',
  'price.published': 'Price put on sale', 'price.off_sale': 'Price taken off sale', 'price.created_in_stripe': 'Price created in Stripe', 'price.archived_in_stripe': 'Price archived in Stripe', 'price.activated_in_stripe': 'Price active again in Stripe',
  'price_change.started': 'Price change started', 'price_change.stopped': 'Price change stopped', 'price_change.asked': 'Price question sent', 'price_change.accepted': 'New price accepted', 'price_change.declined': 'New price not accepted', 'price_change.no_answer': 'No answer to the new price', 'price_change.missed': 'Too late to ask about the new price', 'price_change.ended': 'Price question over: subscription ended',
  'test_account.added': 'Test account added', 'test_account.removed': 'Test account removed', 'catalogue.price_added': 'New price in Stripe', 'catalogue.price_changed': 'Price changed in Stripe', 'catalogue.price_deleted': 'Price deleted in Stripe',
  'catalogue.product_added': 'New product in Stripe', 'catalogue.product_changed': 'Product changed in Stripe', 'catalogue.product_deleted': 'Product deleted in Stripe',
};
export interface HistoryItem { id: number; at: string; by: string; action: string; accountId: number | null; email: string | null; target: string; before: unknown; after: unknown; reason: string | null }
const BY: Record<string, string> = { student: 'The student', system: 'Tedix', stripe: 'Stripe' };
export const byText = (by: string) => BY[by] ?? by;
const words = (key: string) => key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
const valueText = (v: unknown): string => (v === null || v === undefined || v === '' ? 'none' : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? fmtDate(v) : typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** What changed, one line per value: "ends at: 1 Jan 2027 → 1 Jan 2028". */
export const changes = (h: Pick<HistoryItem, 'before' | 'after'>): string[] => {
  const [b, a] = [h.before, h.after].map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {}));
  return [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => valueText(b[k]) !== valueText(a[k])).map((k) => (k in b ? `${words(k)}: ${valueText(b[k])} → ${valueText(a[k])}` : `${words(k)}: ${valueText(a[k])}`));
};
/** A gift ends with a day in UTC, the one the admin chose. */
export const grantEnd = (g: { source: string; endsAt: string | null }) => (g.endsAt ? fmtDate(g.source === 'gift' || g.source === 'prize' ? g.endsAt.slice(0, 10) : g.endsAt) : 'No end');
export const SOURCES: Record<string, string> = { subscription: 'Subscription', gift: 'Gift', prize: 'Prize', legacy: 'From the old app' };
