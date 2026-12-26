import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { baseError, throwIfErrors } from '../../common/validation-error';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { amountText, compareWithPlan, CURRENCIES, factsOf, idOf, StripePrice, StripeProduct, Unsupported, UNSUPPORTED, unsupportedReasons } from '../../app-api/billing/catalogue.rules';
import { CatalogueSyncService, SyncBusyError } from '../../app-api/billing/catalogue-sync.service';
import { PRICE_COLUMNS } from '../../app-api/billing/price-columns';
import { webhookSecret } from '../../app-api/billing/stripe-signature';
import { StripeReader, StripeReadError } from '../../app-api/billing/stripe-reader';
import { StripeWriter } from '../../app-api/billing/stripe-writer';
import { recordAudit } from '../../app-api/entitlements/billing-audit';
import { AccountService } from '../account/account.service';

interface ProductRow { id: bigint; stripe_id: string; name: string; description: string | null; stripe_active: boolean; default_price_id: string | null; stripe_created_at: Date | null; deleted_at: Date | null; attention: string | null }
interface PriceRow {
  id: bigint; product_id: bigint; stripe_id: string; type: string; billing_scheme: string; currency: string; unit_amount: bigint | null; unit_amount_decimal: string | null; recurring_interval: string | null;
  interval_count: number | null; usage_type: string | null; tiers_mode: string | null; other_currencies: string[]; trial_period_days: number | null; tax_behavior: string | null; nickname: string | null; lookup_key: string | null;
  stripe_active: boolean; in_catalogue: boolean; stripe_created_at: Date | null; deleted_at: Date | null; unsupported: Unsupported[]; subscription_counts: Record<string, number> | null; status: string;
  published_at: Date | null; attention: string | null;
}
interface PlanRow { id: bigint; name: string; price_cents: number | null; interval: number | null; active: boolean | null; stripe_price_id: string | null; stripe_product_id: string | null; subscriptions: bigint; open_subscriptions: bigint }
interface RunRow { id: bigint; trigger: string; status: string; started_at: Date; finished_at: Date | null; stats: Record<string, unknown> | null; error: string | null; stale: boolean }

