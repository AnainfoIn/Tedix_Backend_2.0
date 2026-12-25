import type { StripePrice } from './catalogue.rules';

/** The example of docs.stripe.com/api/prices/object, in euro. */
export const PRICE: StripePrice = {
  id: 'price_1', object: 'price', active: true, billing_scheme: 'per_unit', created: 1679431181, currency: 'eur', custom_unit_amount: null, livemode: false, lookup_key: null, nickname: null, product: 'prod_1',
  recurring: { interval: 'year', interval_count: 1, trial_period_days: null, usage_type: 'licensed' }, tax_behavior: 'unspecified', tiers_mode: null, transform_quantity: null, type: 'recurring', unit_amount: 1900, unit_amount_decimal: '1900',
};
