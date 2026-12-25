import { amountText, compareWithPlan, factsOf, StripePrice, unsupportedReasons } from './catalogue.rules';
import { validStripeSignature } from './stripe-signature';
import { createHmac } from 'crypto';

/** The example of docs.stripe.com/api/prices/object, in euro. */
export const PRICE: StripePrice = {
  id: 'price_1', object: 'price', active: true, billing_scheme: 'per_unit', created: 1679431181, currency: 'eur', custom_unit_amount: null, livemode: false, lookup_key: null, nickname: null, product: 'prod_1',
  recurring: { interval: 'year', interval_count: 1, trial_period_days: null, usage_type: 'licensed' }, tax_behavior: 'unspecified', tiers_mode: null, transform_quantity: null, type: 'recurring', unit_amount: 1900, unit_amount_decimal: '1900',
};
const reasons = (p: Partial<StripePrice>, inCatalogue = true) => unsupportedReasons(factsOf({ ...PRICE, ...p }), inCatalogue);

describe('which Stripe prices Tedix can sell', () => {
  it('sells a fixed amount per month or year, free included', () => {
    expect(reasons({})).toEqual([]);
    expect(reasons({ unit_amount: 0, unit_amount_decimal: '0', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } })).toEqual([]);
    expect(reasons({ currency: 'ron', unit_amount: 2500, currency_options: { ron: {} } })).toEqual([]);
  });

  it.each<[string, Partial<StripePrice>, string[]]>([
    ['one-time', { type: 'one_time', recurring: null }, ['one_time']],
    ['usage-based', { recurring: { interval: 'month', interval_count: 1, usage_type: 'metered', meter: 'mtr_1' } }, ['metered']],
    ['tiered', { billing_scheme: 'tiered', tiers_mode: 'volume', unit_amount: null, unit_amount_decimal: null }, ['tiered']],
    ['chosen by the customer', { type: 'one_time', recurring: null, custom_unit_amount: { minimum: 100 }, unit_amount: null, unit_amount_decimal: null }, ['one_time', 'customer_chooses']],
    ['with a changed quantity', { transform_quantity: { divide_by: 10, round: 'up' } }, ['transform_quantity']],
    ['with a part of a cent', { unit_amount: null, unit_amount_decimal: '1900.5' }, ['no_whole_amount']],
    ['in several currencies', { currency_options: { eur: {}, ron: {}, usd: {} } }, ['several_currencies']],
    ['weekly', { recurring: { interval: 'week', interval_count: 1, usage_type: 'licensed' } }, ['interval']],
    ['in a currency that is not set up', { currency: 'jpy', unit_amount: 500 }, ['currency']],
    ['of 19 cents', { unit_amount: 19 }, ['below_minimum']],
  ])('refuses a price %s and says why', (_name, p, expected) => expect(reasons(p)).toEqual(expected));

  it('refuses an inline price, with every other reason too', () => {
    expect(reasons({}, false)).toEqual(['inline']);
    expect(reasons({ type: 'one_time', recurring: null, unit_amount: 10 }, false)).toEqual(['inline', 'one_time', 'below_minimum']);
  });

  it('writes amounts only when the decimals of the currency are known', () => {
    expect([amountText(1900, 'eur'), amountText(19, 'eur'), amountText(0, 'ron'), amountText(500, 'jpy'), amountText(null, 'eur')]).toEqual(['19.00', '0.19', '0.00', null, null]);
  });

  it('finds an old plan that charges a hundred times less than the app shows', () => {
    expect([compareWithPlan(19, 1900), compareWithPlan(19, 19), compareWithPlan(19, 2500), compareWithPlan(0, 0), compareWithPlan(19, null)]).toEqual(['same', 'hundred_times_less', 'different', 'same', 'different']);
  });
});

describe('Stripe-Signature', () => {
  const body = Buffer.from('{"id":"evt_1","text":"ă €"}');
  const at = 1_798_765_432;
  const sign = (secret: string, t: number | string = at, b = body) => createHmac('sha256', secret).update(`${t}.`).update(b).digest('hex');
  const check = (header: string | undefined, b = body, now = at * 1000) => validStripeSignature(b, header, 'whsec_new', now);

  it('accepts a signature, alone, among others and next to debugging entries', () => {
    expect(check(`t=${at},v1=${sign('whsec_new')}`)).toBe(true);
    expect(check(`t=${at},v1=${sign('whsec_old')},v1=${sign('whsec_new')},v0=${'0'.repeat(64)},secret=whsec_***,destination=we_1,payload=a25aefc6`)).toBe(true);
  });

  it('refuses a changed body, another secret, only v0, no time, a changed time and an empty header', () => {
    expect(check(`t=${at},v1=${sign('whsec_new')}`, Buffer.from('{"id":"evt_2"}'))).toBe(false);
    expect(check(`t=${at},v1=${sign('whsec_old')}`)).toBe(false);
    expect(check(`t=${at},v0=${sign('whsec_new')}`)).toBe(false);
    expect(check(`v1=${sign('whsec_new')}`)).toBe(false);
    expect(check(`t=${at + 1},v1=${sign('whsec_new')}`)).toBe(false);
    expect(check(`t=${at},v1=abc`)).toBe(false);
    expect(check('')).toBe(false);
    expect(check(undefined)).toBe(false);
  });

  it('refuses a message older than 5 minutes, or from the future', () => {
    const header = `t=${at},v1=${sign('whsec_new')}`;
    expect(check(header, body, (at + 299) * 1000)).toBe(true);
    expect(check(header, body, (at + 301) * 1000)).toBe(false);
    expect(check(header, body, (at - 301) * 1000)).toBe(false);
  });
});
