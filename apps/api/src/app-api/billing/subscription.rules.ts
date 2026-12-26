import type { StripePrice } from './catalogue.rules';

/** docs.stripe.com/api/subscriptions/object, docs.stripe.com/api/invoices/object, docs.stripe.com/api/checkout/sessions/object */
export type StripeSubscriptionStatus = 'incomplete' | 'incomplete_expired' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'unpaid' | 'paused';
export interface StripeInvoice {
  id: string; object: 'invoice'; status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void' | null; currency: string; subtotal: number; total: number; amount_paid: number; billing_reason: string | null; created: number;
  number: string | null; status_transitions: { paid_at: number | null; finalized_at?: number | null } | null; parent: { type: string; subscription_details: { subscription: string | { id: string } } | null } | null;
}
export interface StripeSubscription {
  id: string; object: 'subscription'; status: StripeSubscriptionStatus; livemode: boolean; customer: string | { id: string }; metadata: Record<string, string>; currency: string; cancel_at: number | null; cancel_at_period_end: boolean;
  canceled_at: number | null; ended_at: number | null; start_date: number; discounts: unknown[] | null; latest_invoice: string | StripeInvoice | null;
  default_payment_method?: string | StripePaymentMethod | null; schedule?: string | { id: string } | null;
  items: { data: Array<{ id: string; quantity?: number; current_period_start: number; current_period_end: number; price: StripePrice }>; has_more: boolean };
}
export interface StripeCheckoutSession {
  id: string; object: 'checkout.session'; status: 'open' | 'complete' | 'expired' | null; payment_status: 'paid' | 'unpaid' | 'no_payment_required'; mode: string; livemode: boolean; url: string | null; customer: string | { id: string } | null;
  client_reference_id: string | null; subscription: string | { id: string } | null; amount_total: number | null; currency: string | null; expires_at: number;
}

/** docs.stripe.com/api/payment_methods/object */
export interface StripePaymentMethod {
  id: string; object: 'payment_method'; type: string; created: number; customer: string | { id: string } | null; card?: { brand: string; last4: string; exp_month: number; exp_year: number } | null;
}

/** Can still charge or be paid: a second subscription is refused, and the account cannot be deleted. */
export const OPEN_STATUSES: StripeSubscriptionStatus[] = ['incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused'];
export const isOpen = (status: string) => (OPEN_STATUSES as string[]).includes(status);

/**
 * Three different reasons for Premium around a renewal. Each needs an answer of Stripe about the subscription and its invoice; a message, or
 * a message that did not come, is never one.
 * 1. paid: until the paid period ends. When it renews, plus RENEWAL_CHECK_MS: the time to ask Stripe what happened, not a grace period.
 * 2. renewal_check: Stripe says that the subscription is active and its renewal was not charged yet. Usually about an hour; up to 72 when a
 *    webhook address of the account does not answer invoice.created (docs.stripe.com/billing/subscriptions/webhooks). Never longer.
 * 3. grace: Stripe says that the renewal was refused (past_due). For the days set in Admin, from the first refusal.
 */
export const RENEWAL_CHECK_MS = 3_600_000;
export const RENEWAL_WAIT_MS = 72 * 3_600_000;
export const DEFAULT_GRACE_DAYS = 7;
export const MAX_GRACE_DAYS = 30;
export type AccessPhase = 'paid' | 'renewal_check' | 'grace';

/** docs.stripe.com/api/disputes/object */
export interface StripeDispute {
  id: string; object: 'dispute'; status: string; livemode: boolean; amount: number; currency: string; reason: string | null; created: number; charge: string | { id: string }; payment_intent: string | { id: string } | null;
  evidence_details: { due_by: number | null } | null;
}

/**
 * Where a dispute stands. `question`: the bank asks, no money moved (warning_*). `open`: the money is held back while the bank decides, and for a
 * status not known here. `lost`: it went back to the card's owner, also while an appeal runs. `won`: Tedix keeps it. `prevented`: settled before it
 * became a dispute, mostly by giving the money back: an admin looks at it.
 */
export type DisputeStage = 'question' | 'open' | 'lost' | 'won' | 'prevented';
export function disputeStage(status: string): DisputeStage {
  if (status.startsWith('warning_')) return 'question';
  if (status === 'lost' || status.startsWith('appeal_')) return 'lost';
  return status === 'won' || status === 'prevented' ? status : 'open';
}

