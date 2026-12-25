import type { StripePrice } from './catalogue.rules';

/** docs.stripe.com/api/subscriptions/object, docs.stripe.com/api/invoices/object, docs.stripe.com/api/checkout/sessions/object */
export type StripeSubscriptionStatus = 'incomplete' | 'incomplete_expired' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'unpaid' | 'paused';
export interface StripeInvoice {
  id: string; object: 'invoice'; status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void' | null; currency: string; subtotal: number; total: number; amount_paid: number; billing_reason: string | null; created: number;
  number: string | null; status_transitions: { paid_at: number | null } | null; parent: { type: string; subscription_details: { subscription: string | { id: string } } | null } | null;
}
export interface StripeSubscription {
  id: string; object: 'subscription'; status: StripeSubscriptionStatus; livemode: boolean; customer: string | { id: string }; metadata: Record<string, string>; currency: string; cancel_at: number | null; cancel_at_period_end: boolean;
  canceled_at: number | null; ended_at: number | null; start_date: number; discounts: unknown[] | null; latest_invoice: string | StripeInvoice | null;
  default_payment_method?: string | StripePaymentMethod | null;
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
 * How long Premium stays after the end of a period that renews. Stripe charges the renewal about an hour after the period has begun, and up
 * to 72 hours later when its messages are not answered (docs.stripe.com/billing/subscriptions/webhooks): a student who pays never has a gap.
 */
export const RENEWAL_MARGIN_MS = 72 * 3_600_000;

/** Why an admin should look at a subscription. The first group gives no Premium by itself. */
export const REVIEW = {
  not_from_tedix: 'Made directly in Stripe, not bought in Tedix',
  account_deleted: 'Paid after the account was deleted',
  price: 'The price is not the one the student chose',
  amount: 'The invoice is not the amount of the price',
  duplicate: 'The student has another open subscription',
} as const;
export type Review = keyof typeof REVIEW;

export type Access = { do: 'open'; until: Date } | { do: 'keep' } | { do: 'end'; reason: string };

const at = (seconds: number) => new Date(seconds * 1000);

/**
 * What a subscription means for Paid Premium:
 * - active and its latest invoice paid: open, until the period ends (with the margin when it renews);
 * - active with an invoice on its way, late (past_due), or the first payment open: as it is. What was paid for stays, nothing more is given;
 * - ended with its last period paid, also when somebody cancelled it at once in Stripe: until that period ends. Paid time is never taken away;
 * - ended without paying, unpaid after every try, paused, or never paid: ends now.
 */
export function accessOf(s: Pick<StripeSubscription, 'status' | 'cancel_at' | 'cancel_at_period_end'>, periodEnd: Date, invoicePaid: boolean): Access {
  if (s.status === 'active' && invoicePaid) {
    const cancelAt = s.cancel_at ? at(s.cancel_at) : null;
    if (s.cancel_at_period_end || (cancelAt && cancelAt <= periodEnd)) return { do: 'open', until: cancelAt && cancelAt < periodEnd ? cancelAt : periodEnd };
    return { do: 'open', until: new Date(periodEnd.getTime() + RENEWAL_MARGIN_MS) };
  }
  if (s.status === 'canceled' && invoicePaid) return { do: 'open', until: periodEnd };
  if (s.status === 'canceled' || s.status === 'unpaid' || s.status === 'paused' || s.status === 'incomplete_expired') return { do: 'end', reason: `Subscription ${s.status}` };
  return { do: 'keep' };
}

/** The bill of exactly this price, once: no discount, no other item, no other amount. */
export function matchesPrice(s: StripeSubscription, invoice: StripeInvoice | null, expected: { stripeId: string; unitAmount: number; currency: string }): Review | null {
  const [item] = s.items.data;
  if (s.items.data.length !== 1 || s.items.has_more || (item.quantity ?? 1) !== 1 || item.price.id !== expected.stripeId) return 'price';
  if (item.price.unit_amount !== expected.unitAmount || s.currency !== expected.currency || s.discounts?.length) return 'amount';
  if (invoice?.status === 'paid' && (invoice.subtotal !== expected.unitAmount || invoice.currency !== expected.currency)) return 'amount';
  return null;
}

/** What the student sees. */
export const SUBSCRIPTION_STATES = ['none', 'processing', 'active', 'cancelling', 'payment_problem', 'checking', 'ended'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];
export function stateOf(r: { status: string; cancel_at: Date | null; review_reason: string | null; activated_at: Date | null }): SubscriptionState {
  if (!isOpen(r.status)) return 'ended';
  if (r.review_reason && r.review_reason !== 'duplicate') return 'checking';
  if (r.status === 'past_due' || r.status === 'unpaid' || r.status === 'paused') return 'payment_problem';
  if (r.status === 'incomplete' || !r.activated_at) return 'processing';
  return r.cancel_at ? 'cancelling' : 'active';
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
