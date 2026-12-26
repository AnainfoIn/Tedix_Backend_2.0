/**
 * A simulated Stripe for the e2e tests: it takes the place of `fetch` and answers as docs.stripe.com/api says. No test ever reaches the real one.
 */
/** What Stripe holds. `inline`: left out of the lists. */
export class FakeStripe {
  products: any[] = [];
  prices: any[] = [];
  subscriptions: any[] = [];
  customers: any[] = [];
  sessions: any[] = [];
  invoices: any[] = [];
  cards: any[] = [];
  disputes: any[] = [];
  /** Every change of a subscription: [id, what was sent]. */
  changes: Array<[string, string]> = [];
  /** Purchases may write (StripeWriter); the catalogue may not. */
  allowWrites = false;
  failWrites = false;
  /** What a payment page costs instead of its price (a wrong setting in the account). */
  sessionAmount: number | null = null;
  private answers = new Map<string, { sent: string; body: any; status: number }>();
  private n = 0;
  livemode = false;
  /** Small pages, so that every list needs several. */
  pageSize = 2;
  requests: string[] = [];
  writes: string[] = [];
  /** Answers with an error instead: [path starts with, status, only after so many requests]. */
  fail: { path: string; status: number; skip?: number } | null = null;
  /** In neither list (moved while they were read), but there when asked for by id. */
  hiddenFromLists = new Set<string>();
  delayMs = 0;

  product(id: string, p: object = {}) {
    const o = { id, object: 'product', active: true, created: 1_780_000_000 + this.products.length, default_price: null, description: null, livemode: this.livemode, name: id, ...p };
    this.products.push(o);
    return o;
  }
  price(id: string, product: string, amount: number | null, p: any = {}) {
    const o = {
      id, object: 'price', active: true, billing_scheme: 'per_unit', created: 1_780_000_000 + this.prices.length, currency: 'eur', custom_unit_amount: null, livemode: this.livemode, lookup_key: null, metadata: {},
      nickname: null, product, recurring: { interval: 'year', interval_count: 1, trial_period_days: null, usage_type: 'licensed' }, tax_behavior: 'unspecified', tiers_mode: null, transform_quantity: null, type: 'recurring',
      unit_amount: amount, unit_amount_decimal: amount === null ? null : String(amount), ...p,
    };
    this.prices.push(o);
    return o;
  }
  subscription(id: string, status: string, priceIds: string[], manyItems = false) {
    const items = priceIds.map((x, i) => ({ id: `si_${id}_${i}`, object: 'subscription_item', price: this.show(this.prices.find((p) => p.id === x)!, []) }));
    this.subscriptions.push({ id, object: 'subscription', status, customer: 'cus_SECRET', livemode: this.livemode, all: items, items: { object: 'list', data: manyItems ? items.slice(0, 1) : items, has_more: manyItems } });
  }
  private show(p: any, expand: string[]) {
    const { inline: _inline, currency_options, ...o } = p;
    return expand.some((e) => e.endsWith('currency_options')) ? { ...o, currency_options: currency_options ?? { [o.currency]: {} } } : o;
  }

