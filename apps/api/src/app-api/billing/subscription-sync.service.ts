import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { hasDbChange } from '../../common/db-changes';
import { EmailName } from '../../mail/email-templates';
import { MailService } from '../../mail/mail.service';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditActor, recordAudit } from '../entitlements/billing-audit';
import { PremiumGrantsService } from '../entitlements/premium-grants.service';
import { amountText, idOf } from './catalogue.rules';
import { AnswerRow, expectedPrice } from './price-change.rules';
import { StripeReader } from './stripe-reader';
import { Access, AccessPhase, accessOf, DEFAULT_GRACE_DAYS, isOpen, matchesPrice, OPEN_STATUSES, Review, StripeCheckoutSession, StripeInvoice, StripeSubscription, takesPaymentBack } from './subscription.rules';

type Tx = Prisma.TransactionClient;
/** One purchase or change at a time for an account, over every server (pg_advisory_xact_lock with the account id). */
const LOCK = 7_310_032;
/** Stripe is asked inside the lock. */
const LOCKED_TIMEOUT_MS = 90_000;
const STATUS_DELETED = 2;
const STRIPE: AuditActor = { type: 'stripe' };

export type CheckoutStatus = 'open' | 'processing' | 'completed' | 'expired' | 'failed' | 'review';
export interface CheckoutRow {
  id: string; account_id: bigint; price_id: bigint; livemode: boolean; stripe_session_id: string; status: CheckoutStatus; subscription_id: bigint | null; expires_at: Date; checked_at: Date | null; finished_at: Date | null;
}
interface SubscriptionRow { id: bigint; account_id: bigint; price_id: bigint | null; status: string; cancel_at: Date | null; review_reason: Review | null; activated_at: Date | null; activation_email_at: Date | null; access_phase?: AccessPhase | null; paid_until?: Date | null; grace_started_at?: Date | null; grace_until?: Date | null }
type Synced = { result: 'ignored' } | { result: 'saved'; id: bigint; status: string; access: boolean; blocked: boolean; takenBack: boolean };

/** db change 035 */
export const ANSWER_SELECT = Prisma.sql`
  SELECT r.id, r.change_id, r.subscription_id, s.account_id, s.stripe_id, r.status, r.effective_at, r.answer_by, r.old_amount, r.new_amount, r.currency, r.notice_text, r.statement, r.stripe_todo, c.no_answer,
         c.from_price_id, c.to_price_id, f.stripe_id AS from_stripe, t.stripe_id AS to_stripe
  FROM billing_price_answers r JOIN billing_price_changes c ON c.id = r.change_id JOIN billing_subscriptions s ON s.id = r.subscription_id JOIN billing_prices f ON f.id = c.from_price_id JOIN billing_prices t ON t.id = c.to_price_id`;

const date = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000) : null);

/**
 * Brings a payment page or a subscription up to date with Stripe, and with it Paid Premium. Called for Stripe's messages, when the student
 * comes back from the payment page, and by a regular check for messages that never came. What is written comes only from what Stripe
 * answers now: running it twice, late or in another order ends in the same state (docs.stripe.com/checkout/fulfillment).
 */
