import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { CatalogueSyncService, SyncBusyError } from './catalogue-sync.service';
import { DisputeService } from './dispute.service';
import { PreviousAppService } from './previous-app.service';
import { PriceChangeService } from './price-change.service';
import { SubscriptionManageService } from './subscription-manage.service';
import { SubscriptionSyncService } from './subscription-sync.service';
import { StripeReader } from './stripe-reader';
import { validStripeSignature, webhookSecret } from './stripe-signature';

const SWEEP_MS = 60_000;
const MAX_ATTEMPTS = 10;
const RECONCILE_MS = 5 * 60_000;
/** A product or price changed: the catalogue is read again. */
const CATALOGUE_EVENTS = new Set(['product.created', 'product.updated', 'product.deleted', 'price.created', 'price.updated', 'price.deleted']);
/** A purchase, a subscription or its invoice changed: that one is read again (docs.stripe.com/billing/subscriptions/webhooks). The other types are saved as ignored. */
const PURCHASE_EVENTS = new Set([
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'customer.subscription.paused', 'customer.subscription.resumed',
  // payment_action_required: the bank wants the student to confirm a renewal; finalization_failed: Stripe could not finish the invoice.
  'invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required', 'invoice.finalization_failed',
]);
/** A bank dispute: that one is read again (docs.stripe.com/api/events/types). */
const DISPUTE_EVENTS = new Set(['charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed', 'charge.dispute.funds_withdrawn', 'charge.dispute.funds_reinstated']);
/** What the webhook address in Stripe has to send. */
export const USED_EVENTS = [...CATALOGUE_EVENTS, ...PURCHASE_EVENTS, ...DISPUTE_EVENTS];

interface StripeEvent { id: string; object: string; type: string; livemode: boolean; created: number; api_version: string | null; account?: string | null; data?: { object?: { id?: string } } }

/**
 * The inbox of Stripe's messages (db change 031). A message is only a signal: it is checked (signature, mode), saved once, answered at
 * once, and what it is about is then read from Stripe. Messages can come late, twice or in any order, and change nothing by themselves.
 */
