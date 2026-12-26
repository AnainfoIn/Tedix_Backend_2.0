import { accessOf, cancelHow, cardOf, checkoutLocale, disputeStage, matchesPrice, nextRenewal, RENEWAL_CHECK_MS, RENEWAL_WAIT_MS, resumable, stateOf, StripeInvoice, StripeSubscription, takesPaymentBack } from './subscription.rules';
import { encodeForm, StripeWriter } from './stripe-writer';
import { PRICE } from './catalogue.rules.fixture';

const END = new Date('2027-12-25T10:00:00Z');
const seconds = (d: Date) => d.getTime() / 1000;

describe('what a Stripe subscription means for Premium', () => {
  const START = new Date('2026-12-25T10:00:00Z');
  const before = START.getTime() + 1000;
  const of = (status: StripeSubscription['status'], invoice: Partial<StripeInvoice> | null, more: Partial<StripeSubscription> = {}, now = before) =>
    accessOf({ status, cancel_at: null, cancel_at_period_end: false, items: { data: [{ current_period_start: seconds(START), current_period_end: seconds(END) }], has_more: false }, ...more } as StripeSubscription, invoice as StripeInvoice | null, now);
  const paid = { status: 'paid', billing_reason: 'subscription_cycle' } as const;
  const renewal = (status: 'draft' | 'open' | 'void' | 'uncollectible', finalized: Date | null = null) => ({ status, billing_reason: 'subscription_cycle', status_transitions: { paid_at: null, finalized_at: finalized && seconds(finalized) } });
  const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);

  it('paid and renewing: the paid period, and one hour to ask Stripe about the renewal. Never 72 hours in advance', () => {
    expect(of('active', paid)).toEqual({ do: 'open', until: plus(END, RENEWAL_CHECK_MS), paidUntil: END });
    expect(RENEWAL_CHECK_MS).toBe(3_600_000);
  });
  it('renewal off: exactly until the period ends, or the earlier date chosen in Stripe', () => {
    expect(of('active', paid, { cancel_at_period_end: true })).toEqual({ do: 'open', until: END, paidUntil: END });
    expect(of('active', paid, { cancel_at_period_end: true }, END.getTime() + 60_000)).toEqual({ do: 'open', until: END, paidUntil: END });
    const earlier = new Date('2027-06-01T00:00:00Z');
    expect(of('active', paid, { cancel_at: seconds(earlier) })).toMatchObject({ do: 'open', until: earlier });
    expect(of('active', paid, { cancel_at: seconds(new Date('2029-01-01')) })).toMatchObject({ until: plus(END, RENEWAL_CHECK_MS) });
  });
  it('waits only while Stripe says that the renewal was not charged yet, 72 hours from its date at most', () => {
    expect(of('active', renewal('draft'))).toEqual({ do: 'wait', until: plus(START, RENEWAL_WAIT_MS) });
    expect(of('active', renewal('open', START))).toEqual({ do: 'wait', until: plus(START, RENEWAL_WAIT_MS) });
    // Asked again days later: still counted from the same date.
    expect(of('active', renewal('draft'), {}, START.getTime() + 5 * 86_400_000)).toEqual({ do: 'wait', until: plus(START, RENEWAL_WAIT_MS) });
    // The period is over and Stripe has not started the next one.
    expect(of('active', paid, {}, END.getTime())).toEqual({ do: 'wait', until: plus(END, RENEWAL_WAIT_MS) });
  });
  it('grace only after Stripe says that the renewal was refused, from the refusal', () => {
    const refused = plus(START, 3_700_000);
    expect(of('past_due', renewal('open', refused))).toEqual({ do: 'grace', since: refused });
    expect(of('past_due', renewal('uncollectible', refused))).toEqual({ do: 'grace', since: refused });
    expect(of('past_due', renewal('open'))).toEqual({ do: 'grace', since: START });
  });
  it('not a renewal, or none of these: nothing is given and nothing is taken', () => {
    const first = { status: 'open', billing_reason: 'subscription_create' } as const;
    for (const [status, invoice] of [['active', first], ['past_due', first], ['incomplete', first], ['active', null], ['past_due', null], ['past_due', paid], ['trialing', paid], ['active', renewal('void')], ['active', { ...renewal('open'), billing_reason: 'manual' }]] as const) expect(of(status, invoice)).toEqual({ do: 'keep' });
  });
  it('ended: paid time stays, unpaid time does not', () => {
    expect(of('canceled', paid)).toEqual({ do: 'open', until: END, paidUntil: END });
    for (const status of ['canceled', 'unpaid', 'paused', 'incomplete_expired'] as const) expect(of(status, renewal('open'))).toEqual({ do: 'end', reason: `Subscription ${status}` });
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
    expect(row('active', { access_phase: 'renewal_check' })).toBe('renewing');
    expect(row('past_due', { access_phase: 'grace' })).toBe('payment_problem');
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

describe('the first renewal', () => {
  it('is the same day, or the last one of a shorter month', () => {
    const of = (from: string, i: string, n = 1) => nextRenewal(new Date(from), i, n).toISOString();
    expect([of('2027-01-31T10:00:00Z', 'month'), of('2028-02-29T10:00:00Z', 'year'), of('2026-12-24T21:06:00Z', 'month'), of('2026-11-30T00:00:00Z', 'month', 3)]).toEqual(['2027-02-28T10:00:00.000Z', '2029-02-28T10:00:00.000Z', '2027-01-24T21:06:00.000Z', '2027-02-28T00:00:00.000Z']);
  });
});

describe('bank disputes', () => {
  it('knows every state of docs.stripe.com/api/disputes/object, and treats a new one as open', () => {
    const stages = { warning_needs_response: 'question', warning_under_review: 'question', warning_closed: 'question', needs_response: 'open', under_review: 'open', appeal_needs_response: 'lost', appeal_under_review: 'lost', lost: 'lost', won: 'won', prevented: 'prevented', something_new: 'open' };
    for (const [status, stage] of Object.entries(stages)) expect([status, disputeStage(status)]).toEqual([status, stage]);
  });
  it('a payment is taken back only when the dispute is lost, and about the whole payment', () => {
    const invoice = { total: 1900, currency: 'eur' };
    const of = (status: string, amount: number, currency = 'eur') => takesPaymentBack({ status, amount, currency }, invoice);
    expect([of('lost', 1900), of('lost', 1710), of('lost', 5700), of('lost', 100, 'usd')]).toEqual([true, true, true, true]);
    expect([of('lost', 1709), of('under_review', 1900), of('won', 1900), of('warning_closed', 1900), of('prevented', 1900)]).toEqual([false, false, false, false, false]);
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

  it('can write nothing but a customer, a payment page and a new price, and never changes an existing price', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_unit';
    let calls = 0;
    global.fetch = (async () => { calls++; throw new Error('no'); }) as never;
    const writer = new StripeWriter();
    for (const path of ['products', 'prices/price_1', 'subscriptions', 'subscriptions/sub_1', 'refunds', 'webhook_endpoints', 'customers/cus_1', 'checkout/sessions/cs_1/expire/x', 'checkout/sessions/../../refunds']) {
      await expect(writer.post(path, {}, 'k')).rejects.toThrow('Not a writable');
    }
    for (const change of [{ items: [] }, { cancel_at_period_end: true, proration_behavior: 'none' }, { cancel_at: 1 }, {}]) await expect(writer.updateSubscription('sub_1', change as never, 'k')).rejects.toThrow('Not an allowed change');
    await expect(writer.updateSubscription('../prices/price_1', { cancel_at_period_end: true }, 'k')).rejects.toThrow('Not an allowed change');
    for (const change of [{ itemId: 'si_1', priceId: 'prod_1' }, { itemId: '', priceId: 'price_1' }, { itemId: 'si_1&x=1', priceId: 'price_1' }]) await expect(writer.setPrice('sub_1', change, 'k')).rejects.toThrow('Not an allowed change');
    await expect(writer.setPriceActive('price_1/x', false, 'k')).rejects.toThrow('Not a price');
    await expect(writer.cancelSubscription('sub_1/x')).rejects.toThrow('Not a subscription');
    expect(calls).toBe(0);
  });

  it('another price: always the item that exists, once, and without charging anything now', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_unit';
    const sent: string[] = [];
    global.fetch = (async (_url: string, init: any) => { sent.push(decodeURIComponent(init.body)); return { ok: true, status: 200, json: async () => ({ id: 'sub_1' }) }; }) as never;
    await new StripeWriter().setPrice('sub_1', { itemId: 'si_1', priceId: 'price_2' }, 'k1');
    await new StripeWriter().setPrice('sub_1', { itemId: 'si_1', priceId: 'price_2', renews: true }, 'k2');
    const base = 'items[0][id]=si_1&items[0][price]=price_2&items[0][quantity]=1&proration_behavior=none';
    expect(sent).toEqual([base, `${base}&cancel_at_period_end=false`]);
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
