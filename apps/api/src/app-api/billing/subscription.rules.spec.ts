import { accessOf, cancelHow, cardOf, checkoutLocale, matchesPrice, RENEWAL_MARGIN_MS, resumable, stateOf, StripeInvoice, StripeSubscription } from './subscription.rules';
import { encodeForm, StripeWriter } from './stripe-writer';
import { PRICE } from './catalogue.rules.fixture';

const END = new Date('2027-12-25T10:00:00Z');
const seconds = (d: Date) => d.getTime() / 1000;

describe('what a Stripe subscription means for Premium', () => {
  const of = (status: StripeSubscription['status'], paid: boolean, more: Partial<StripeSubscription> = {}) => accessOf({ status, cancel_at: null, cancel_at_period_end: false, ...more }, END, paid);

  it('paid and renewing: until the period ends, with room for a late renewal', () => {
    expect(of('active', true)).toEqual({ do: 'open', until: new Date(END.getTime() + RENEWAL_MARGIN_MS) });
  });
  it('renewal off: exactly until the period ends, or the earlier date chosen in Stripe', () => {
    expect(of('active', true, { cancel_at_period_end: true })).toEqual({ do: 'open', until: END });
    expect(of('active', true, { cancel_at: seconds(END) })).toEqual({ do: 'open', until: END });
    const earlier = new Date('2027-06-01T00:00:00Z');
    expect(of('active', true, { cancel_at: seconds(earlier) })).toEqual({ do: 'open', until: earlier });
    // Ends only after a later renewal: it still renews.
    expect(of('active', true, { cancel_at: seconds(new Date('2029-01-01')) })).toEqual({ do: 'open', until: new Date(END.getTime() + RENEWAL_MARGIN_MS) });
  });
  it('not paid yet, or late: nothing is given and nothing is taken', () => {
    for (const [status, paid] of [['active', false], ['past_due', false], ['incomplete', false], ['trialing', true]] as const) expect(of(status, paid)).toEqual({ do: 'keep' });
  });
  it('ended: paid time stays, unpaid time does not', () => {
    expect(of('canceled', true)).toEqual({ do: 'open', until: END });
    for (const status of ['canceled', 'unpaid', 'paused', 'incomplete_expired'] as const) expect(of(status, false)).toEqual({ do: 'end', reason: `Subscription ${status}` });
  });
});

describe('the bill of exactly the chosen price', () => {
  const invoice = { status: 'paid', subtotal: 1900, total: 1900, currency: 'eur' } as StripeInvoice;
  const s = (more: object = {}, item: object = {}) => ({ currency: 'eur', discounts: [], items: { data: [{ id: 'si', quantity: 1, price: PRICE, ...item }], has_more: false }, ...more }) as unknown as StripeSubscription;
  const expected = { stripeId: 'price_1', unitAmount: 1900, currency: 'eur' };

  it('accepts it, also while the invoice is open', () => {
    expect(matchesPrice(s(), invoice, expected)).toBeNull();
    expect(matchesPrice(s(), { ...invoice, status: 'open' }, expected)).toBeNull();
    expect(matchesPrice(s(), null, expected)).toBeNull();
  });
  it('refuses another price, two items, a quantity, a discount, another amount or currency', () => {
    expect(matchesPrice(s({}, { price: { ...PRICE, id: 'price_2' } }), invoice, expected)).toBe('price');
    expect(matchesPrice(s({}, { quantity: 2 }), invoice, expected)).toBe('price');
    expect(matchesPrice(s({ items: { data: [...s().items.data, ...s().items.data], has_more: false } }), invoice, expected)).toBe('price');
    expect(matchesPrice(s({ discounts: ['di_1'] }), invoice, expected)).toBe('amount');
    expect(matchesPrice(s(), { ...invoice, subtotal: 100 }, expected)).toBe('amount');
    expect(matchesPrice(s(), { ...invoice, currency: 'ron' }, expected)).toBe('amount');
  });
});

describe('what the student sees', () => {
  const row = (status: string, more: object = {}) => stateOf({ status, cancel_at: null, review_reason: null, activated_at: new Date(), ...more });
  it('names every state', () => {
    expect(row('active')).toBe('active');
    expect(row('active', { cancel_at: END })).toBe('cancelling');
    expect(row('active', { activated_at: null })).toBe('processing');
    expect(row('incomplete', { activated_at: null })).toBe('processing');
    expect(row('past_due')).toBe('payment_problem');
    expect(row('active', { review_reason: 'amount' })).toBe('checking');
    expect(row('active', { review_reason: 'duplicate' })).toBe('active');
    expect(row('canceled', { review_reason: 'amount' })).toBe('ended');
  });
  it('shows the payment page in the app language', () => {
    expect(['ro', 'ROU', 'GBR', 'de', 'HU', 'xx', null].map(checkoutLocale)).toEqual(['ro', 'ro', 'en', 'de', 'hu', 'auto', 'auto']);
  });
});

