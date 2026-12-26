import { Injectable } from '@nestjs/common';

/** The version every request asks for (docs.stripe.com/api/versioning), so a change of the account's default never changes our answers. */
export const STRIPE_API_VERSION = '2026-12-16.endive';
const BASE = 'https://api.stripe.com/v1/';
/** The only things read. The class has no way to write: every request is a GET. */
const READABLE = /^((products|prices|subscriptions|subscription_items|disputes)(\/[A-Za-z0-9_-]{1,255})?|checkout\/sessions|invoice_payments|(customers|invoices|charges|checkout\/sessions)\/[A-Za-z0-9_-]{1,255})$/;
const PAGE = 100;
const MAX_PAGES = 1000;
const TIMEOUT_MS = 20_000;
const ATTEMPTS = 4;

export type StripeMode = 'live' | 'test';

export class StripeReadError extends Error {
  constructor(
    message: string,
    /** HTTP status; 0: no answer. */
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface StripeKey {
  mode: StripeMode;
  /** restricted: a key with chosen permissions (rk_), the recommended kind. */
  kind: 'full' | 'restricted';
}

/** Keys of one account: sk_ or rk_, live or test (docs.stripe.com/keys). Organisation keys (sk_org_) need more headers: not supported. */
export function parseStripeKey(key: string | undefined): StripeKey | null {
  const m = /^(sk|rk)_(live|test)_[A-Za-z0-9]+$/.exec(key?.trim() ?? '');
  return m ? { mode: m[2] as StripeMode, kind: m[1] === 'rk' ? 'restricted' : 'full' } : null;
}

type Params = Record<string, string | number | boolean | string[]>;
interface Page<T> { object: string; data: T[]; has_more: boolean }

/**
 * Reads from Stripe, and only reads: GET requests to a short list of resources. The key stays on the server and never appears in an error.
 * Too many requests and Stripe's own errors are tried again, each time later.
 */
@Injectable()
export class StripeReader {
  /** For the tests: no waiting between tries. */
  retryDelayMs = 500;

  /** null: STRIPE_SECRET_KEY is missing or is not the key of one account. */
  key(): StripeKey | null {
    return parseStripeKey(process.env.STRIPE_SECRET_KEY);
  }

  async get<T>(path: string, params: Params = {}): Promise<T> {
    if (!READABLE.test(path)) throw new Error(`Not a readable Stripe resource: ${path}`);
    if (!this.key()) throw new StripeReadError('Stripe is not configured on this server (STRIPE_SECRET_KEY)', 0, 'not_configured');
    const query = Object.entries(params)
      .flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [`${k}[]`, x]) : [[k, String(v)]]))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    for (let attempt = 1; ; attempt++) {
      const answer = await this.request(`${BASE}${path}${query ? `?${query}` : ''}`);
      if (answer.ok) return answer.body as T;
      const again = answer.status === 0 || answer.status === 429 || answer.status >= 500;
      if (!again || attempt >= ATTEMPTS) throw new StripeReadError(answer.message, answer.status, answer.code);
      await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs * 2 ** (attempt - 1)));
    }
  }

  /** null: Stripe does not have it (404, or answered as deleted). */
  async find<T extends object>(resource: 'products' | 'prices' | 'customers' | 'subscriptions', id: string, params: Params = {}): Promise<T | null> {
    try {
      const found = await this.get<T & { deleted?: boolean }>(`${resource}/${id}`, params);
      return found.deleted ? null : found;
    } catch (e) {
      if (e instanceof StripeReadError && e.status === 404) return null;
      throw e;
    }
  }

  /** Every object of a list: page after page, from the last id of the page before (docs.stripe.com/api/pagination). */
  async list<T extends { id: string }>(resource: string, params: Params = {}): Promise<T[]> {
    const out: T[] = [];
    let after: string | undefined;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = await this.get<Page<T>>(resource, { ...params, limit: PAGE, ...(after ? { starting_after: after } : {}) });
      if (answer?.object !== 'list' || !Array.isArray(answer.data) || typeof answer.has_more !== 'boolean') throw new StripeReadError(`Unexpected answer for ${resource}`, 200, 'unexpected_answer');
      out.push(...answer.data);
      if (!answer.has_more) return out;
      const last = answer.data[answer.data.length - 1]?.id;
      // A page without a new last id would be read for ever, or leave objects out: stop, and say so.
      if (!last || last === after) throw new StripeReadError(`Stripe's list of ${resource} did not move forward`, 200, 'pagination');
      after = last;
    }
    throw new StripeReadError(`Stripe's list of ${resource} is longer than ${MAX_PAGES * PAGE}`, 200, 'too_long');
  }

  private async request(url: string): Promise<{ ok: true; body: unknown } | { ok: false; status: number; message: string; code?: string }> {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY!.trim()}`, 'Stripe-Version': STRIPE_API_VERSION },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
      if (res.ok && body) return { ok: true, body };
      return { ok: false, status: res.ok ? 0 : res.status, message: explain(res.status, body?.error?.message), code: body?.error?.code };
    } catch {
      return { ok: false, status: 0, message: 'Stripe could not be reached' };
    }
  }
}

export function explain(status: number, message?: string): string {
  if (status === 401) return 'Stripe refused the key of this server (STRIPE_SECRET_KEY)';
  if (status === 403) return "The server's Stripe key has no permission to read this";
  if (status === 429) return 'Stripe is receiving too many requests; try again in a minute';
  // Stripe may repeat a part of the key in its message.
  return (message ?? `Stripe answered ${status}`).replace(/\b(sk|rk|pk|whsec)_[A-Za-z0-9_*]+/g, '[key]').slice(0, 300);
}
