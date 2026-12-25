import { Injectable } from '@nestjs/common';
import { explain, parseStripeKey, STRIPE_API_VERSION, StripeReadError } from './stripe-reader';

/** Everything Tedix can create in Stripe. `prices`: only a new one, never a change of an existing one. Products, refunds and webhooks are not in it; a subscription has its own three methods below. */
const WRITABLE = /^(customers|prices|checkout\/sessions|checkout\/sessions\/cs_[A-Za-z0-9_]{1,250}\/expire)$/;
const SUBSCRIPTION = /^sub_[A-Za-z0-9_]{1,250}$/;
const TIMEOUT_MS = 20_000;
const ATTEMPTS = 3;

/** Nested parameters the way Stripe reads forms: a[b]=c, a[0][b]=c. */
export function encodeForm(params: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(params).flatMap(([key, value]) => {
    if (value === undefined || value === null) return [];
    const name = prefix ? `${prefix}[${key}]` : key;
    return typeof value === 'object' ? encodeForm(value as Record<string, unknown>, name) : [`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`];
  });
}

/**
 * The few writes of a purchase and of a subscription. Each has an idempotency key: when the answer is lost, the same request is sent again and Stripe does it
 * once (docs.stripe.com/api/idempotent_requests).
 */
@Injectable()
export class StripeWriter {
  retryDelayMs = 500;

  async post<T>(path: string, params: Record<string, unknown>, idempotencyKey: string): Promise<T> {
    if (!WRITABLE.test(path)) throw new Error(`Not a writable Stripe resource: ${path}`);
    return this.send<T>('POST', path, params, idempotencyKey);
  }

  /**
   * Whether a subscription renews, and its card. Never its amount, period or discount; its price only with setPrice.
   * A new key for every press of the button: with the old one Stripe would answer what it answered before and change nothing.
   */
  async updateSubscription(id: string, change: { cancel_at_period_end: boolean } | { default_payment_method: string }, idempotencyKey: string): Promise<void> {
    const keys = Object.keys(change);
    if (!SUBSCRIPTION.test(id) || keys.length !== 1 || !['cancel_at_period_end', 'default_payment_method'].includes(keys[0])) throw new Error('Not an allowed change of a subscription');
    await this.send('POST', `subscriptions/${id}`, change, idempotencyKey);
  }

  /**
   * Another price from the next renewal on. With the same period and `proration_behavior: none` nothing is charged now and the renewal date
   * stays (docs.stripe.com/api/subscriptions/update, docs.stripe.com/billing/subscriptions/prorations#disable-prorations). `renews`: switches
   * the renewal on in the same request. Only PriceChangeService calls it, after the student's yes was saved, or to take the price back.
   */
  async setPrice(id: string, change: { itemId: string; priceId: string; renews?: true }, idempotencyKey: string): Promise<void> {
    if (!SUBSCRIPTION.test(id) || !/^si_\w{1,250}$/.test(change.itemId) || !/^(price|plan)_\w{1,250}$/.test(change.priceId)) throw new Error('Not an allowed change of a subscription');
    await this.send('POST', `subscriptions/${id}`, { items: [{ id: change.itemId, price: change.priceId, quantity: 1 }], proration_behavior: 'none', ...(change.renews ? { cancel_at_period_end: false } : {}) }, idempotencyKey);
  }

  /** Can a price be used for new purchases. Its subscribers keep it (docs.stripe.com/products-prices/manage-prices#archive-price). Nothing else of a price is ever changed. */
  async setPriceActive(id: string, active: boolean, idempotencyKey: string): Promise<void> {
    if (!/^(price|plan)_\w{1,250}$/.test(id)) throw new Error('Not a price');
    await this.send('POST', `prices/${id}`, { active }, idempotencyKey);
  }

  /** Ends a subscription now: nothing more is charged, and nothing is given back (docs.stripe.com/api/subscriptions/cancel). Already over: done. */
  async cancelSubscription(id: string): Promise<void> {
    if (!SUBSCRIPTION.test(id)) throw new Error('Not a subscription');
    try {
      await this.send('DELETE', `subscriptions/${id}`, {}, null);
    } catch (e) {
      if (!(e instanceof StripeReadError) || e.status !== 404) throw e;
    }
  }

  private async send<T>(method: 'POST' | 'DELETE', path: string, params: Record<string, unknown>, idempotencyKey: string | null): Promise<T> {
    const key = process.env.STRIPE_SECRET_KEY?.trim();
    if (!parseStripeKey(key)) throw new StripeReadError('Stripe is not configured on this server (STRIPE_SECRET_KEY)', 0, 'not_configured');
    for (let attempt = 1; ; attempt++) {
      const answer = await this.request(method, path, encodeForm(params).join('&'), key!, idempotencyKey);
      if (answer.ok) return answer.body as T;
      const again = answer.status === 0 || answer.status === 409 || answer.status === 429 || answer.status >= 500;
      if (!again || attempt >= ATTEMPTS) throw new StripeReadError(answer.message, answer.status, answer.code);
      await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs * 2 ** (attempt - 1)));
    }
  }

  private async request(method: 'POST' | 'DELETE', path: string, body: string, key: string, idempotencyKey: string | null): Promise<{ ok: true; body: unknown } | { ok: false; status: number; message: string; code?: string }> {
    try {
      const res = await fetch(`https://api.stripe.com/v1/${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_API_VERSION, 'Content-Type': 'application/x-www-form-urlencoded', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
        ...(body ? { body } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const answer = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
      if (res.ok && answer) return { ok: true, body: answer };
      return { ok: false, status: res.ok ? 0 : res.status, message: explain(res.status, answer?.error?.message), code: answer?.error?.code };
    } catch {
      return { ok: false, status: 0, message: 'Stripe could not be reached' };
    }
  }
}