describe('renewal off and on', () => {
  const s = (more: object = {}) => ({ status: 'active', cancel_at: null, cancel_at_period_end: false, latest_invoice: { status: 'paid' }, items: { data: [{ current_period_end: seconds(END) }] }, ...more }) as unknown as StripeSubscription;
  it('keeps a paid period, and ends an unpaid one before it can be charged', () => {
    expect(cancelHow(s())).toBe('at_period_end');
    expect(cancelHow(s({ cancel_at: seconds(END) + 86_400 }))).toBe('at_period_end');
    for (const invoice of ['draft', 'open']) expect(cancelHow(s({ latest_invoice: { status: invoice } }))).toBe('now');
    for (const status of ['past_due', 'unpaid', 'paused']) expect(cancelHow(s({ status }))).toBe('now');
    for (const more of [{ cancel_at_period_end: true }, { cancel_at: seconds(END) }, { status: 'canceled' }, { status: 'incomplete' }]) expect(cancelHow(s(more))).toBe('already');
  });
  it('switches on again only what the student switched off, before it ends', () => {
    const off = { cancel_at_period_end: true, cancel_at: seconds(END) };
    expect(resumable(s(off), END.getTime() - 1)).toBe('yes');
    expect(resumable(s(off), END.getTime())).toBe('no');
    expect(resumable(s())).toBe('renews');
    expect(resumable(s({ cancel_at: seconds(END) }))).toBe('no');
    expect(resumable(s({ status: 'canceled' }))).toBe('no');
  });
  it('a card is valid to the end of its month', () => {
    const m = { id: 'pm', object: 'payment_method', type: 'card', created: 1, customer: 'cus', card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2026 } } as const;
    expect(cardOf(m, new Date('2026-12-31T23:59:59Z'))).toMatchObject({ last4: '4242', expired: false });
    expect(cardOf(m, new Date('2027-01-01T00:00:00Z')).expired).toBe(true);
    expect(cardOf({ ...m, type: 'link', card: null })).toMatchObject({ type: 'link', last4: null });
  });
});

describe('StripeWriter', () => {
  const KEY = process.env.STRIPE_SECRET_KEY;
  const real = global.fetch;
  afterEach(() => {
    global.fetch = real;
    if (KEY === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = KEY;
  });

  it('can write nothing but a customer and a payment page', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_unit';
    let calls = 0;
    global.fetch = (async () => { calls++; throw new Error('no'); }) as never;
    const writer = new StripeWriter();
    for (const path of ['products', 'prices', 'prices/price_1', 'subscriptions', 'subscriptions/sub_1', 'refunds', 'webhook_endpoints', 'customers/cus_1', 'checkout/sessions/cs_1/expire/x', 'checkout/sessions/../../refunds']) {
      await expect(writer.post(path, {}, 'k')).rejects.toThrow('Not a writable');
    }
    for (const change of [{ items: [] }, { cancel_at_period_end: true, proration_behavior: 'none' }, { cancel_at: 1 }, {}]) await expect(writer.updateSubscription('sub_1', change as never, 'k')).rejects.toThrow('Not an allowed change');
    await expect(writer.updateSubscription('../prices/price_1', { cancel_at_period_end: true }, 'k')).rejects.toThrow('Not an allowed change');
    await expect(writer.cancelSubscription('sub_1/x')).rejects.toThrow('Not a subscription');
    expect(calls).toBe(0);
  });

  it('sends the same request with the same key again when the answer is lost, and stops after a refusal', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_unit';
    const sent: any[] = [];
    const answers: any[] = ['offline', { status: 500, body: {} }, { status: 200, body: { id: 'cus_1' } }];
    global.fetch = (async (url: string, init: any) => {
      sent.push([url, init.body, init.headers['Idempotency-Key']]);
      const a = answers.shift();
      if (a === 'offline') throw new Error('reset');
      return { ok: a.status < 400, status: a.status, json: async () => a.body };
    }) as never;
    const writer = new StripeWriter();
    writer.retryDelayMs = 0;
    expect(await writer.post('customers', { email: 'a@b.ro' }, 'key-1')).toEqual({ id: 'cus_1' });
    expect(new Set(sent.map(String)).size).toBe(1);
    answers.push({ status: 400, body: { error: { message: 'Bad' } } });
    await expect(writer.post('customers', {}, 'key-2')).rejects.toThrow('Bad');
    expect(sent).toHaveLength(4);
  });

  it('writes nested values the way Stripe reads them', () => {
    expect(encodeForm({ a: 1, b: { c: 'x y', d: null }, e: [{ f: false }] }).map(decodeURIComponent)).toEqual(['a=1', 'b[c]=x y', 'e[0][f]=false']);
  });
});
