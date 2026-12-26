/**
 * The Stripe catalogue: what a price is, and whether Tedix can sell it. Field meanings from docs.stripe.com/api/prices/object and
 * docs.stripe.com/api/products/object.
 */
export interface StripeProduct {
  id: string;
  object: 'product';
  active: boolean;
  created: number;
  default_price: string | { id: string } | null;
  description: string | null;
  livemode: boolean;
  name: string;
}

export interface StripePrice {
  id: string;
  object: 'price';
  /** Can be used for new purchases. */
  active: boolean;
  billing_scheme: 'per_unit' | 'tiered';
  created: number;
  currency: string;
  /** Asked for with `expand`: every currency of the price, its main one included. */
  currency_options?: Record<string, unknown> | null;
  /** Set: the customer chooses the amount. */
  custom_unit_amount: object | null;
  livemode: boolean;
  lookup_key: string | null;
  nickname: string | null;
  product: string | { id: string };
  recurring: { interval: 'day' | 'week' | 'month' | 'year'; interval_count: number; usage_type: 'licensed' | 'metered'; meter?: string | null; trial_period_days?: number | null } | null;
  tax_behavior: 'inclusive' | 'exclusive' | 'unspecified' | null;
  tiers_mode: 'graduated' | 'volume' | null;
  transform_quantity: object | null;
  type: 'one_time' | 'recurring';
  /** In the smallest unit of the currency; null when it is not a whole number or the price is tiered. */
  unit_amount: number | null;
  unit_amount_decimal: string | null;
}

/**
 * The currencies Tedix can sell in: two decimals, and the smallest charge Stripe accepts, in the smallest unit (docs.stripe.com/currencies).
 * Another currency is never guessed: it is shown, but cannot be published until it is added here.
 */
export const CURRENCIES: Record<string, { decimals: 2; minimum: number }> = {
  eur: { decimals: 2, minimum: 50 }, ron: { decimals: 2, minimum: 200 }, usd: { decimals: 2, minimum: 50 }, gbp: { decimals: 2, minimum: 30 },
  huf: { decimals: 2, minimum: 17_500 }, pln: { decimals: 2, minimum: 200 }, chf: { decimals: 2, minimum: 50 }, czk: { decimals: 2, minimum: 1500 },
};

/** Why Tedix cannot sell a price. A price can have several reasons. */
export const UNSUPPORTED = {
  inline: 'Inline price: made for one purchase, not part of the catalogue in Stripe',
  one_time: 'One-time price: a subscription needs a price that repeats',
  metered: 'Usage-based price: the amount depends on measured usage',
  tiered: 'Tiered price: the amount depends on the quantity',
  customer_chooses: 'The customer chooses the amount',
  transform_quantity: 'The quantity is changed before the amount is calculated',
  no_whole_amount: 'No fixed amount in whole cents',
  several_currencies: 'The price has amounts in several currencies',
  interval: 'Period not used by Tedix (only months and years)',
  currency: 'Currency not set up in Tedix',
  below_minimum: "Below Stripe's smallest charge for this currency",
} as const;
export type Unsupported = keyof typeof UNSUPPORTED;

export interface PriceFacts {
  type: string;
  billingScheme: string;
  currency: string;
  unitAmount: number | null;
  unitAmountDecimal: string | null;
  interval: string | null;
  intervalCount: number | null;
  usageType: string | null;
  tiersMode: string | null;
  customerChooses: boolean;
  transformQuantity: boolean;
  otherCurrencies: string[];
  trialPeriodDays: number | null;
  taxBehavior: string | null;
  nickname: string | null;
  lookupKey: string | null;
  active: boolean;
  created: Date;
}

export const idOf = (v: string | { id: string } | null | undefined): string | null => (typeof v === 'string' ? v : (v?.id ?? null));

export function factsOf(p: StripePrice): PriceFacts {
  return {
    type: p.type,
    billingScheme: p.billing_scheme,
    currency: p.currency.toLowerCase(),
    unitAmount: p.unit_amount ?? null,
    unitAmountDecimal: p.unit_amount_decimal ?? null,
    interval: p.recurring?.interval ?? null,
    intervalCount: p.recurring?.interval_count ?? null,
    usageType: p.recurring?.usage_type ?? null,
    tiersMode: p.tiers_mode ?? null,
    customerChooses: !!p.custom_unit_amount,
    transformQuantity: !!p.transform_quantity,
    otherCurrencies: Object.keys(p.currency_options ?? {}).map((c) => c.toLowerCase()).filter((c) => c !== p.currency.toLowerCase()).sort(),
    trialPeriodDays: p.recurring?.trial_period_days ?? null,
    taxBehavior: p.tax_behavior ?? null,
    nickname: p.nickname ?? null,
    lookupKey: p.lookup_key ?? null,
    active: p.active,
    created: new Date(p.created * 1000),
  };
}

/** Every reason why Tedix cannot sell this price; empty: it can (archived or not is a separate question). */
export function unsupportedReasons(f: PriceFacts, inCatalogue: boolean): Unsupported[] {
  const out: Unsupported[] = [];
  const currency = CURRENCIES[f.currency];
  if (!inCatalogue) out.push('inline');
  if (f.type !== 'recurring') out.push('one_time');
  else if (f.interval !== 'month' && f.interval !== 'year') out.push('interval');
  if (f.type === 'recurring' && f.usageType !== 'licensed') out.push('metered');
  if (f.billingScheme !== 'per_unit') out.push('tiered');
  if (f.customerChooses) out.push('customer_chooses');
  if (f.transformQuantity) out.push('transform_quantity');
  if (f.billingScheme === 'per_unit' && !f.customerChooses && (f.unitAmount === null || f.unitAmount < 0)) out.push('no_whole_amount');
  if (f.otherCurrencies.length) out.push('several_currencies');
  if (!currency) out.push('currency');
  else if (f.unitAmount !== null && f.unitAmount > 0 && f.unitAmount < currency.minimum) out.push('below_minimum');
  return out;
}

/** "19.00"; null when there is no whole amount or the currency's decimals are not known. */
export function amountText(unitAmount: number | null, currency: string): string | null {
  const c = CURRENCIES[currency];
  return unitAmount === null || !c ? null : (unitAmount / 10 ** c.decimals).toFixed(c.decimals);
}

/**
 * The amount an old plan recorded, against Stripe. The old form saved whole euros in a column of cents ("19" shown as 19 €) and sent it to
 * Stripe as cents, so such a plan may really charge 0.19 €.
 */
export function compareWithPlan(recorded: number, unitAmount: number | null): 'same' | 'hundred_times_less' | 'different' {
  if (unitAmount === recorded * 100 || (recorded === 0 && unitAmount === 0)) return 'same';
  return unitAmount === recorded ? 'hundred_times_less' : 'different';
}
