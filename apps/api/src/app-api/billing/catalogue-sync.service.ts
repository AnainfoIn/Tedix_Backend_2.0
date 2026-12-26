import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditActor, recordAudit } from '../entitlements/billing-audit';
import { factsOf, idOf, PriceFacts, StripePrice, StripeProduct, unsupportedReasons } from './catalogue.rules';
import { PRICE_COLUMNS } from './price-columns';
import { StripeReader, StripeReadError } from './stripe-reader';

type Tx = Prisma.TransactionClient;

/** One reading or decision at a time, over every server (pg_advisory_xact_lock). */
const LOCK = 7_310_031;
const SYNC_TIMEOUT_MS = 10 * 60_000;
const NIGHTLY_CHECK_MS = 15 * 60_000;
const NIGHTLY_HOURS = 24;
/** After a failed automatic reading, the next try waits this long. */
const RETRY_HOURS = 1;

export type SyncTrigger = { type: 'admin'; adminId: bigint } | { type: 'nightly' | 'webhook' };
export interface SyncStats {
  products: number;
  prices: number;
  inlinePrices: number;
  /** Prices Tedix cannot sell, by reason. */
  unsupported: Record<string, number>;
  added: number;
  changed: number;
  deleted: number;
  takenOffSale: number;
  /** false: the key may not read subscriptions, so the counts are the ones of before and inline prices may be missing. */
  subscriptionsRead: boolean;
  subscriptions: number;
}
export class SyncBusyError extends Error {}

interface Snapshot {
  products: Map<string, StripeProduct>;
  /** Active and inactive, as listed. */
  prices: Map<string, StripePrice>;
  /** Prices found on subscriptions, whether listed or not. */
  onSubscriptions: Map<string, StripePrice>;
  counts: Map<string, Record<string, number>> | null;
  subscriptions: number;
}
interface ProductRow { id: bigint; stripe_id: string; name: string; description: string | null; stripe_active: boolean; default_price_id: string | null; deleted_at: Date | null }
interface PriceRow {
  id: bigint; stripe_id: string; status: string; type: string; billing_scheme: string; currency: string; unit_amount: bigint | null; unit_amount_decimal: string | null;
  recurring_interval: string | null; interval_count: number | null; usage_type: string | null; nickname: string | null; lookup_key: string | null; tax_behavior: string | null;
  stripe_active: boolean; in_catalogue: boolean; deleted_at: Date | null; unsupported: string[]; product_id: bigint;
}
interface Item { quantity?: number; price: StripePrice | null; id: string }
interface Subscription { id: string; status: string; items: { data: Item[]; has_more: boolean } }

/** `expand` for a list and for one price: the amounts in other currencies are left out unless asked for. */
const EXPAND_LIST = { expand: ['data.currency_options'] };
const EXPAND_ONE = { expand: ['currency_options'] };

/**
 * Copies the Stripe catalogue into billing_products and billing_prices (db change 031). It only reads from Stripe.
 *
 * What is read, as the Stripe documentation says:
 * - Prices: the list answers the ACTIVE prices only, so active and inactive are read separately; products the same way, not to depend on it.
 * - Inline prices are in neither list. They are found on the subscriptions, and through the price ids the old plans hold.
 * - An object can move from one list to the other between the two readings and be in neither. Whatever is missing is therefore asked for by
 *   its id; it counts as deleted only when Stripe says that it does not exist.
 *
 * What it may change in Tedix: the copy, and one thing on its own: a price that can no longer be bought goes off sale. It never publishes,
 * and never touches a student, a subscription or Premium.
 */
