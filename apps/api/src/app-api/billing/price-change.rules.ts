import { amountText } from './catalogue.rules';
import type { StripeSubscription } from './subscription.rules';

/**
 * A higher price for subscribers. Nobody pays it without a yes to exactly that amount, from exactly that renewal. Silence is never a yes, and
 * neither is the possibility to cancel.
 */
export const MIN_NOTICE_DAYS = 30;
export const MAX_NOTICE_DAYS = 90;
/** The notice goes out this many days earlier than promised, so that a server or mail problem does not make it late. */
export const NOTICE_SPARE_DAYS = 7;
/** The time to answer ends this long before the renewal: Stripe must have switched the renewal off before it charges. */
export const ANSWER_ENDS_MS = 24 * 3_600_000;
/** A yes this close to the renewal could meet Stripe charging the old price. */
export const ACCEPT_ENDS_MS = 5 * 60_000;

export type NoAnswer = 'end' | 'keep';
export type AnswerStatus = 'preparing' | 'asked' | 'accepted' | 'declined' | 'no_answer' | 'missed' | 'stopped' | 'ended';
/** price: the new price; and_renew: with the renewal on; back: the old price again; stop: the renewal off. */
export type StripeTodo = 'price' | 'price_and_renew' | 'back' | 'back_and_stop' | 'stop';

export interface AnswerRow {
  id: bigint; change_id: bigint; subscription_id: bigint; account_id: bigint; stripe_id: string; status: AnswerStatus; effective_at: Date; answer_by: Date; old_amount: bigint; new_amount: bigint; currency: string;
  notice_text: string; statement: string; stripe_todo: StripeTodo | null; no_answer: NoAnswer; from_price_id: bigint; to_price_id: bigint; from_stripe: string; to_stripe: string;
}

interface PriceFacts { product_id: bigint; livemode: boolean; type: string; currency: string; unit_amount: bigint | null; recurring_interval: string | null; interval_count: number | null; tax_behavior: string | null; status: string; audience: string | null; stripe_active: boolean; deleted_at: Date | null }

/** Why the subscribers of `from` cannot be asked to move to `to`; null: they can. */
export function changeProblem(from: PriceFacts, to: PriceFacts): string | null {
  if (from.product_id !== to.product_id || from.livemode !== to.livemode) return 'Both prices must belong to the same product';
  if (from.currency !== to.currency) return 'A subscription cannot change its currency';
  if (from.recurring_interval !== to.recurring_interval || from.interval_count !== to.interval_count) return 'Both prices must have the same period: with another one Stripe charges at once';
  if (from.tax_behavior !== to.tax_behavior) return 'Both prices must treat tax the same way';
  if (!Number(from.unit_amount)) return 'A free subscription cannot be moved to a paid price: Stripe charges it at once';
  if (Number(to.unit_amount) <= Number(from.unit_amount)) return 'Only a higher price is asked for here';
  if (to.status !== 'published' || to.audience !== 'everyone' || !to.stripe_active || to.deleted_at) return 'Put the new price on sale for every student first';
  return null;
}

/** Days in the shortest such period. */
export const shortestPeriod = (interval: string | null, count: number | null) => (interval === 'year' ? 365 * (count ?? 1) : interval === 'month' ? Math.floor((count ?? 1) / 12) * 365 + ((count ?? 1) % 12) * 28 : 0);

const every = (interval: string | null, count: number | null) => (count === 1 ? `per ${interval}` : `every ${count} ${interval}s`);
export const dayText = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The words of the notice and of the consent. They are saved with every answer: changing them here changes only later notices. */
export function noticeTexts(p: { plan: string; oldAmount: number; newAmount: number; currency: string; interval: string | null; intervalCount: number | null; effectiveAt: Date; answerBy: Date; noAnswer: NoAnswer }) {
  const price = (n: number) => `${amountText(n, p.currency)} ${p.currency.toUpperCase()} ${every(p.interval, p.intervalCount)}`;
  const [from, to, on] = [price(p.oldAmount), price(p.newAmount), dayText(p.effectiveAt)];
  return {
    notice:
      `Today you pay ${from} for ${p.plan}. From ${on} the price is ${to}. You pay it only if you accept it, by ${dayText(p.answerBy)}. ` +
      (p.noAnswer === 'end' ? `Without your answer your ${p.plan} is not renewed and nothing is charged: it stays open until ${on}.` : `Without your answer nothing changes: you go on paying ${from}.`),
    statement: `I agree to pay ${to} for ${p.plan} from ${on}, instead of ${from}.`,
  };
}

/** What the student sees and can do. The server decides again when a button is pressed. */
export function answerView(r: AnswerRow, now = Date.now()) {
  const open = r.effective_at.getTime() > now;
  return {
    id: Number(r.id), state: r.status as 'asked' | 'accepted' | 'declined' | 'no_answer', currentAmount: amountText(Number(r.old_amount), r.currency)!, newAmount: amountText(Number(r.new_amount), r.currency)!, currency: r.currency.toUpperCase(),
    from: r.effective_at.toISOString(), answerBy: r.answer_by.toISOString(), withoutAnswer: r.no_answer === 'end' ? ('renewal_off' as const) : ('price_stays' as const), text: r.notice_text, statement: r.statement, pending: r.stripe_todo !== null,
    actions: { accept: r.effective_at.getTime() - ACCEPT_ENDS_MS > now && r.status !== 'accepted', decline: open && (r.status === 'asked' || r.status === 'accepted') },
  };
}

/** The renewal can only be switched on by accepting: the old price is not offered any more. */
export const needsAnswer = (r: AnswerRow | null, now = Date.now()) => !!r && r.no_answer === 'end' && (r.status === 'declined' || r.status === 'no_answer' || (r.status === 'asked' && r.answer_by.getTime() <= now));

export interface Price { id: bigint; stripeId: string; unitAmount: number; currency: string }
/** `price`: what Stripe may have on the subscription; `paidPrice`: what its current period cost. */
export interface Expected { stripeId: string; unitAmount: number; currency: string; paidAmount: number; paidPriceId: bigint }

/**
 * The price that a subscription may have: the one bought, or one that the student agreed to. Until the renewal it was agreed for, the current
 * period is the one paid at the old price. After a no, Stripe may still have the new price only while the subscription does not renew.
 */
export function expectedPrice(s: Pick<StripeSubscription, 'items' | 'cancel_at' | 'cancel_at_period_end'>, bought: Price, answers: AnswerRow[]): Expected {
  const [item] = s.items.data;
  const renews = !s.cancel_at_period_end && s.cancel_at === null;
  const a = [...answers].sort((x, y) => Number(y.id - x.id)).find((r) => r.to_stripe === item.price.id && (r.status === 'accepted' || ((r.status === 'declined' || r.status === 'no_answer') && !renews)));
  if (!a) return { stripeId: bought.stripeId, unitAmount: bought.unitAmount, currency: bought.currency, paidAmount: bought.unitAmount, paidPriceId: bought.id };
  const started = a.status === 'accepted' && item.current_period_start * 1000 >= a.effective_at.getTime();
  return { stripeId: a.to_stripe, unitAmount: Number(a.new_amount), currency: a.currency, paidAmount: Number(started ? a.new_amount : a.old_amount), paidPriceId: started ? a.to_price_id : a.from_price_id };
}