@Injectable()
export class StripeEventsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('StripeEvents');
  private timer?: NodeJS.Timeout;
  private checker?: NodeJS.Timeout;
  private working?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly catalogue: CatalogueSyncService,
    private readonly purchases: SubscriptionSyncService,
    private readonly manage: SubscriptionManageService,
    private readonly disputes: DisputeService,
    private readonly priceChanges: PriceChangeService,
    private readonly previous: PreviousAppService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.work(), SWEEP_MS);
    this.timer.unref?.();
    this.checker = setInterval(() => void this.check(), RECONCILE_MS);
    this.checker.unref?.();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.checker) clearInterval(this.checker);
    await this.working;
  }

  /** For messages that never came, and for what Stripe did not answer. */
  async check(): Promise<void> {
    for (const work of [() => this.manage.retryRequested(), () => this.purchases.reconcile(), () => this.disputes.reconcile(), () => this.priceChanges.work(), () => this.previous.reconcile()]) await work().catch((e: unknown) => this.logger.warn(`Regular check: ${(e as Error).message}`));
  }

  async receive(body: unknown, signature: string | undefined): Promise<void> {
    const secret = webhookSecret();
    const key = this.stripe.key();
    // 503: Stripe sends the message again later.
    if (!secret || !key || !(await hasDbChange(this.prisma, 'stripeCatalogue'))) throw new AppError(503, 'STRIPE_NOT_CONFIGURED');
    if (!Buffer.isBuffer(body) || !validStripeSignature(body, signature, secret)) throw new AppError(400, 'STRIPE_SIGNATURE_INVALID');
    const event = parse(body);
    if (!event) throw new AppError(400, 'STRIPE_EVENT_INVALID');
    if (event.livemode !== (key.mode === 'live')) throw new AppError(400, 'STRIPE_WRONG_MODE');
    const used = CATALOGUE_EVENTS.has(event.type) || (PURCHASE_EVENTS.has(event.type) && (await this.purchases.ready())) || (DISPUTE_EVENTS.has(event.type) && (await this.purchases.disputesReady()));
    const status = used && !event.account && event.data?.object?.id ? 'received' : 'ignored';
    await this.prisma.$executeRaw`
      INSERT INTO billing_events (stripe_event_id, livemode, type, object_id, api_version, stripe_created_at, status, processed_at)
      VALUES (${event.id}, ${event.livemode}, ${event.type.slice(0, 100)}, ${event.data?.object?.id?.slice(0, 255) ?? null}, ${event.api_version?.slice(0, 40) ?? null}, ${new Date(event.created * 1000)},
              ${status}, CASE WHEN ${status} = 'ignored' THEN now() END)
      ON CONFLICT (stripe_event_id) DO NOTHING`;
    if (status === 'received') void this.work();
  }

  /** Handles what is waiting, each message at most once per call. */
  work(): Promise<void> {
    // One that arrives while others are handled is taken by the same round, or by the one started here after it.
    this.working = (this.working ?? Promise.resolve()).then(() => this.process()).catch((e: unknown) => this.logger.error(`Stripe messages: ${(e as Error).message}`));
    return this.working;
  }

  private async process(): Promise<void> {
    if (!this.stripe.key() || !(await hasDbChange(this.prisma, 'stripeCatalogue'))) return;
    await this.readCatalogue();
    if (await this.purchases.ready()) await this.readPurchases();
  }

  /** One reading of the catalogue answers every message received before it started. */
  private async readCatalogue(): Promise<void> {
    const waiting = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM billing_events WHERE status = 'received' AND type = ANY(${[...CATALOGUE_EVENTS]}::text[]) ORDER BY id`;
    if (!waiting.length) return;
    const ids = waiting.map((w) => w.id);
    try {
      await this.catalogue.sync({ type: 'webhook' });
      await this.done(ids, 'processed');
    } catch (e) {
      // Somebody else is reading: not a failed try. The next round, a minute later, takes them.
      if (!(e instanceof SyncBusyError)) await this.retry(ids, e as Error);
    }
  }

  private async readPurchases(): Promise<void> {
    const waiting = await this.prisma.$queryRaw<{ id: bigint; type: string; object_id: string }[]>`
      SELECT id, type, object_id FROM billing_events WHERE status = 'received' AND type = ANY(${[...PURCHASE_EVENTS, ...DISPUTE_EVENTS]}::text[]) ORDER BY id LIMIT 200`;
    for (const e of waiting) {
      try {
        const result = e.type.startsWith('charge.dispute.') ? this.disputes.syncDispute(e.object_id) : e.type.startsWith('checkout.') ? this.payOrCard(e.type, e.object_id) : e.type.startsWith('invoice.') ? this.purchases.syncInvoice(e.object_id) : this.purchases.syncSubscription(e.object_id);
        let done = await result;
        // Not one of this app: perhaps one of the previous app.
        if (done === 'ignored' && e.type.startsWith('invoice.')) done = await this.previous.syncByInvoice(e.object_id);
        if (done === 'ignored' && e.type.startsWith('customer.subscription.')) done = await this.previous.syncByStripeId(e.object_id);
        await this.done([e.id], done);
      } catch (error) {
        await this.retry([e.id], error as Error);
      }
    }
  }

  /** A finished page is a purchase, or a changed card. */
  private async payOrCard(type: string, sessionId: string): Promise<'processed' | 'ignored'> {
    const purchase = await this.purchases.confirmSession(sessionId);
    return purchase === 'ignored' && type === 'checkout.session.completed' ? this.manage.cardPageFinished(sessionId) : purchase;
  }

  private async done(ids: bigint[], status: 'processed' | 'ignored'): Promise<void> {
    await this.prisma.$executeRaw`UPDATE billing_events SET status = ${status}, processed_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = ANY(${ids}::bigint[]) AND status = 'received'`;
  }

  private async retry(ids: bigint[], error: Error): Promise<void> {
    this.logger.warn(`Stripe message not handled yet: ${error.message}`);
    await this.prisma.$executeRaw`
      UPDATE billing_events SET attempts = attempts + 1, last_error = ${error.message.slice(0, 500)}, status = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS}::int THEN 'failed' ELSE 'received' END
      WHERE id = ANY(${ids}::bigint[]) AND status = 'received'`;
  }
}

/** A snapshot event ("object": "event"). The thin format is another kind of webhook address and is refused. */
function parse(body: Buffer): StripeEvent | null {
  try {
    const e = JSON.parse(body.toString('utf8')) as StripeEvent;
    const ok = e?.object === 'event' && /^evt_\w{1,250}$/.test(e.id) && typeof e.type === 'string' && typeof e.livemode === 'boolean' && Number.isFinite(e.created);
    return ok ? e : null;
  } catch {
    return null;
  }
}