/** Admin > Subscriptions > Products & prices (db change 031). Written to Stripe: a new price (createPrice), and whether a price can be used for new purchases (setArchived). */
@Injectable()
export class BillingCatalogueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly sync: CatalogueSyncService,
    private readonly writer: StripeWriter,
    private readonly account: AccountService,
  ) {}

  async overview() {
    const key = this.stripe.key();
    const stripe = { configured: !!key, mode: key?.mode ?? null, keyKind: key?.kind ?? null, messages: !!webhookSecret() };
    if (!(await this.sync.ready())) return { ready: false, stripe, lastRun: null, messages: null, products: [], oldPlans: [], waitingForReview: 0 };
    const livemode = key?.mode === 'live';
    const [products, prices, plans, [run], [completed], [messages]] = await Promise.all([
      this.prisma.$queryRaw<ProductRow[]>`SELECT * FROM billing_products WHERE livemode = ${livemode} ORDER BY deleted_at IS NOT NULL, stripe_active DESC, name, id`,
      this.prisma.$queryRaw<PriceRow[]>`SELECT ${PRICE_COLUMNS} FROM billing_prices WHERE livemode = ${livemode} ORDER BY status = 'published' DESC, deleted_at IS NOT NULL, stripe_active DESC, in_catalogue DESC, stripe_created_at DESC, id`,
      this.prisma.$queryRaw<PlanRow[]>`
        SELECT p.id, p.name, p.price_cents, p.interval, p.active, p.stripe_price_id, p.stripe_product_id, COUNT(s.id) AS subscriptions, COUNT(s.id) FILTER (WHERE s.status IN ('active', 'pending')) AS open_subscriptions
        FROM bx_block_stripe_integration_plans p LEFT JOIN bx_block_stripe_integration_subscriptions s ON s.plan_id = p.id GROUP BY p.id ORDER BY p.id`,
      this.prisma.$queryRaw<RunRow[]>`SELECT *, status = 'running' AND started_at < now() - interval '15 minutes' AS stale FROM billing_sync_runs WHERE livemode = ${livemode} ORDER BY id DESC LIMIT 1`,
      this.prisma.$queryRaw<{ at: Date }[]>`SELECT finished_at AS at FROM billing_sync_runs WHERE livemode = ${livemode} AND status = 'completed' ORDER BY id DESC LIMIT 1`,
      this.prisma.$queryRaw<{ last: Date | null; waiting: bigint; failed: bigint }[]>`
        SELECT MAX(received_at) AS last, COUNT(*) FILTER (WHERE status = 'received') AS waiting, COUNT(*) FILTER (WHERE status = 'failed') AS failed FROM billing_events WHERE livemode = ${livemode}`,
    ]);
    const planOf = new Map(plans.filter((p) => p.stripe_price_id).map((p) => [p.stripe_price_id!, p]));
    const known = new Set(prices.filter((p) => !p.deleted_at).map((p) => p.stripe_id));
    const productOf = new Map(products.map((p) => [p.id, p]));
    const answers = prices.map((p) => ({ productId: p.product_id, answer: priceAnswer(p, productOf.get(p.product_id)!, planOf.get(p.stripe_id)) }));
    return {
      ready: true,
      stripe,
      lastRun: run
        ? { trigger: run.trigger, status: run.stale ? 'failed' : run.status, startedAt: run.started_at, finishedAt: run.finished_at, stats: run.stats, error: run.stale ? 'The reading was interrupted' : run.error, lastCompletedAt: completed?.at ?? null }
        : null,
      messages: { lastReceivedAt: messages.last, waiting: Number(messages.waiting), failed: Number(messages.failed) },
      products: products.map((p) => ({
        id: Number(p.id), stripeId: p.stripe_id, name: p.name, description: p.description, active: p.stripe_active, deleted: !!p.deleted_at, createdAt: p.stripe_created_at, attention: p.attention,
        prices: answers.filter((a) => a.productId === p.id).map((a) => a.answer),
      })),
      // The old plans, and whether their price exists in this Stripe account.
      oldPlans: plans.map((p) => ({
        id: Number(p.id), name: p.name, active: !!p.active, recordedPrice: p.price_cents, recordedInterval: p.interval === 0 ? 'month' : p.interval === 1 ? 'year' : null, stripePriceId: p.stripe_price_id,
        foundInStripe: completed ? !!p.stripe_price_id && known.has(p.stripe_price_id) : null, subscriptions: Number(p.subscriptions), openSubscriptions: Number(p.open_subscriptions),
      })),
      waitingForReview: answers.filter((a) => a.answer.status === 'review' && a.answer.canPublish).length,
    };
  }

  async readFromStripe(adminId: bigint) {
    await this.assertReady();
    const stats = await this.stripeCall(() => this.sync.sync({ type: 'admin', adminId }));
    return { stats, catalogue: await this.overview() };
  }

  /**
   * A new price in Stripe: like an existing one (product, currency, period, tax), with another amount. The amount of a price can never be
   * changed (docs.stripe.com/products-prices/manage-prices#edit-price). It is not on sale until it is published, and no subscriber gets it.
   */
  async createPrice(adminId: bigint, id: bigint, body: Record<string, unknown>) {
    await this.assertReady();
    const text = typeof body.amount === 'string' ? body.amount.trim().replace(',', '.') : '';
    throwIfErrors({ amount: /^\d{1,6}(\.\d{2})?$/.test(text) ? [] : ['Enter the amount like 25.00'] });
    const unitAmount = Math.round(Number(text) * 100);
    await this.account.confirmIdentity(adminId, body);
    await this.stripeCall(() =>
      this.sync.exclusive(async (tx) => {
        const row = await this.lockPrice(tx, id);
        const like = await this.stripe.find<StripePrice>('prices', row.stripe_id, { expand: ['currency_options'] });
        const product = like && (await this.stripe.find<StripeProduct>('products', idOf(like.product)!));
        if (!like || !product?.active) return baseError('This price or its product is no longer active in Stripe. Read the catalogue again.');
        const f = factsOf(like);
        // Too small an amount is what a new one repairs: the old Admin saved "19" (euros) and sent it to Stripe as 19 cents.
        const reasons = unsupportedReasons(f, row.in_catalogue).filter((r) => r !== 'below_minimum');
        if (reasons.length) baseError(reasons.map((r) => UNSUPPORTED[r]).join('. '));
        if (!f.unitAmount) baseError('A free price is not a model for a paid one');
        const { minimum } = CURRENCIES[f.currency];
        throwIfErrors({ amount: unitAmount >= minimum ? [] : [`The smallest amount is ${amountText(minimum, f.currency)} ${f.currency.toUpperCase()}`] });
        // Also after an answer that was lost on the way: never the same price twice.
        const same = (await this.stripe.list<StripePrice>('prices', { product: product.id, active: 'true' })).map((p) => ({ p, x: factsOf(p) }))
          .find(({ p, x }) => idOf(p.product) === product.id && x.unitAmount === unitAmount && x.currency === f.currency && x.interval === f.interval && x.intervalCount === f.intervalCount && x.type === 'recurring');
        if (same) throw new ConflictException(`This price already exists in Stripe (${same.p.id}). Read the catalogue from Stripe to see it.`);
        const made = await this.writer.post<StripePrice>(
          'prices',
          { product: product.id, currency: f.currency, unit_amount: unitAmount, recurring: { interval: f.interval, interval_count: f.intervalCount }, ...(f.taxBehavior === 'inclusive' || f.taxBehavior === 'exclusive' ? { tax_behavior: f.taxBehavior } : {}) },
          randomUUID(),
        );
        await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'price.created_in_stripe', target: { type: 'stripe_price', id: made.id }, after: { likePriceId: id, unitAmount: made.unit_amount, currency: made.currency, interval: f.interval, intervalCount: f.intervalCount } });
      }),
    );
    // It exists now, whatever happens to this reading: the next one brings it.
    const read = await this.sync.sync({ type: 'admin', adminId }).then(() => true, () => false);
    return { read, catalogue: await this.overview() };
  }

  /**
   * Puts a price on sale, for every student. `seen`: the amount the admin saw on the page; it must be the amount Stripe has now, read again for this. In
   * Stripe nothing changes.
   */
  async publish(adminId: bigint, id: bigint, body: Record<string, unknown>) {
    await this.assertReady();
    const seen = (body.seen ?? {}) as Record<string, unknown>;
    throwIfErrors({
      seen: ['unitAmount', 'currency', 'interval', 'intervalCount'].every((k) => seen[k] !== undefined) ? [] : ['Send the amount, currency and period shown on the page'],
    });
    await this.account.confirmIdentity(adminId, body);
    const everyone = await hasDbChange(this.prisma, 'plansForEveryone');
    await this.stripeCall(() =>
      this.sync.exclusive(async (tx) => {
        const row = await this.lockPrice(tx, id);
        if (row.status === 'published') baseError('This price is already on sale');
        const now = await this.stripe.find<StripePrice>('prices', row.stripe_id, { expand: ['currency_options'] });
        const product = now && (await this.stripe.find<StripeProduct>('products', idOf(now.product)!));
        if (!now || !product) return baseError('This price no longer exists in Stripe. Read the catalogue again.');
        const f = factsOf(now);
        const same = f.unitAmount === (row.unit_amount === null ? null : Number(row.unit_amount)) && f.currency === row.currency && f.interval === row.recurring_interval && f.intervalCount === row.interval_count;
        const asSeen = f.unitAmount === seen.unitAmount && f.currency === seen.currency && f.interval === seen.interval && f.intervalCount === seen.intervalCount;
        if (!same || !asSeen) throw new ConflictException('The price is not the one shown on the page. Read the catalogue again and check it.');
        if (!f.active || !product.active) baseError(f.active ? 'Its product is archived in Stripe' : 'This price is archived in Stripe');
        const reasons = unsupportedReasons(f, row.in_catalogue);
        if (reasons.length) baseError(reasons.map((r) => UNSUPPORTED[r]).join('. '));
        // Before 036 the database refuses a free price for every student.
        if (f.unitAmount === 0 && !everyone) throw new ServiceUnavailableException('A free price can be put on sale after database change 036 (docs/DB_CHANGES.md)');
        const [other] = await tx.$queryRaw<{ stripe_id: string }[]>`
          SELECT stripe_id FROM billing_prices WHERE status = 'published' AND product_id = ${row.product_id} AND recurring_interval = ${row.recurring_interval} AND interval_count = ${row.interval_count}::int`;
        if (other) throw new ConflictException(`Another price of this product for the same period is on sale (${other.stripe_id}). Take it off sale first.`);
        await tx.$executeRaw`UPDATE billing_prices SET status = 'published', ${everyone ? Prisma.empty : Prisma.sql`audience = 'everyone',`} published_at = now(), published_by = ${adminId}, attention = NULL, updated_at = now() WHERE id = ${id}`;
        await recordAudit(tx, {
          actor: { type: 'admin', id: adminId }, action: 'price.published', target: { type: 'billing_price', id }, before: { status: row.status },
          after: { status: 'published', unitAmount: f.unitAmount, currency: f.currency, interval: f.interval, intervalCount: f.intervalCount },
        });
      }),
    );
    return this.overview();
  }

  /** Stops new sales. Subscribers keep their subscription and their price; in Stripe nothing changes. */
  async takeOffSale(adminId: bigint, id: bigint) {
    await this.assertReady();
    await this.stripeCall(() =>
      this.sync.exclusive(async (tx) => {
        const row = await this.lockPrice(tx, id);
        if (row.status !== 'published') baseError('This price is not on sale');
        await tx.$executeRaw`UPDATE billing_prices SET status = 'off_sale', attention = NULL, updated_at = now() WHERE id = ${id}`;
        await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'price.off_sale', target: { type: 'billing_price', id }, before: { status: 'published' }, after: { status: 'off_sale' } });
      }),
    );
    return this.overview();
  }

  /**
   * Archives a price in Stripe, or makes it active again. Subscribers keep an archived price. Not while it is on sale, and not while a price
   * change needs it: a yes that is taken back returns to the old price.
   */
  async setArchived(adminId: bigint, id: bigint, archived: boolean, body: Record<string, unknown>) {
    await this.assertReady();
    await this.account.confirmIdentity(adminId, body);
    await this.stripeCall(() =>
      this.sync.exclusive(async (tx) => {
        const row = await this.lockPrice(tx, id);
        if (row.deleted_at || !row.in_catalogue) baseError('This price cannot be changed');
        if (archived && row.status === 'published') baseError('This price is on sale. Take it off sale first.');
        if (archived && (await hasDbChange(this.prisma, 'priceChanges'))) {
          const [used] = await tx.$queryRaw<unknown[]>`
            SELECT 1 FROM billing_price_changes c WHERE ${id} IN (c.from_price_id, c.to_price_id) AND (c.status = 'running'
              OR EXISTS (SELECT 1 FROM billing_price_answers r WHERE r.change_id = c.id AND r.status = 'accepted' AND r.effective_at > now())) LIMIT 1`;
          if (used) throw new ConflictException('A price change still needs this price. Archive it once that is over.');
        }
        await this.writer.setPriceActive(row.stripe_id, !archived, randomUUID());
        await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: archived ? 'price.archived_in_stripe' : 'price.activated_in_stripe', target: { type: 'billing_price', id } });
      }),
    );
    const read = await this.sync.sync({ type: 'admin', adminId }).then(() => true, () => false);
    return { read, catalogue: await this.overview() };
  }

  /** The admin has looked at what changed in Stripe. */
  async markSeen(kind: 'products' | 'prices', id: bigint) {
    await this.assertReady();
    const table = kind === 'products' ? Prisma.sql`billing_products` : Prisma.sql`billing_prices`;
    if (!(await this.prisma.$executeRaw`UPDATE ${table} SET attention = NULL WHERE id = ${id}`)) throw new NotFoundException('Not found');
    return this.overview();
  }

  private async lockPrice(tx: Prisma.TransactionClient, id: bigint): Promise<PriceRow> {
    const livemode = this.stripe.key()?.mode === 'live';
    const [row] = await tx.$queryRaw<PriceRow[]>`SELECT ${PRICE_COLUMNS} FROM billing_prices WHERE id = ${id} AND livemode = ${livemode} FOR UPDATE`;
    if (!row) throw new NotFoundException('Price not found');
    return row;
  }

  private async assertReady(): Promise<void> {
    if (!(await this.sync.ready())) throw new ServiceUnavailableException('Database change 031 is not applied yet (docs/DB_CHANGES.md)');
  }

  /** Problems with Stripe in words an admin can act on. */
  private async stripeCall<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof SyncBusyError) throw new ConflictException(e.message);
      if (e instanceof StripeReadError) baseError(e.message);
      throw e;
    }
  }
}

