import { Prisma } from '@prisma/client';

const COLUMNS =
  'id product_id livemode stripe_id type billing_scheme currency unit_amount unit_amount_decimal recurring_interval interval_count usage_type tiers_mode customer_chooses transform_quantity other_currencies trial_period_days tax_behavior nickname lookup_key stripe_active in_catalogue stripe_created_at deleted_at unsupported subscription_counts status published_at published_by attention synced_at created_at updated_at'.split(' ');

/**
 * The columns of billing_prices, by name. Not `*`: Postgres answers "cached plan must not change result type" on the open connections of a running API
 * when a database change removes a column (036).
 */
export const PRICE_COLUMNS = Prisma.raw(COLUMNS.join(', '));
export const priceColumns = (alias: string) => Prisma.raw(COLUMNS.map((c) => `${alias}.${c}`).join(', '));