/** The payment of this invoice went back to the card's owner. A small difference is the exchange rate; a clearly smaller part is not the whole payment. */
export function takesPaymentBack(d: { status: string; amount: number | bigint; currency: string }, invoice: { total: number | bigint; currency: string }): boolean {
  return disputeStage(d.status) === 'lost' && (d.currency !== invoice.currency || Number(d.amount) * 10 >= Number(invoice.total) * 9);
}

/** Why an admin should look at a subscription. The first group gives no Premium by itself. */
export const REVIEW = {
  not_from_tedix: 'Made directly in Stripe, not bought in Tedix',
  account_deleted: 'Paid after the account was deleted',
  price: 'The price is not the one the student chose',
  amount: 'The invoice is not the amount of the price',
  duplicate: 'The student has another open subscription',
} as const;
export type Review = keyof typeof REVIEW;

export type Access =
  | { do: 'open'; until: Date; paidUntil: Date }
  | { do: 'wait'; until: Date }
  | { do: 'grace'; since: Date }
  | { do: 'keep' }
  | { do: 'end'; reason: string };

const at = (seconds: number) => new Date(seconds * 1000);

/**
 * What a subscription, as Stripe answers now, means for Paid Premium:
 * - `open`: active and its latest invoice paid; also ended with its last period paid (somebody cancelled it at once): paid time is never taken away;
 * - `wait`: active, and the renewal still waits to be charged. The caller gives it only to a subscription that was paid before;
 * - `grace`: the renewal was refused;
 * - `keep`: nothing new is given and nothing is taken (the first payment is open, or a case that is not one of these);
 * - `end`: ended without paying, unpaid after every try, paused, or never paid.
 */
export function accessOf(s: Pick<StripeSubscription, 'status' | 'cancel_at' | 'cancel_at_period_end' | 'items'>, invoice: StripeInvoice | null, now = Date.now()): Access {
  const period = s.items.data[0];
  const periodEnd = at(period.current_period_end);
  const paid = invoice?.status === 'paid';
  if (s.status === 'active' && paid) {
    const cancelAt = s.cancel_at ? at(s.cancel_at) : null;
    if (s.cancel_at_period_end || (cancelAt && cancelAt <= periodEnd)) {
      const until = cancelAt && cancelAt < periodEnd ? cancelAt : periodEnd;
      return { do: 'open', until, paidUntil: until };
    }
    // The paid period is over and Stripe has not started the next one yet.
    if (periodEnd.getTime() <= now) return { do: 'wait', until: new Date(periodEnd.getTime() + RENEWAL_WAIT_MS) };
    return { do: 'open', until: new Date(periodEnd.getTime() + RENEWAL_CHECK_MS), paidUntil: periodEnd };
  }
  if (s.status === 'canceled' && paid) return { do: 'open', until: periodEnd, paidUntil: periodEnd };
  if (s.status === 'canceled' || s.status === 'unpaid' || s.status === 'paused' || s.status === 'incomplete_expired') return { do: 'end', reason: `Subscription ${s.status}` };
  if (invoice?.billing_reason !== 'subscription_cycle' || paid) return { do: 'keep' };
  if (s.status === 'past_due') return { do: 'grace', since: invoice.status_transitions?.finalized_at ? at(invoice.status_transitions.finalized_at) : at(period.current_period_start) };
  if (s.status === 'active' && (invoice.status === 'draft' || invoice.status === 'open')) return { do: 'wait', until: new Date(period.current_period_start * 1000 + RENEWAL_WAIT_MS) };
  return { do: 'keep' };
}

/** The bill of exactly this price, once: no discount, no other item, no other amount. `paidAmount`: what the current period cost, when the price is agreed for the next one. */
export function matchesPrice(s: StripeSubscription, invoice: StripeInvoice | null, expected: { stripeId: string; unitAmount: number; currency: string; paidAmount?: number }): Review | null {
  const [item] = s.items.data;
  if (s.items.data.length !== 1 || s.items.has_more || (item.quantity ?? 1) !== 1 || item.price.id !== expected.stripeId) return 'price';
  if (item.price.unit_amount !== expected.unitAmount || s.currency !== expected.currency || s.discounts?.length) return 'amount';
  if (invoice?.status === 'paid' && (invoice.subtotal !== (expected.paidAmount ?? expected.unitAmount) || invoice.currency !== expected.currency)) return 'amount';
  return null;
}