function priceAnswer(p: PriceRow, product: ProductRow, plan: PlanRow | undefined) {
  const unitAmount = p.unit_amount === null ? null : Number(p.unit_amount);
  const counts = p.subscription_counts;
  const canPublish = p.status !== 'published' && p.stripe_active && product.stripe_active && !p.deleted_at && !product.deleted_at && !p.unsupported.length;
  return {
    id: Number(p.id), stripeId: p.stripe_id, status: p.status, publishedAt: p.published_at, canPublish, attention: p.attention,
    /** "19.00"; null when Tedix cannot show it: then unitAmountDecimal is what Stripe has, in the smallest unit. */
    amount: amountText(unitAmount, p.currency), unitAmount, unitAmountDecimal: p.unit_amount_decimal, currency: p.currency, interval: p.recurring_interval, intervalCount: p.interval_count,
    active: p.stripe_active, deleted: !!p.deleted_at, inline: !p.in_catalogue, isDefault: product.default_price_id === p.stripe_id, createdAt: p.stripe_created_at,
    type: p.type, billingScheme: p.billing_scheme, usageType: p.usage_type, tiersMode: p.tiers_mode, otherCurrencies: p.other_currencies, trialPeriodDays: p.trial_period_days, taxBehavior: p.tax_behavior, nickname: p.nickname,
    lookupKey: p.lookup_key, minimumAmount: CURRENCIES[p.currency] ? amountText(CURRENCIES[p.currency].minimum, p.currency) : null,
    unsupported: p.unsupported.map((code) => ({ code, text: UNSUPPORTED[code] ?? code })),
    /** null: the key may not read subscriptions. */
    subscriptions: counts,
    oldPlan: plan ? { id: Number(plan.id), name: plan.name, recordedPrice: plan.price_cents, match: plan.price_cents === null ? 'different' : compareWithPlan(plan.price_cents, unitAmount) } : null,
  };
}