@Injectable()
export class CatalogueSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('StripeCatalogue');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.nightly().catch((e) => this.logger.warn(`Automatic reading: ${(e as Error).message}`)), NIGHTLY_CHECK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  ready(): Promise<boolean> {
    return hasDbChange(this.prisma, 'stripeCatalogue');
  }

  /** The complete comparison, once a day, for whatever the messages missed. Starts only after an admin read the catalogue once. */
  async nightly(): Promise<boolean> {
    const key = this.stripe.key();
    if (!key || !(await this.ready())) return false;
    const [r] = await this.prisma.$queryRaw<{ due: boolean }[]>`
      SELECT COALESCE(MAX(finished_at) FILTER (WHERE status = 'completed') < now() - make_interval(hours => ${NIGHTLY_HOURS}::int), false)
             AND COALESCE(MAX(started_at) < now() - make_interval(hours => ${RETRY_HOURS}::int), true) AS due
      FROM billing_sync_runs WHERE livemode = ${key.mode === 'live'}`;
    if (!r?.due) return false;
    await this.sync({ type: 'nightly' });
    return true;
  }

  /** Reads the whole catalogue and saves it: all or nothing. A failure keeps the copy as it was and is saved with its reason. */
  async sync(trigger: SyncTrigger): Promise<SyncStats> {
    const key = this.stripe.key();
    if (!key) throw new StripeReadError('Stripe is not configured on this server (STRIPE_SECRET_KEY)', 0, 'not_configured');
    const livemode = key.mode === 'live';
    const adminId = trigger.type === 'admin' ? trigger.adminId : null;
    const actor: AuditActor = trigger.type === 'admin' ? { type: 'admin', id: trigger.adminId } : { type: trigger.type === 'webhook' ? 'stripe' : 'system' };
    let runId: bigint | undefined;
    try {
      return await this.exclusive(async (tx) => {
        // Outside the transaction: the run is visible while it reads, and stays when it fails.
        const [run] = await this.prisma.$queryRaw<{ id: bigint }[]>`
          INSERT INTO billing_sync_runs (livemode, trigger, admin_id) VALUES (${livemode}, ${trigger.type}, ${adminId}) RETURNING id`;
        runId = run.id;
        const stats = await this.apply(tx, livemode, await this.read(livemode), actor);
        await tx.$executeRaw`UPDATE billing_sync_runs SET status = 'completed', finished_at = clock_timestamp(), stats = ${JSON.stringify(stats)}::jsonb WHERE id = ${runId}`;
        return stats;
      });
    } catch (e) {
      if (runId !== undefined) {
        const message = e instanceof StripeReadError ? e.message : 'The catalogue could not be saved';
        if (!(e instanceof StripeReadError)) this.logger.error(`Catalogue: ${(e as Error).message}`);
        await this.prisma.$executeRaw`UPDATE billing_sync_runs SET status = 'failed', finished_at = clock_timestamp(), error = ${message.slice(0, 500)} WHERE id = ${runId}`;
      }
      throw e;
    }
  }

  /** Runs alone, over every server. SyncBusyError when something else holds the catalogue. */
  async exclusive<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        const [{ got }] = await tx.$queryRaw<{ got: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK}::bigint) AS got`;
        if (!got) throw new SyncBusyError('The catalogue is being read right now; try again in a moment');
        return work(tx);
      },
      { timeout: SYNC_TIMEOUT_MS, maxWait: 10_000 },
    );
  }

  // ------------------------------------------------------------------ reading

  private async read(livemode: boolean): Promise<Snapshot> {
    const products = new Map<string, StripeProduct>();
    const prices = new Map<string, StripePrice>();
    for (const active of [true, false]) for (const p of await this.stripe.list<StripeProduct>('products', { active })) products.set(p.id, p);
    for (const active of [true, false]) for (const p of await this.stripe.list<StripePrice>('prices', { active, ...EXPAND_LIST })) prices.set(p.id, p);

    const onSubscriptions = new Map<string, StripePrice>();
    let counts: Snapshot['counts'] = new Map();
    let subscriptions: Subscription[] = [];
    try {
      // Without `status`, Stripe leaves out the cancelled ones.
      subscriptions = await this.stripe.list<Subscription>('subscriptions', { status: 'all' });
      for (const s of subscriptions) {
        const items = s.items.has_more ? await this.stripe.list<Item>('subscription_items', { subscription: s.id }) : s.items.data;
        for (const id of new Set(items.map((i) => i.price?.id).filter((x): x is string => !!x))) {
          const c = counts.get(id) ?? {};
          c[s.status] = (c[s.status] ?? 0) + 1;
          counts.set(id, c);
        }
        for (const i of items) if (i.price) onSubscriptions.set(i.price.id, i.price);
      }
    } catch (e) {
      // A restricted key without this permission: the catalogue is still read.
      if (!(e instanceof StripeReadError && e.status === 403)) throw e;
      counts = null;
      subscriptions = [];
      onSubscriptions.clear();
    }
    for (const o of [...products.values(), ...prices.values(), ...onSubscriptions.values()]) {
      if (o.livemode !== livemode) throw new StripeReadError('Stripe answered with objects of the other mode (Test / Live)', 200, 'wrong_mode');
    }
    return { products, prices, onSubscriptions, counts, subscriptions: subscriptions.length };
  }

  // ------------------------------------------------------------------ saving

  private async apply(tx: Tx, livemode: boolean, s: Snapshot, actor: AuditActor): Promise<SyncStats> {
    const stats: SyncStats = { products: 0, prices: 0, inlinePrices: 0, unsupported: {}, added: 0, changed: 0, deleted: 0, takenOffSale: 0, subscriptionsRead: !!s.counts, subscriptions: s.subscriptions };
    const knownProducts = new Map((await tx.$queryRaw<ProductRow[]>`SELECT * FROM billing_products WHERE livemode = ${livemode} FOR UPDATE`).map((r) => [r.stripe_id, r]));
    const knownPrices = new Map((await tx.$queryRaw<PriceRow[]>`SELECT ${PRICE_COLUMNS} FROM billing_prices WHERE livemode = ${livemode} FOR UPDATE`).map((r) => [r.stripe_id, r]));

    // Prices in no list: the ones known before, the ones of the old plans, the ones on subscriptions. Each asked for by its id.
    const plans = await tx.$queryRaw<{ stripe_price_id: string }[]>`SELECT DISTINCT stripe_price_id FROM bx_block_stripe_integration_plans WHERE stripe_price_id LIKE 'price\\_%'`;
    const unlisted = new Map<string, StripePrice>();
    const gone = new Set<string>();
    const wanted = new Set([...[...knownPrices.values()].filter((r) => !r.deleted_at).map((r) => r.stripe_id), ...plans.map((p) => p.stripe_price_id), ...s.onSubscriptions.keys()]);
    for (const id of wanted) {
      if (s.prices.has(id)) continue;
      const found = await this.stripe.find<StripePrice>('prices', id, EXPAND_ONE);
      if (found && found.livemode !== livemode) throw new StripeReadError('Stripe answered with objects of the other mode (Test / Live)', 200, 'wrong_mode');
      if (found) unlisted.set(id, found);
      else gone.add(id);
    }
    const prices = new Map([...s.prices, ...unlisted]);

    const products = new Map(s.products);
    const goneProducts = new Set<string>();
    const neededProducts = new Set([...[...knownProducts.values()].filter((r) => !r.deleted_at).map((r) => r.stripe_id), ...[...prices.values()].map((p) => idOf(p.product)!)]);
    for (const id of neededProducts) {
      if (products.has(id)) continue;
      const found = await this.stripe.find<StripeProduct>('products', id);
      if (found) products.set(id, found);
      else goneProducts.add(id);
    }

    // The key of another Stripe account has none of what was known: that is a wrong key, not a deleted catalogue.
    const alive = [...knownPrices.values()].filter((r) => !r.deleted_at);
    if (alive.length && alive.every((r) => gone.has(r.stripe_id))) {
      throw new StripeReadError('None of the known prices exists in this Stripe account. Is STRIPE_SECRET_KEY of another account? Nothing was changed.', 200, 'other_account');
    }

    const productIds = new Map<string, bigint>();
    const sellableProduct = new Map<string, boolean>();
    for (const [id, p] of products) {
      const old = knownProducts.get(id);
      productIds.set(id, await this.saveProduct(tx, livemode, p, old, actor, stats));
      sellableProduct.set(id, p.active);
      stats.products++;
    }
    for (const id of goneProducts) {
      const old = knownProducts.get(id);
      productIds.set(id, await this.saveGoneProduct(tx, livemode, id, old, actor, stats));
      sellableProduct.set(id, false);
    }

    for (const [id, p] of prices) {
      const old = knownPrices.get(id);
      // Listed before and in neither list now: it moved while the lists were read. Never listed: an inline price.
      const inCatalogue = s.prices.has(id) || !!old?.in_catalogue;
      const productId = idOf(p.product)!;
      await this.savePrice(tx, livemode, p, inCatalogue, productIds.get(productId)!, sellableProduct.get(productId)!, s.counts ? (s.counts.get(id) ?? {}) : null, old, actor, stats);
    }
    for (const r of knownPrices.values()) if (!r.deleted_at && gone.has(r.stripe_id)) await this.saveGonePrice(tx, r, actor, stats);
    return stats;
  }

  private async saveProduct(tx: Tx, livemode: boolean, p: StripeProduct, old: ProductRow | undefined, actor: AuditActor, stats: SyncStats): Promise<bigint> {
    const now = { name: p.name, description: p.description ?? null, active: p.active, defaultPrice: idOf(p.default_price) };
    const before = old && { name: old.name, description: old.description, active: old.stripe_active, defaultPrice: old.default_price_id };
    const changed = !!before && (JSON.stringify(before) !== JSON.stringify(now) || !!old.deleted_at);
    const attention = !changed ? null : before.active && !now.active ? 'archived' : !before.active && now.active ? 'activated' : 'changed';
    const [row] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO billing_products AS b (livemode, stripe_id, name, description, stripe_active, default_price_id, stripe_created_at, synced_at)
      VALUES (${livemode}, ${p.id}, ${p.name}, ${now.description}, ${p.active}, ${now.defaultPrice}, ${new Date(p.created * 1000)}, now())
      ON CONFLICT (stripe_id, livemode) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, stripe_active = EXCLUDED.stripe_active,
        default_price_id = EXCLUDED.default_price_id, stripe_created_at = EXCLUDED.stripe_created_at, deleted_at = NULL, synced_at = now(),
        attention = COALESCE(${attention}, b.attention), updated_at = CASE WHEN ${changed} THEN now() ELSE b.updated_at END
      RETURNING b.id`;
    if (!old) stats.added++;
    if (changed) stats.changed++;
    if (!old || changed) await recordAudit(tx, { actor, action: old ? 'catalogue.product_changed' : 'catalogue.product_added', target: { type: 'billing_product', id: row.id }, before, after: now });
    return row.id;
  }

  private async saveGoneProduct(tx: Tx, livemode: boolean, stripeId: string, old: ProductRow | undefined, actor: AuditActor, stats: SyncStats): Promise<bigint> {
    const [row] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO billing_products AS b (livemode, stripe_id, name, stripe_active, deleted_at, synced_at)
      VALUES (${livemode}, ${stripeId}, 'Deleted product', false, now(), now())
      ON CONFLICT (stripe_id, livemode) DO UPDATE SET stripe_active = false, deleted_at = COALESCE(b.deleted_at, now()), synced_at = now(),
        attention = CASE WHEN b.deleted_at IS NULL THEN 'deleted' ELSE b.attention END, updated_at = CASE WHEN b.deleted_at IS NULL THEN now() ELSE b.updated_at END
      RETURNING b.id`;
    if (old && !old.deleted_at) {
      stats.deleted++;
      await recordAudit(tx, { actor, action: 'catalogue.product_deleted', target: { type: 'billing_product', id: row.id }, before: { name: old.name } });
    }
    return row.id;
  }

  private async savePrice(
    tx: Tx, livemode: boolean, p: StripePrice, inCatalogue: boolean, productId: bigint, productActive: boolean, counts: Record<string, number> | null, old: PriceRow | undefined, actor: AuditActor, stats: SyncStats,
  ): Promise<void> {
    const f = factsOf(p);
    const reasons = unsupportedReasons(f, inCatalogue);
    const before = old && seenOf(old);
    const now = seenFacts(f, inCatalogue, reasons);
    const changed = !!before && (JSON.stringify(before) !== JSON.stringify(now) || !!old.deleted_at);
    // Stripe never changes the amount of a price. If it differs all the same, nobody buys it before an admin has looked.
    const amountChanged = !!before && (['unitAmount', 'currency', 'interval', 'intervalCount'] as const).some((k) => before[k] !== now[k]);
    const cannotSell = !f.active ? 'archived' : !productActive ? 'product_archived' : reasons.length ? 'unsupported' : amountChanged ? 'amount_changed' : null;
    const offSale = old?.status === 'published' && !!cannotSell;
    const attention = offSale ? cannotSell : changed && before!.active !== now.active ? (now.active ? 'activated' : 'archived') : null;
    const [row] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO billing_prices AS b (product_id, livemode, stripe_id, type, billing_scheme, currency, unit_amount, unit_amount_decimal, recurring_interval, interval_count, usage_type, tiers_mode,
        customer_chooses, transform_quantity, other_currencies, trial_period_days, tax_behavior, nickname, lookup_key, stripe_active, in_catalogue, stripe_created_at, unsupported, subscription_counts, synced_at)
      VALUES (${productId}, ${livemode}, ${p.id}, ${f.type}, ${f.billingScheme}, ${f.currency}, ${f.unitAmount}::bigint, ${f.unitAmountDecimal}, ${f.interval}, ${f.intervalCount}::int, ${f.usageType}, ${f.tiersMode},
        ${f.customerChooses}, ${f.transformQuantity}, ${f.otherCurrencies}::text[], ${f.trialPeriodDays}::int, ${f.taxBehavior}, ${f.nickname}, ${f.lookupKey}, ${f.active}, ${inCatalogue}, ${f.created}, ${reasons}::text[],
        ${counts ? JSON.stringify(counts) : null}::jsonb, now())
      ON CONFLICT (stripe_id, livemode) DO UPDATE SET product_id = EXCLUDED.product_id, type = EXCLUDED.type, billing_scheme = EXCLUDED.billing_scheme, currency = EXCLUDED.currency, unit_amount = EXCLUDED.unit_amount,
        unit_amount_decimal = EXCLUDED.unit_amount_decimal, recurring_interval = EXCLUDED.recurring_interval, interval_count = EXCLUDED.interval_count, usage_type = EXCLUDED.usage_type, tiers_mode = EXCLUDED.tiers_mode,
        customer_chooses = EXCLUDED.customer_chooses, transform_quantity = EXCLUDED.transform_quantity, other_currencies = EXCLUDED.other_currencies, trial_period_days = EXCLUDED.trial_period_days,
        tax_behavior = EXCLUDED.tax_behavior, nickname = EXCLUDED.nickname, lookup_key = EXCLUDED.lookup_key, stripe_active = EXCLUDED.stripe_active, in_catalogue = EXCLUDED.in_catalogue,
        stripe_created_at = EXCLUDED.stripe_created_at, unsupported = EXCLUDED.unsupported, subscription_counts = COALESCE(EXCLUDED.subscription_counts, b.subscription_counts), deleted_at = NULL, synced_at = now(),
        status = CASE WHEN ${offSale} THEN 'off_sale' ELSE b.status END, attention = COALESCE(${attention}, b.attention),
        updated_at = CASE WHEN ${changed || offSale} THEN now() ELSE b.updated_at END
      RETURNING b.id`;
    stats.prices++;
    if (!inCatalogue) stats.inlinePrices++;
    for (const r of reasons) stats.unsupported[r] = (stats.unsupported[r] ?? 0) + 1;
    if (!old) stats.added++;
    if (changed) stats.changed++;
    if (!old || changed) await recordAudit(tx, { actor, action: old ? 'catalogue.price_changed' : 'catalogue.price_added', target: { type: 'billing_price', id: row.id }, before, after: now });
    if (offSale) await this.auditOffSale(tx, row.id, cannotSell!, actor, stats);
  }

  private async saveGonePrice(tx: Tx, r: PriceRow, actor: AuditActor, stats: SyncStats): Promise<void> {
    const offSale = r.status === 'published';
    await tx.$executeRaw`UPDATE billing_prices SET stripe_active = false, deleted_at = now(), attention = 'deleted', synced_at = now(), updated_at = now(),
      status = CASE WHEN status = 'published' THEN 'off_sale' ELSE status END WHERE id = ${r.id}`;
    stats.deleted++;
    await recordAudit(tx, { actor, action: 'catalogue.price_deleted', target: { type: 'billing_price', id: r.id }, before: seenOf(r) });
    if (offSale) await this.auditOffSale(tx, r.id, 'deleted', actor, stats);
  }

  private async auditOffSale(tx: Tx, id: bigint, why: string, actor: AuditActor, stats: SyncStats): Promise<void> {
    stats.takenOffSale++;
    this.logger.warn(`Price ${id} was taken off sale: ${why} in Stripe`);
    await recordAudit(tx, { actor, action: 'price.off_sale', target: { type: 'billing_price', id }, before: { status: 'published' }, after: { status: 'off_sale' }, reason: `Stripe: ${why}` });
  }
}

/** What a change is measured on, and what the audit keeps (same order in both). */
function seenFacts(f: PriceFacts, inCatalogue: boolean, unsupported: string[]) {
  return {
    type: f.type, billingScheme: f.billingScheme, unitAmount: f.unitAmount, unitAmountDecimal: f.unitAmountDecimal, currency: f.currency, interval: f.interval, intervalCount: f.intervalCount, usageType: f.usageType,
    nickname: f.nickname, lookupKey: f.lookupKey, taxBehavior: f.taxBehavior, active: f.active, inCatalogue, unsupported: [...unsupported],
  };
}
function seenOf(r: PriceRow): ReturnType<typeof seenFacts> {
  return {
    type: r.type, billingScheme: r.billing_scheme, unitAmount: r.unit_amount === null ? null : Number(r.unit_amount), unitAmountDecimal: r.unit_amount_decimal, currency: r.currency, interval: r.recurring_interval,
    intervalCount: r.interval_count, usageType: r.usage_type, nickname: r.nickname, lookupKey: r.lookup_key, taxBehavior: r.tax_behavior, active: r.stripe_active, inCatalogue: r.in_catalogue, unsupported: r.unsupported,
  };
}