/** The first renewal of a subscription bought at `from`: the same day, or the last one of a shorter month (docs.stripe.com/billing/subscriptions/billing-cycle). */
export function nextRenewal(from: Date, interval: string, count: number): Date {
  const months = interval === 'year' ? 12 * count : count;
  const first = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, 1, from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds()));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(from.getUTCDate(), last));
  return first;
}

/** What the student sees. */
export const SUBSCRIPTION_STATES = ['none', 'processing', 'active', 'renewing', 'cancelling', 'payment_problem', 'checking', 'ended'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];
export function stateOf(r: { status: string; cancel_at: Date | null; review_reason: string | null; activated_at: Date | null; access_phase?: string | null }): SubscriptionState {
  if (!isOpen(r.status)) return 'ended';
  if (r.review_reason && r.review_reason !== 'duplicate') return 'checking';
  if (r.status === 'past_due' || r.status === 'unpaid' || r.status === 'paused') return 'payment_problem';
  if (r.status === 'incomplete' || !r.activated_at) return 'processing';
  if (r.cancel_at) return 'cancelling';
  return r.access_phase === 'renewal_check' ? 'renewing' : 'active';
}

/**
 * How renewal is switched off. `at_period_end`: the paid period stays. `now`: the current period is not paid (refused, or its invoice still
 * waits to be charged), and switching off only the next renewal would let Stripe charge this one. `already`: nothing to change.
 */
export function cancelHow(s: Pick<StripeSubscription, 'status' | 'cancel_at' | 'cancel_at_period_end' | 'latest_invoice' | 'items'>): 'at_period_end' | 'now' | 'already' {
  if (!isOpen(s.status) || s.status === 'incomplete') return 'already';
  const invoice = s.latest_invoice && typeof s.latest_invoice === 'object' ? s.latest_invoice : null;
  const running = s.status === 'active' || s.status === 'trialing';
  if (!running || invoice?.status === 'draft' || invoice?.status === 'open') return 'now';
  const end = s.items.data[0]?.current_period_end ?? 0;
  return s.cancel_at_period_end || (s.cancel_at !== null && s.cancel_at <= end) ? 'already' : 'at_period_end';
}

/**
 * Can renewal be switched on again? `renews`: it is on. An end on a chosen date (set in Stripe) is not taken back here: that changes the
 * period and can charge a part of it (docs.stripe.com/billing/subscriptions/cancel).
 */
export function resumable(s: Pick<StripeSubscription, 'status' | 'cancel_at' | 'cancel_at_period_end' | 'items'>, now = Date.now()): 'yes' | 'renews' | 'no' {
  if (!isOpen(s.status)) return 'no';
  if (!s.cancel_at_period_end) return s.cancel_at === null ? 'renews' : 'no';
  return s.status === 'active' && (s.items.data[0]?.current_period_end ?? 0) * 1000 > now ? 'yes' : 'no';
}

/** What the student sees of the card. Other ways to pay (Link) have only a type. */
export function cardOf(m: StripePaymentMethod, now = new Date()) {
  const c = m.type === 'card' ? m.card : null;
  if (!c) return { type: m.type, brand: null, last4: null, expiryMonth: null, expiryYear: null, expired: false };
  // Valid to the end of the month printed on it.
  return { type: 'card', brand: c.brand, last4: c.last4, expiryMonth: c.exp_month, expiryYear: c.exp_year, expired: now.getTime() >= Date.UTC(c.exp_year, c.exp_month, 1) };
}

/** Checkout's language, from the app's languages (docs.stripe.com/api/checkout/sessions/create, locale). */
export function checkoutLocale(code: string | null): string {
  const c = (code ?? '').trim().toLowerCase();
  return ({ ro: 'ro', rou: 'ro', en: 'en', gb: 'en', gbr: 'en', de: 'de', deu: 'de', hu: 'hu', hun: 'hu' } as Record<string, string>)[c] ?? 'auto';
}