@Injectable()
export class SubscriptionSyncService {
  private readonly logger = new Logger('StripePurchases');

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly grants: PremiumGrantsService,
    private readonly mail: MailService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly emails: NotificationEmailsService,
    private readonly notifications: NotificationsService,
  ) {}

  ready(): Promise<boolean> {
    return hasDbChange(this.prisma, 'stripePurchases');
  }

  /** 033: the settings and the grace period. */
  async settingsReady(): Promise<boolean> {
    return (await this.ready()) && (await hasDbChange(this.prisma, 'paymentProblems'));
  }

  /** 034: disputes, and renewals to switch off. */
  async disputesReady(): Promise<boolean> {
    return (await this.settingsReady()) && (await hasDbChange(this.prisma, 'disputes'));
  }

  /** 035: a higher price for subscribers. */
  async priceChangesReady(): Promise<boolean> {
    return (await this.disputesReady()) && (await hasDbChange(this.prisma, 'priceChanges'));
  }

  /** What a subscriber was asked about a higher price, the latest first. */
  async priceAnswers(db: Tx | PrismaService, subscriptionId: bigint): Promise<AnswerRow[]> {
    if (!(await this.priceChangesReady())) return [];
    return db.$queryRaw<AnswerRow[]>`${ANSWER_SELECT} WHERE r.subscription_id = ${subscriptionId} ORDER BY r.id DESC`;
  }

  /** The question about the coming renewal, answered or not; null: none. */
  async openAnswer(db: Tx | PrismaService, subscriptionId: bigint): Promise<AnswerRow | null> {
    return (await this.priceAnswers(db, subscriptionId)).find((r) => ['asked', 'accepted', 'declined', 'no_answer'].includes(r.status) && r.effective_at.getTime() > Date.now()) ?? null;
  }

  /** Buying needs 032, 033 and 034: nothing is sold whose refused payments, disputes or blocked accounts could not be handled. */
  readyToSell(): Promise<boolean> {
    return this.disputesReady();
  }

  livemode(): boolean {
    return this.stripe.key()?.mode === 'live';
  }

  /** Which installation bought it: Dev, local and other copies can share a Stripe account and the same account numbers. */
  environment(): string {
    return new URL(this.env.app.webUrl).host;
  }

  /** Runs alone for this account. Emails go out only after everything is saved. */
  async exclusive<T>(accountId: bigint, work: (tx: Tx) => Promise<T>): Promise<T> {
    const result = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK}::int, ${Number(accountId)}::int)`;
        return work(tx);
      },
      { timeout: LOCKED_TIMEOUT_MS, maxWait: 15_000 },
    );
    await this.sendEmails(accountId).catch((e: unknown) => this.logger.error(`Premium email for account ${accountId}: ${(e as Error).message}`));
    return result;
  }

  // ------------------------------------------------------------------ payment pages

  async checkout(id: string): Promise<CheckoutRow | null> {
    const [row] = await this.prisma.$queryRaw<CheckoutRow[]>`SELECT * FROM billing_checkouts WHERE id = ${id}::uuid`;
    return row ?? null;
  }

  async confirmSession(sessionId: string): Promise<'processed' | 'ignored'> {
    const [row] = await this.prisma.$queryRaw<{ id: string; account_id: bigint }[]>`SELECT id::text AS id, account_id FROM billing_checkouts WHERE stripe_session_id = ${sessionId}`;
    // Bought elsewhere (another installation, a payment link): not ours.
    if (!row) return 'ignored';
    await this.exclusive(row.account_id, (tx) => this.confirm(tx, row.id));
    return 'processed';
  }

  /** Reads the payment page from Stripe and does what follows from it. The caller holds the account (exclusive). */
  async confirm(tx: Tx, checkoutId: string): Promise<CheckoutRow> {
    const [row] = await tx.$queryRaw<CheckoutRow[]>`SELECT * FROM billing_checkouts WHERE id = ${checkoutId}::uuid FOR UPDATE`;
    if (row.finished_at) return row;
    const session = await this.stripe.get<StripeCheckoutSession>(`checkout/sessions/${row.stripe_session_id}`);
    const [customer] = await tx.$queryRaw<{ stripe_id: string }[]>`SELECT stripe_id FROM billing_customers WHERE account_id = ${row.account_id} AND livemode = ${row.livemode}`;
    if (session.livemode !== row.livemode || session.client_reference_id !== row.id || idOf(session.customer) !== customer?.stripe_id || session.mode !== 'subscription') {
      throw new Error(`Payment page ${row.id} does not match Stripe's`);
    }
    if (session.status === 'expired') return this.saveCheckout(tx, row, 'expired', null);
    const subscriptionId = idOf(session.subscription);
    if (session.status !== 'complete' || !subscriptionId) return this.saveCheckout(tx, row, row.status, null);

    const s = await this.save(tx, subscriptionId, STRIPE);
    if (s.result === 'ignored') return this.saveCheckout(tx, row, 'review', null);
    if (s.blocked) return this.saveCheckout(tx, row, 'review', s.id);
    // Never only because the page says "complete": the money can still be on its way (payment_status unpaid).
    if (s.access && session.payment_status !== 'unpaid') return this.saveCheckout(tx, row, 'completed', s.id);
    return this.saveCheckout(tx, row, isOpen(s.status) ? 'processing' : 'failed', s.id);
  }

  async saveCheckout(tx: Tx, row: CheckoutRow, status: CheckoutStatus, subscriptionId: bigint | null): Promise<CheckoutRow> {
    const done = status !== 'open' && status !== 'processing';
    const [saved] = await tx.$queryRaw<CheckoutRow[]>`
      UPDATE billing_checkouts SET status = ${status}, subscription_id = COALESCE(${subscriptionId}::bigint, subscription_id), checked_at = now(), finished_at = CASE WHEN ${done} THEN now() END, updated_at = now()
      WHERE id = ${row.id}::uuid RETURNING *`;
    if (status !== row.status) await recordAudit(tx, { actor: STRIPE, action: `checkout.${status}`, accountId: row.account_id, target: { type: 'billing_checkout', id: row.id }, before: { status: row.status }, after: { status } });
    return saved;
  }

  // ------------------------------------------------------------------ subscriptions

  async syncInvoice(invoiceId: string): Promise<'processed' | 'ignored'> {
    const invoice = await this.stripe.get<StripeInvoice>(`invoices/${invoiceId}`);
    const id = invoice.parent?.type === 'subscription_details' ? idOf(invoice.parent.subscription_details?.subscription) : null;
    return id ? this.syncSubscription(id) : 'ignored';
  }

  async syncSubscription(subscriptionId: string): Promise<'processed' | 'ignored'> {
    // Only to know whose it is; the state is read again once the account is held.
    const s = await this.stripe.get<StripeSubscription>(`subscriptions/${subscriptionId}`);
    const accountId = await this.owner(this.prisma, s);
    if (accountId === null) return 'ignored';
    const saved = await this.exclusive(accountId, (tx) => this.save(tx, subscriptionId, STRIPE));
    return saved.result === 'ignored' ? 'ignored' : 'processed';
  }

  /** The account of a subscription; null: not in Stripe, or not of this installation. */
  async ownerOf(subscriptionId: string): Promise<bigint | null> {
    const s = await this.stripe.find<StripeSubscription>('subscriptions', subscriptionId);
    return s && this.owner(this.prisma, s);
  }

  /** The account of the subscription's customer; null: not a customer of this installation. */
  private async owner(db: Tx | PrismaService, s: StripeSubscription): Promise<bigint | null> {
    if (s.livemode !== this.livemode()) return null;
    if (s.metadata?.environment && s.metadata.environment !== this.environment()) return null;
    const [c] = await db.$queryRaw<{ account_id: bigint }[]>`SELECT account_id FROM billing_customers WHERE stripe_id = ${idOf(s.customer)} AND livemode = ${s.livemode}`;
    return c?.account_id ?? null;
  }

  /** Reads one subscription from Stripe, saves it and opens, keeps or ends Paid Premium. The caller holds the account (exclusive). */
  async save(tx: Tx, subscriptionId: string, actor: AuditActor): Promise<Synced> {
    const s = await this.stripe.get<StripeSubscription>(`subscriptions/${subscriptionId}`, { expand: ['latest_invoice'] });
    const accountId = await this.owner(tx, s);
    if (accountId === null) return { result: 'ignored' };
    const invoice = s.latest_invoice && typeof s.latest_invoice === 'object' ? s.latest_invoice : null;
    const [item] = s.items.data;
    if (!item) throw new Error(`Subscription ${s.id} has no item`);

    const [before] = await tx.$queryRaw<SubscriptionRow[]>`SELECT * FROM billing_subscriptions WHERE stripe_id = ${s.id} FOR UPDATE`;
    const [bought] = s.metadata?.checkout_id && /^[0-9a-f-]{36}$/.test(s.metadata.checkout_id)
      ? await tx.$queryRaw<{ price_id: bigint; stripe_id: string; unit_amount: bigint; currency: string }[]>`
          SELECT c.price_id, p.stripe_id, p.unit_amount, p.currency FROM billing_checkouts c JOIN billing_prices p ON p.id = c.price_id WHERE c.id = ${s.metadata.checkout_id}::uuid AND c.account_id = ${accountId}`
      : [];
    const [account] = await tx.$queryRaw<{ status: number | null }[]>`SELECT status FROM accounts WHERE id = ${accountId}`;
    const [other] = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM billing_subscriptions WHERE account_id = ${accountId} AND stripe_id <> ${s.id} AND livemode = ${s.livemode} AND status = ANY(${OPEN_STATUSES}::text[]) LIMIT 1`;

    // The price bought, or one the student agreed to since.
    const expected = bought ? expectedPrice(s, { id: bought.price_id, stripeId: bought.stripe_id, unitAmount: Number(bought.unit_amount), currency: bought.currency }, before ? await this.priceAnswers(tx, before.id) : []) : null;
    const blocking: Review | null = !expected
      ? 'not_from_tedix'
      : account.status === STATUS_DELETED
        ? 'account_deleted'
        : matchesPrice(s, invoice, expected);
    // Two at once: both were paid, so both count. An admin decides which one stays.
    const review: Review | null = blocking ?? (before?.review_reason === 'duplicate' || (other && isOpen(s.status) && !before) ? 'duplicate' : null);
    const periodEnd = date(item.current_period_end)!;
    // The invoice stays "paid" in Stripe when the bank gave the money back: the dispute says it.
    const takenBack = !!invoice && (await this.isTakenBack(tx, invoice));
    const access: Access = takenBack ? { do: 'end', reason: 'The bank returned the payment' } : accessOf(s, invoice);
    const opens = !blocking && access.do === 'open';
    const cancelAt = date(s.cancel_at) ?? (s.cancel_at_period_end ? periodEnd : null);

    const [row] = await tx.$queryRaw<SubscriptionRow[]>`
      INSERT INTO billing_subscriptions AS b (account_id, price_id, livemode, stripe_id, stripe_customer_id, status, current_period_start, current_period_end, cancel_at, canceled_at, ended_at, started_at, activated_at, review_reason)
      VALUES (${accountId}, ${expected?.paidPriceId ?? null}, ${s.livemode}, ${s.id}, ${idOf(s.customer)}, ${s.status}, ${date(item.current_period_start)}, ${periodEnd}, ${cancelAt}, ${date(s.canceled_at)}, ${date(s.ended_at)}, ${date(s.start_date)},
        CASE WHEN ${opens} THEN now() END, ${review})
      ON CONFLICT (stripe_id) DO UPDATE SET price_id = COALESCE(EXCLUDED.price_id, b.price_id), status = EXCLUDED.status, current_period_start = EXCLUDED.current_period_start, current_period_end = EXCLUDED.current_period_end, cancel_at = EXCLUDED.cancel_at,
        canceled_at = EXCLUDED.canceled_at, ended_at = EXCLUDED.ended_at, activated_at = COALESCE(b.activated_at, EXCLUDED.activated_at), review_reason = EXCLUDED.review_reason, synced_at = now(), updated_at = now()
      RETURNING b.*`;
    if (invoice) await this.saveInvoice(tx, row.id, invoice);

    const now = await this.applyAccess(tx, s, row, access, !!blocking, actor);

    const seen = (r?: SubscriptionRow) => r && { status: r.status, cancelAt: r.cancel_at, review: r.review_reason, access: r.access_phase ?? null, graceUntil: r.grace_until ?? null };
    if (JSON.stringify(seen(before)) !== JSON.stringify(seen(now))) {
      await recordAudit(tx, { actor, action: before ? 'subscription.changed' : 'subscription.created', accountId, target: { type: 'billing_subscription', id: row.id }, before: seen(before), after: { ...seen(now), periodEnd } });
    }
    if (review && review !== before?.review_reason) this.logger.warn(`Subscription ${row.id} of account ${accountId} needs an admin: ${review}`);

    return { result: 'saved', id: row.id, status: s.status, access: opens, blocked: !!blocking, takenBack };
  }

  private async isTakenBack(tx: Tx, invoice: StripeInvoice): Promise<boolean> {
    if (!(await this.disputesReady())) return false;
    const disputes = await tx.$queryRaw<{ status: string; amount: bigint; currency: string }[]>`SELECT d.status, d.amount, d.currency FROM billing_disputes d JOIN billing_invoices i ON i.id = d.invoice_id WHERE i.stripe_id = ${invoice.id}`;
    return disputes.some((d) => takesPaymentBack(d, invoice));
  }

  /** Opens, keeps or ends Paid Premium for what Stripe answered, and records why (AccessPhase). */
  private async applyAccess(tx: Tx, s: StripeSubscription, row: SubscriptionRow, access: Access, blocked: boolean, actor: AuditActor): Promise<SubscriptionRow> {
    const recorded = await hasDbChange(this.prisma, 'paymentProblems');
    const give = (until: Date) => this.grants.setSubscription(tx, { accountId: row.account_id, ref: s.id, until, actor });
    const save = async (set: Prisma.Sql) => (recorded ? (await tx.$queryRaw<SubscriptionRow[]>`UPDATE billing_subscriptions SET ${set} WHERE id = ${row.id} RETURNING *`)[0] : row);
    if (access.do === 'end') {
      await this.grants.setSubscription(tx, { accountId: row.account_id, ref: s.id, until: null, endReason: access.reason, actor });
      // Ended by the student, an admin or a dispute: that has its own email.
      return save(Prisma.sql`access_phase = NULL, grace_ended_email_at = CASE WHEN ${actor.type !== 'stripe'} THEN COALESCE(grace_ended_email_at, now()) ELSE grace_ended_email_at END`);
    }
    // Something that does not match gives nothing, and takes nothing away that was given before.
    if (blocked || access.do === 'keep') return row;
    if (access.do === 'open') {
      await give(access.until);
      return save(Prisma.sql`access_phase = 'paid', paid_until = ${access.paidUntil}, grace_started_at = NULL, grace_until = NULL, grace_email_at = NULL, grace_ended_email_at = NULL`);
    }
    // Waiting and grace belong to a renewal: never for a subscription that was not paid before.
    if (!row.activated_at) return row;
    const atLeastPaid = (until: Date) => (row.paid_until && row.paid_until > until ? row.paid_until : until);
    if (access.do === 'wait') {
      // Refused before and not paid since: a next invoice that waits does not open Premium again.
      if (row.grace_started_at) return row;
      await give(atLeastPaid(access.until));
      return save(Prisma.sql`access_phase = 'renewal_check'`);
    }
    if (!recorded) return row;
    const since = row.grace_started_at ?? access.since;
    const until = row.grace_until ?? new Date(since.getTime() + (await this.graceDays(tx)) * 86_400_000);
    await give(atLeastPaid(until));
    return save(Prisma.sql`access_phase = 'grace', grace_started_at = ${since}, grace_until = ${until}`);
  }

  private async graceDays(db: Tx | PrismaService): Promise<number> {
    const [s] = await db.$queryRaw<{ grace_days: number }[]>`SELECT grace_days FROM billing_settings`;
    return s?.grace_days ?? DEFAULT_GRACE_DAYS;
  }

  async saveInvoice(tx: Tx, subscriptionId: bigint, i: StripeInvoice): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO billing_invoices (subscription_id, stripe_id, number, status, currency, total, amount_paid, billing_reason, stripe_created_at, paid_at)
      VALUES (${subscriptionId}, ${i.id}, ${i.number}, ${i.status}, ${i.currency}, ${i.total}::bigint, ${i.amount_paid}::bigint, ${i.billing_reason}, ${date(i.created)}, ${date(i.status_transitions?.paid_at)})
      ON CONFLICT (stripe_id) DO UPDATE SET number = EXCLUDED.number, status = EXCLUDED.status, total = EXCLUDED.total, amount_paid = EXCLUDED.amount_paid, paid_at = EXCLUDED.paid_at, updated_at = now()`;
  }

  // ------------------------------------------------------------------ email, regular check

  private async sendEmails(accountId: bigint): Promise<void> {
    await this.sendActivationEmails(accountId);
    if (await hasDbChange(this.prisma, 'paymentProblems')) await this.sendGraceEmails(accountId);
  }

  /**
   * Saves what is due and its email together (claimed once), then sends it. Without db change 038 the email is only tried once, as before.
   * An email that fails never undoes a purchase.
   */
  private async tell<T extends { template: EmailName; email: string; key: string; name: string | null; detail: string }>(accountId: bigint, claim: (tx: Tx) => Promise<T[]>): Promise<void> {
    const queued = await this.emails.ready();
    const { due, ids } = await this.prisma.$transaction(async (tx) => {
      const due = await claim(tx);
      return { due, ids: await this.emails.enqueue(tx, due.map((d) => ({ key: d.key, template: d.template, accountId, to: d.email, values: { name: d.name?.trim() || 'there', detail: d.detail } }))) };
    });
    if (queued) return this.emails.sendNow(ids);
    for (const d of due) if (!(await this.mail.sendTemplate(d.email, d.template, { name: d.name?.trim() || 'there', url: '', validFor: '', detail: d.detail }))) this.logger.warn(`Email ${d.template} for account ${accountId} not sent`);
  }

  /** The renewal was refused, and later that Premium ended because of it: each once for a grace period. */
  private async sendGraceEmails(accountId: bigint): Promise<void> {
    for (const what of ['started', 'ended'] as const) {
      await this.tell(accountId, async (tx) => {
        const due = await tx.$queryRaw<{ id: bigint; email: string; name: string | null; amount: bigint; currency: string; until: Date }[]>`
          WITH claimed AS (
            UPDATE billing_subscriptions SET ${what === 'started' ? Prisma.sql`grace_email_at = now()` : Prisma.sql`grace_ended_email_at = now()`}
            WHERE account_id = ${accountId} AND grace_started_at IS NOT NULL AND ${what === 'started'
              ? Prisma.sql`access_phase = 'grace' AND grace_until > now() AND grace_email_at IS NULL`
              : Prisma.sql`(access_phase IS NULL OR grace_until <= now()) AND grace_ended_email_at IS NULL`}
            RETURNING id, account_id, price_id, grace_until)
          SELECT c.id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name, p.unit_amount AS amount, p.currency, c.grace_until AS until
          FROM claimed c JOIN accounts a ON a.id = c.account_id JOIN billing_prices p ON p.id = c.price_id WHERE a.status IS DISTINCT FROM ${STATUS_DELETED}`;
        const keyOf = (d: { id: bigint; until: Date }) => `${what === 'started' ? 'payment_problem' : 'payment_ended'}:${d.id}:${d.until.toISOString()}`;
        // In the app too. The end itself is told by PremiumGrantsService, when no other Premium counts.
        if (what === 'started') await this.notifications.add(tx, due.map((d) => ({ accountId, kind: 'payment_problem', key: keyOf(d), data: { until: d.until.toISOString() } })));
        return due.map((d) => {
          const amount = `${amountText(Number(d.amount), d.currency)} ${d.currency.toUpperCase()}`;
          const on = d.until.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
          return {
            key: keyOf(d), email: d.email, name: d.name, template: what === 'started' ? ('premium-payment-failed' as const) : ('premium-payment-ended' as const),
            detail: what === 'started' ? `The renewal payment of ${amount} did not go through. Your paid Premium stays open until ${on}.` : `The renewal payment of ${amount} did not go through, and your paid Premium has ended.`,
          };
        });
      });
    }
  }

  /** "Premium is open", once per subscription. */
  private sendActivationEmails(accountId: bigint): Promise<void> {
    return this.tell(accountId, async (tx) => {
      const due = await tx.$queryRaw<{ id: bigint; email: string; name: string | null; amount: bigint; currency: string; interval: string; interval_count: number; ends: Date; cancel_at: Date | null }[]>`
        WITH claimed AS (
          UPDATE billing_subscriptions SET activation_email_at = now() WHERE account_id = ${accountId} AND activated_at IS NOT NULL AND activation_email_at IS NULL RETURNING id, account_id, price_id, current_period_end, cancel_at)
        SELECT c.id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name, p.unit_amount AS amount, p.currency, p.recurring_interval AS interval, p.interval_count, c.current_period_end AS ends, c.cancel_at
        FROM claimed c JOIN accounts a ON a.id = c.account_id JOIN billing_prices p ON p.id = c.price_id`;
      const paid = (d: (typeof due)[number]) => `${amountText(Number(d.amount), d.currency)} ${d.currency.toUpperCase()}`;
      await this.notifications.add(tx, due.map((d) => ({ accountId, kind: 'premium_active', key: `premium_active:${d.id}`, data: { gift: false, until: null, amount: paid(d) } })));
      return due.map((d) => {
        const every = d.interval_count === 1 ? `per ${d.interval}` : `every ${d.interval_count} ${d.interval}s`;
        const on = d.ends.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
        return { key: `premium_active:${d.id}`, template: 'premium-active' as const, email: d.email, name: d.name, detail: `${paid(d)} ${every}. ${d.cancel_at ? `It ends on ${on}.` : `It renews on ${on}, until you turn renewal off.`}` };
      });
    });
  }

  /**
   * For messages that never came: payment pages that should be over; subscriptions whose period has just ended (within minutes, then every
   * hour while the renewal is not settled), whose grace period has just ended, or that were not read for a day. It asks Stripe, always.
   */
  async reconcile(): Promise<number> {
    if (!this.stripe.key() || !(await this.ready())) return 0;
    const livemode = this.livemode();
    const pages = await this.prisma.$queryRaw<{ session: string }[]>`
      SELECT stripe_session_id AS session FROM billing_checkouts WHERE livemode = ${livemode} AND finished_at IS NULL
        AND COALESCE(checked_at, created_at) < now() - interval '10 minutes' ORDER BY COALESCE(checked_at, created_at) LIMIT 50`;
    const unsettled = (await hasDbChange(this.prisma, 'paymentProblems'))
      ? Prisma.sql`(access_phase = 'renewal_check' AND synced_at < now() - interval '1 hour') OR (access_phase = 'grace' AND grace_ended_email_at IS NULL AND (synced_at < now() - interval '1 hour' OR (grace_until < now() AND synced_at < grace_until)))`
      : Prisma.sql`false`;
    const subscriptions = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT stripe_id AS id FROM billing_subscriptions WHERE livemode = ${livemode} AND status = ANY(${OPEN_STATUSES}::text[])
        AND (synced_at < now() - interval '1 day' OR (current_period_end < now() AND (synced_at < current_period_end OR synced_at < now() - interval '1 hour')) OR ${unsettled}) ORDER BY synced_at LIMIT 50`;
    let done = 0;
    for (const work of [...pages.map((p) => () => this.confirmSession(p.session)), ...subscriptions.map((s) => () => this.syncSubscription(s.id))]) {
      try {
        await work();
        done++;
      } catch (e) {
        this.logger.warn(`Regular check: ${(e as Error).message}`);
      }
    }
    return done;
  }
}