  fetch = async (input: string, init: any = {}) => {
    const url = new URL(input);
    const path = url.pathname.replace('/v1/', '');
    if (url.origin !== 'https://api.stripe.com') throw new Error(`Unexpected address ${input}`);
    if ((init.method ?? 'GET') !== 'GET') {
      this.writes.push(`${init.method} ${path}`);
      if (this.failWrites) return this.answer({ error: { message: 'simulated' } }, 500);
      if (this.allowWrites && init.method === 'DELETE') return this.cancel(path);
      if (!this.allowWrites || init.method !== 'POST') return this.answer({ error: { message: 'write' } }, 400);
      return this.write(path, String(init.body ?? ''), init.headers['Idempotency-Key']);
    }
    this.requests.push(path + url.search);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.fail && path.startsWith(this.fail.path) && (this.fail.skip = (this.fail.skip ?? 0) - 1) < 0) return this.answer({ error: { message: 'simulated' } }, this.fail.status);
    const expand = url.searchParams.getAll('expand[]');
    if (path.startsWith('charges/')) return this.answer({ id: path.slice(8), object: 'charge', payment_intent: path.slice(8).replace('ch_', 'pi_') });
    const one = /^(customers|checkout\/sessions|invoices|subscriptions|disputes)\/([^/]+)$/.exec(path);
    if (one) {
      const list = ({ customers: this.customers, 'checkout/sessions': this.sessions, invoices: this.invoices, subscriptions: this.subscriptions, disputes: this.disputes } as Record<string, any[]>)[one[1]];
      const o = list.find((x) => x.id === one[2]);
      if (!o) return this.answer({ error: { code: 'resource_missing', message: `No such ${one[1]}` } }, 404);
      const { all: _all, ...plain } = o;
      if (expand.includes('latest_invoice') && plain.latest_invoice) plain.latest_invoice = this.invoices.find((i) => i.id === plain.latest_invoice);
      const card = (cardId: string | null | undefined) => this.cards.find((c) => c.id === cardId) ?? null;
      if (expand.includes('default_payment_method')) plain.default_payment_method = card(plain.default_payment_method);
      if (expand.includes('invoice_settings.default_payment_method')) plain.invoice_settings = { default_payment_method: card(plain.invoice_settings?.default_payment_method) };
      if (expand.includes('setup_intent.payment_method') && plain.setup_intent) plain.setup_intent = { ...plain.setup_intent, payment_method: card(plain.setup_intent.payment_method) };
      else if (plain.setup_intent) plain.setup_intent = plain.setup_intent.id;
      return this.answer(plain);
    }
    const [resource, id] = path === 'checkout/sessions' ? [path] : path.split('/');
    if (id) {
      const found = (resource === 'products' ? this.products : this.prices).find((o) => o.id === id);
      return found ? this.answer(this.show(found, expand)) : this.answer({ error: { type: 'invalid_request_error', code: 'resource_missing', message: `No such ${resource}: '${id}'` } }, 404);
    }
    const active = url.searchParams.get('active');
    const listed = (o: any) => !o.inline && !this.hiddenFromLists.has(o.id);
    let rows: any[];
    if (resource === 'products') rows = this.products.filter((o) => listed(o) && (active === null || String(o.active) === active));
    else if (resource === 'prices') rows = this.prices.filter((o) => listed(o) && String(o.active) === (active ?? 'true'));
    else if (resource === 'subscriptions') rows = this.subscriptions.filter((s) => (url.searchParams.get('status') === 'all' || s.status !== 'canceled') && (!url.searchParams.get('customer') || s.customer === url.searchParams.get('customer'))).map(({ all: _all, ...s }) => s);
    else if (resource === 'subscription_items') rows = this.subscriptions.find((s) => s.id === url.searchParams.get('subscription')).all;
    else if (resource === 'disputes') rows = this.disputes.filter((d) => d.created >= Number(url.searchParams.get('created[gte]') ?? 0));
    else if (resource === 'invoice_payments') {
      const p = url.searchParams;
      if (p.get('payment[type]') !== 'payment_intent' || p.get('status') !== 'paid') throw new Error('Not the documented question');
      rows = this.invoices.filter((i) => i.status === 'paid' && `pi_${i.id}` === p.get('payment[payment_intent]')).map((i) => ({ id: `inpay_${i.id}`, object: 'invoice_payment', invoice: i.id, status: 'paid' }));
    } else if (resource === 'checkout/sessions') {
      const p = url.searchParams;
      if (!p.get('customer')) throw new Error('Pages of every customer were asked for');
      rows = this.sessions.filter((s) => s.customer === p.get('customer') && (!p.get('status') || s.status === p.get('status')) && s.created >= Number(p.get('created[gte]') ?? 0));
    } else return this.answer({ error: { message: 'unknown' } }, 404);
    rows = [...rows].reverse();
    const after = url.searchParams.get('starting_after');
    const from = after ? rows.findIndex((o) => o.id === after) + 1 : 0;
    const size = Math.min(this.pageSize, Number(url.searchParams.get('limit') ?? 10));
    return this.answer({ object: 'list', url: `/v1/${resource}`, has_more: from + size < rows.length, data: rows.slice(from, from + size).map((o) => (o.object === 'price' ? this.show(o, expand) : o)) });
  };
  // ------------------------------------------------------------------ purchases

  /** The same idempotency key answers what it answered before; with other parameters it is an error (docs.stripe.com/api/idempotent_requests). */
  private write(path: string, sent: string, key: string | undefined) {
    // A profile change or a deleted account (account/stripe-customer.service.ts): sets the same values again, so it needs no key.
    const customer = /^customers\/(cus_\w+)$/.exec(path);
    if (customer) {
      const c = this.customers.find((x) => x.id === customer[1]);
      return c ? this.answer(Object.assign(c, { email: new URLSearchParams(sent).get('email') })) : this.answer({ error: { message: 'No such customer' } }, 404);
    }
    if (!key) throw new Error(`${path} without an idempotency key`);
    const before = this.answers.get(key);
    if (before) return before.sent === path + sent ? this.answer(before.body, before.status) : this.answer({ error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters' } }, 400);
    const { body, status } = this.execute(path, new URLSearchParams(sent));
    this.answers.set(key, { sent: path + sent, body: JSON.parse(JSON.stringify(body)), status });
    return this.answer(body, status);
  }

  private execute(path: string, f: URLSearchParams): { body: any; status: number } {
    const refuse = (message: string) => ({ body: { error: { type: 'invalid_request_error', message } }, status: 400 });
    const metadataOf = (prefix: string) => Object.fromEntries([...f].filter(([k]) => k.startsWith(`${prefix}[`)).map(([k, v]) => [k.slice(prefix.length + 1, -1), v]));
    if (path === 'customers') {
      const c = { id: `cus_${++this.n}`, object: 'customer', email: f.get('email'), livemode: this.livemode, metadata: metadataOf('metadata') };
      this.customers.push(c);
      return { body: c, status: 200 };
    }
    if (path.startsWith('prices/')) {
      const p = this.prices.find((x) => x.id === path.split('/')[1]);
      if (!p || [...f.keys()].join() !== 'active') return refuse('Only active can be changed here');
      if (this.products.some((x) => x.default_price === p.id) && f.get('active') === 'false') return refuse('This price cannot be archived because it is the default price of its product.');
      p.active = f.get('active') === 'true';
      return { body: p, status: 200 };
    }
    if (path === 'prices') {
      const n = Number(f.get('unit_amount'));
      if (!Number.isInteger(n) || n <= 0 || !this.products.some((p) => p.id === f.get('product') && p.active)) return refuse('Invalid price');
      const p = this.price(`price_new${++this.n}`, f.get('product')!, n, { currency: f.get('currency'), tax_behavior: f.get('tax_behavior') ?? 'unspecified', recurring: { interval: f.get('recurring[interval]'), interval_count: Number(f.get('recurring[interval_count]')), trial_period_days: null, usage_type: 'licensed' } });
      return { body: p, status: 200 };
    }
    if (path.endsWith('/expire')) {
      const s = this.sessions.find((x) => x.id === path.split('/')[2]);
      if (s.status !== 'open') return refuse('Only Checkout Sessions with a status in ["open"] can be expired.');
      Object.assign(s, { status: 'expired', url: null });
      return { body: s, status: 200 };
    }
    if (path.startsWith('subscriptions/')) {
      const s = this.subscriptions.find((x) => x.id === path.split('/')[1]);
      if (!s) return refuse('No such subscription');
      if (s.status === 'canceled') return refuse('A canceled subscription can only update its cancellation_details and metadata.');
      const item = s.items.data[0];
      const to = f.has('items[0][price]') ? this.prices.find((p) => p.id === f.get('items[0][price]')) : null;
      if (f.has('items[0][price]')) {
        if (!to?.active) return refuse(`The price specified is inactive. This field only accepts active prices.`);
        // Without the item Stripe adds a second one; without "none" it bills the difference; another period is charged at once.
        if (f.get('items[0][id]') !== item.id || f.get('proration_behavior') !== 'none' || to.recurring.interval !== item.price.recurring.interval) throw new Error(`This would charge the student now: ${f}`);
      }
      this.changes.push([s.id, String(f)]);
      const end = s.items.data[0].current_period_end;
      for (const [k, v] of f) {
        if (k === 'cancel_at_period_end') Object.assign(s, { cancel_at_period_end: v === 'true', cancel_at: v === 'true' ? end : null, canceled_at: v === 'true' ? Math.floor(Date.now() / 1000) : null });
        else if (k === 'default_payment_method' && this.cards.some((c) => c.id === v && c.customer === s.customer)) s.default_payment_method = v;
        else if (k === 'items[0][price]') {
          const { inline: _i, currency_options: _o, ...shown } = to;
          item.price = shown;
        } else if (!['items[0][id]', 'items[0][quantity]', 'proration_behavior'].includes(k)) return refuse(`Not expected: ${k}`);
      }
      return { body: { ...s, all: undefined }, status: 200 };
    }
    const price = this.prices.find((p) => p.id === f.get('line_items[0][price]'));
    const setup = f.get('mode') === 'setup';
    if (setup && (!f.get('currency') || f.get('line_items[0][price]'))) return refuse('Setup mode needs a currency and no items');
    const expires = Number(f.get('expires_at'));
    const left = expires - Date.now() / 1000;
    if (!setup && (!price?.active || price.inline)) return refuse('The price specified is inactive.');
    if (left < 1795 || left > 86_400) return refuse('expires_at must be between 30 minutes and 24 hours');
    if (!this.customers.some((c) => c.id === f.get('customer'))) return refuse('No such customer');
    const id = `cs_test_${++this.n}`;
    const s = {
      id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', mode: f.get('mode'), livemode: this.livemode, url: `https://checkout.stripe.com/c/pay/${id}`, customer: f.get('customer'), client_reference_id: f.get('client_reference_id'),
      subscription: null, amount_total: setup ? null : (this.sessionAmount ?? price.unit_amount), currency: setup ? f.get('currency') : price.currency, created: Math.floor(Date.now() / 1000) + this.sessions.length, setup_intent: null as any, expires_at: expires, metadata: metadataOf('metadata'),
      form: Object.fromEntries(f), price: price?.id, subscriptionMetadata: metadataOf('subscription_data[metadata]'),
    };
    this.sessions.push(s);
    return { body: s, status: 200 };
  }

  /** DELETE: ends now. Automatic collection of its unpaid invoices stops (docs.stripe.com/api/subscriptions/cancel). */
  private cancel(path: string) {
    const s = this.subscriptions.find((x) => path === `subscriptions/${x.id}`);
    if (!s || s.status === 'canceled') return this.answer({ error: { code: 'resource_missing', message: 'No such subscription' } }, 404);
    this.changes.push([s.id, 'DELETE']);
    const now = Math.floor(Date.now() / 1000);
    Object.assign(s, { status: 'canceled', canceled_at: now, ended_at: now });
    for (const i of this.invoices) if (i.parent.subscription_details.subscription === s.id && i.status !== 'paid') i.auto_advance = false;
    return this.answer({ ...s, all: undefined });
  }

  card(customer: string, last4: string, created = Math.floor(Date.now() / 1000) + this.cards.length) {
    const c = { id: `pm_${++this.n}`, object: 'payment_method', type: 'card', created, customer, card: { brand: 'visa', last4, exp_month: 8, exp_year: 2030, fingerprint: 'SECRET' }, billing_details: { name: 'SECRET' } };
    this.cards.push(c);
    return c;
  }

  /** The student enters another card on the page. */
  saveCard(sessionId: string, last4: string, created?: number) {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (s.status !== 'open' || s.mode !== 'setup') throw new Error(`Not an open card page: ${sessionId}`);
    const card = this.card(s.customer, last4, created);
    Object.assign(s, { status: 'complete', payment_status: 'no_payment_required', url: null, setup_intent: { id: `seti_${++this.n}`, status: 'succeeded', payment_method: card.id } });
    return card;
  }

  /** The student pays (or, `paid: false`, confirms and the bank still has to answer). */
  pay(sessionId: string, o: { paid?: boolean; discount?: number } = {}) {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (s.status !== 'open') throw new Error(`The page ${sessionId} is ${s.status}`);
    const sub = this.buy(s.customer, s.price, s.subscriptionMetadata, o);
    Object.assign(s, { status: 'complete', payment_status: o.paid === false ? 'unpaid' : 'paid', subscription: sub.id, url: null });
    return sub;
  }

  /** A subscription and its first invoice; also how one made in the Dashboard looks. */
  buy(customer: string, priceId: string, metadata: object, o: { paid?: boolean; discount?: number } = {}) {
    const price = this.prices.find((p) => p.id === priceId);
    const start = Math.floor(Date.now() / 1000);
    const end = start + (price.recurring.interval === 'year' ? 365 : 30) * 86_400;
    const id = `sub_${++this.n}`;
    const { inline: _inline, currency_options: _c, ...shown } = price;
    const items = [{ id: `si_${id}`, object: 'subscription_item', quantity: 1, current_period_start: start, current_period_end: end, price: shown }];
    const sub: any = {
      id, object: 'subscription', status: o.paid === false ? 'incomplete' : 'active', customer, livemode: this.livemode, metadata, currency: price.currency, cancel_at: null, cancel_at_period_end: false, canceled_at: null, ended_at: null, start_date: start,
      discounts: o.discount ? ['di_1'] : [], latest_invoice: null, all: items, items: { object: 'list', data: items, has_more: false },
    };
    // Checkout keeps the card on the subscription; a free plan has none.
    sub.default_payment_method = price.unit_amount ? this.card(customer, '4242').id : null;
    this.subscriptions.push(sub);
    this.invoice(sub, 'subscription_create', o.paid !== false, price.unit_amount - (o.discount ?? 0));
    return sub;
  }

  invoice(sub: any, reason: string, paid: boolean, amount = sub.items.data[0].price.unit_amount) {
    const now = Math.floor(Date.now() / 1000);
    const i = {
      id: `in_${++this.n}`, object: 'invoice', status: paid ? 'paid' : 'open', currency: sub.currency, subtotal: amount, total: amount, amount_paid: paid ? amount : 0, billing_reason: reason, created: now, number: `T-${this.n}`, customer: sub.customer, customer_email: 'payer@example.com',
      hosted_invoice_url: 'https://invoice.stripe.com/i/SECRET', invoice_pdf: 'https://pay.stripe.com/invoice/SECRET/pdf', auto_advance: !paid, status_transitions: { paid_at: paid ? now : null, finalized_at: now as number | null }, attempted: true, parent: { type: 'subscription_details', subscription_details: { subscription: sub.id } },
    };
    this.invoices.push(i);
    sub.latest_invoice = i.id;
    return i;
  }

  /** The card's owner disputes the payment of an invoice. The invoice stays "paid". `byCharge`: a dispute without a payment_intent. */
  dispute(invoiceId: string, o: { status?: string; amount?: number; byCharge?: boolean; created?: number } = {}) {
    const i = this.invoices.find((x) => x.id === invoiceId);
    const d = {
      id: `du_${++this.n}`, object: 'dispute', livemode: this.livemode, status: o.status ?? 'needs_response', amount: o.amount ?? i.total, currency: i.currency, reason: 'fraudulent', created: o.created ?? Math.floor(Date.now() / 1000), charge: `ch_${invoiceId}`,
      payment_intent: o.byCharge ? null : `pi_${invoiceId}`, evidence_details: { due_by: Math.floor(Date.now() / 1000) + 14 * 86_400 }, evidence: { customer_name: 'SECRET' },
    };
    this.disputes.push(d);
    return d;
  }

  /** The late money arrives. */
  settle(sub: any) {
    const i = this.invoices.find((x) => x.id === sub.latest_invoice);
    Object.assign(i, { status: 'paid', amount_paid: i.total, status_transitions: { ...i.status_transitions, paid_at: Math.floor(Date.now() / 1000) } });
    sub.status = 'active';
    const s = this.sessions.find((x) => x.subscription === sub.id);
    if (s) s.payment_status = 'paid';
  }

  /** The period of a subscription ended `ago` seconds ago. */
  periodEnded(sub: any, ago: number) {
    const item = sub.items.data[0];
    const length = item.current_period_end - item.current_period_start;
    item.current_period_end = Math.floor(Date.now() / 1000) - ago;
    item.current_period_start = item.current_period_end - length;
  }

  /** The next period begins and its invoice waits to be charged (about an hour; up to 72 when invoice.created is not answered). */
  renewalWaits(sub: any) {
    this.renew(sub, false);
    sub.status = 'active';
    const i = this.invoices.find((x) => x.id === sub.latest_invoice);
    Object.assign(i, { status: 'draft', number: null, attempted: false, hosted_invoice_url: null, invoice_pdf: null, status_transitions: { paid_at: null, finalized_at: null } });
    return i;
  }

  /** The bank refuses the waiting invoice, `ago` seconds ago. */
  refuse(sub: any, ago = 0) {
    Object.assign(this.invoices.find((x) => x.id === sub.latest_invoice), { status: 'open', number: `T-${++this.n}`, attempted: true, hosted_invoice_url: 'https://invoice.stripe.com/i/SECRET', status_transitions: { paid_at: null, finalized_at: Math.floor(Date.now() / 1000) - ago } });
    sub.status = 'past_due';
  }

  /** The next period begins; its invoice is paid, or refused by the bank. */
  renew(sub: any, paid: boolean) {
    const item = sub.items.data[0];
    const length = item.current_period_end - item.current_period_start;
    item.current_period_start = item.current_period_end;
    item.current_period_end += length;
    this.invoice(sub, 'subscription_cycle', paid);
    sub.status = paid ? 'active' : 'past_due';
  }

  private answer(body: unknown, status = 200) {
    return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) };
  }
}
