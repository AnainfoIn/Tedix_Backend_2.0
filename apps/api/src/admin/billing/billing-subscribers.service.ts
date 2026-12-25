import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { baseError, throwIfErrors } from '../../common/validation-error';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { amountText } from '../../app-api/billing/catalogue.rules';
import { SubscriptionSyncService } from '../../app-api/billing/subscription-sync.service';
import { SubscriptionManageService } from '../../app-api/billing/subscription-manage.service';
import { DEFAULT_GRACE_DAYS, disputeStage, isOpen, MAX_GRACE_DAYS, OPEN_STATUSES, Review, REVIEW, stateOf } from '../../app-api/billing/subscription.rules';
import { StripeEventsService } from '../../app-api/billing/stripe-events.service';
import { StripeReadError } from '../../app-api/billing/stripe-reader';
import { recordAudit } from '../../app-api/entitlements/billing-audit';
import { BillingPremiumService } from './billing-premium.service';

const PER_PAGE = 50;
/** The filter of the page, as subscription.rules.ts says it (stateOf). */
const STATE_SQL: Record<string, Prisma.Sql> = {
  active: Prisma.sql`(s.status = 'active' AND s.cancel_at IS NULL AND s.activated_at IS NOT NULL)`,
  cancelling: Prisma.sql`(s.status = 'active' AND s.cancel_at IS NOT NULL)`,
  payment_problem: Prisma.sql`s.status IN ('past_due', 'unpaid', 'paused')`,
  ended: Prisma.sql`s.status IN ('canceled', 'incomplete_expired')`,
};

/** Admin > Subscriptions: who bought what (read-only) and the list of test accounts (db change 032). */
@Injectable()
export class BillingSubscribersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SubscriptionSyncService,
    private readonly manage: SubscriptionManageService,
    private readonly premium: BillingPremiumService,
    private readonly events: StripeEventsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async subscribers(query: { page?: string; view?: string; search?: string; state?: string; id?: bigint }) {
    if (!(await this.sync.ready())) return { ready: false, failedMessages: 0, total: 0, needsAttention: 0, page: 1, perPage: PER_PAGE, items: [] };
    const page = Math.max(1, Math.min(100_000, Number.parseInt(query.page ?? '1', 10) || 1));
    const review = query.view === 'review';
    const livemode = this.sync.livemode();
    const full = await this.sync.disputesReady();
    // A blocked account that will be charged again: nobody can switch that off but an admin. With an end day the block may be over before.
    const attention = full
      ? Prisma.sql`(s.review_reason IS NOT NULL OR s.renewal_off_requested_at IS NOT NULL OR EXISTS (SELECT 1 FROM billing_disputes d WHERE d.subscription_id = s.id AND d.status NOT IN ('won', 'lost', 'warning_closed'))
          OR (s.status = ANY(${OPEN_STATUSES}::text[]) AND s.status <> 'incomplete' AND s.cancel_at IS NULL AND (a.status = 1 OR a.is_blacklisted IS TRUE)))`
      : Prisma.sql`s.review_reason IS NOT NULL`;
    const raw = (query.search ?? '').trim().slice(0, 100);
    const text = raw.replace(/[\\%_]/g, '\\$&');
    const state = Object.hasOwn(STATE_SQL, query.state ?? '') ? STATE_SQL[query.state!] : Prisma.sql`true`;
    const found = query.id
      ? Prisma.sql`s.id = ${query.id}`
      : Prisma.sql`${state} AND (${text} = '' OR a.email ILIKE ${`%${text}%`} OR s.stripe_id = ${raw} OR a.id::text = ${text} OR EXISTS (SELECT 1 FROM bx_block_profile_profiles p WHERE p.account_id = a.id AND p.user_name ILIKE ${`%${text}%`}))`;
    const more = full
      ? Prisma.sql`(s.renewal_off_requested_at IS NOT NULL) AS off_pending, (SELECT to_jsonb(d) FROM billing_disputes d WHERE d.subscription_id = s.id ORDER BY d.id DESC LIMIT 1) AS dispute`
      : Prisma.sql`false AS off_pending, NULL::jsonb AS dispute`;
    const [items, [counts]] = await Promise.all([
      this.prisma.$queryRaw<{ id: bigint; account_id: bigint; email: string; user_name: string | null; stripe_id: string; status: string; cancel_at: Date | null; review_reason: Review | null; activated_at: Date | null; started_at: Date | null; current_period_end: Date | null; ended_at: Date | null; product: string | null; unit_amount: bigint | null; currency: string | null; recurring_interval: string | null; interval_count: number | null; paid: bigint | null; invoices: bigint; access_phase: string | null; grace_until: Date | null; blocked: boolean; off_pending: boolean; dispute: { status: string; reason: string | null; amount: number; currency: string; respond_by: string | null } | null }[]>`
        SELECT ${more}, (a.status = 1 OR a.is_blacklisted IS TRUE OR a.suspend_until >= (now() AT TIME ZONE 'Asia/Kolkata')::date) IS TRUE AS blocked,
               to_jsonb(s) ->> 'access_phase' AS access_phase, (to_jsonb(s) ->> 'grace_until')::timestamptz AS grace_until, s.id, s.account_id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name, s.stripe_id, s.status, s.cancel_at, s.review_reason, s.activated_at, s.started_at,
               s.current_period_end, s.ended_at, b.name AS product, p.unit_amount, p.currency, p.recurring_interval, p.interval_count,
               (SELECT SUM(amount_paid)::bigint FROM billing_invoices WHERE subscription_id = s.id) AS paid, (SELECT COUNT(*) FROM billing_invoices WHERE subscription_id = s.id AND status = 'paid') AS invoices
        FROM billing_subscriptions s JOIN accounts a ON a.id = s.account_id LEFT JOIN billing_prices p ON p.id = s.price_id LEFT JOIN billing_products b ON b.id = p.product_id
        WHERE s.livemode = ${livemode} AND (NOT ${review} OR ${attention}) AND ${found} ORDER BY s.id DESC LIMIT ${PER_PAGE} OFFSET ${(page - 1) * PER_PAGE}`,
      this.prisma.$queryRaw<{ total: bigint; review: bigint; failed: bigint }[]>`SELECT (SELECT COUNT(*) FROM billing_events WHERE status = 'failed' AND livemode = ${livemode}) AS failed, COUNT(*) FILTER (WHERE (NOT ${review} OR ${attention}) AND ${found}) AS total, COUNT(*) FILTER (WHERE ${attention}) AS review FROM billing_subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.livemode = ${livemode}`,
    ]);
    return {
      ready: true, failedMessages: Number(counts.failed), total: Number(counts.total), needsAttention: Number(counts.review), page, perPage: PER_PAGE,
      items: items.map((r) => ({
        id: Number(r.id), accountId: Number(r.account_id), email: r.email, userName: r.user_name, stripeId: r.stripe_id, state: stateOf(r), stripeStatus: r.status, startedAt: r.started_at, periodEnd: r.current_period_end, cancelAt: r.cancel_at,
        endedAt: r.ended_at, graceUntil: r.grace_until,
        accountBlocked: r.blocked, renewalOffPending: r.off_pending, canTurnOff: full && isOpen(r.status) && r.status !== 'incomplete' && !r.cancel_at && !r.off_pending,
        dispute: r.dispute ? { stage: disputeStage(r.dispute.status), reason: r.dispute.reason, amount: amountText(r.dispute.amount, r.dispute.currency), currency: r.dispute.currency.toUpperCase(), respondBy: r.dispute.respond_by } : null,
        review: r.review_reason ? { code: r.review_reason, text: REVIEW[r.review_reason] ?? r.review_reason } : null,
        plan: r.product && r.currency ? { name: r.product, amount: amountText(Number(r.unit_amount), r.currency), currency: r.currency.toUpperCase(), interval: r.recurring_interval, intervalCount: r.interval_count } : null,
        paid: r.currency ? amountText(Number(r.paid ?? 0), r.currency) : null, paidInvoices: Number(r.invoices),
      })),
    };
  }

  /** One subscriber: the subscription, its invoices and disputes, every source of Premium, the price questions and what happened. */
  async subscriber(id: bigint) {
    await this.assertReady();
    const list = await this.subscribers({ id });
    const item = (list as { items: { id: number; accountId: number }[] }).items[0];
    if (!item) throw new NotFoundException('Subscription not found');
    const accountId = BigInt(item.accountId);
    const [full, asked] = [await this.sync.disputesReady(), await this.sync.priceChangesReady()];
    const [invoices, disputes, questions, history, others, entitlement] = await Promise.all([
      this.prisma.$queryRaw<{ id: bigint; number: string | null; stripe_id: string; status: string; currency: string; total: bigint; billing_reason: string | null; stripe_created_at: Date; paid_at: Date | null }[]>`
        SELECT id, number, stripe_id, status, currency, total, billing_reason, stripe_created_at, paid_at FROM billing_invoices WHERE subscription_id = ${id} ORDER BY stripe_created_at DESC, id DESC LIMIT 50`,
      full ? this.prisma.$queryRaw<{ stripe_id: string; status: string; reason: string | null; amount: bigint; currency: string; respond_by: Date | null; opened_at: Date }[]>`
        SELECT stripe_id, status, reason, amount, currency, respond_by, opened_at FROM billing_disputes WHERE subscription_id = ${id} ORDER BY id DESC` : [],
      asked ? this.sync.priceAnswers(this.prisma, id) : [],
      this.premium.history({ accountId, page: 1 }),
      this.prisma.$queryRaw<{ id: bigint; status: string }[]>`SELECT id, status FROM billing_subscriptions WHERE account_id = ${accountId} AND id <> ${id} AND livemode = ${this.sync.livemode()} ORDER BY id DESC LIMIT 20`,
      this.premium.ofAccount(accountId),
    ]);
    return {
      subscription: item,
      invoices: invoices.map((i) => ({ id: Number(i.id), number: i.number, stripeId: i.stripe_id, status: i.status, amount: amountText(Number(i.total), i.currency), currency: i.currency.toUpperCase(), renewal: i.billing_reason === 'subscription_cycle', date: i.stripe_created_at, paidAt: i.paid_at })),
      disputes: disputes.map((d) => ({ stripeId: d.stripe_id, stage: disputeStage(d.status), reason: d.reason, amount: amountText(Number(d.amount), d.currency), currency: d.currency.toUpperCase(), respondBy: d.respond_by, openedAt: d.opened_at })),
      priceQuestions: questions.map((r) => ({ id: Number(r.id), status: r.status, currentAmount: amountText(Number(r.old_amount), r.currency), newAmount: amountText(Number(r.new_amount), r.currency), currency: r.currency.toUpperCase(), renewalAt: r.effective_at })),
      premium: entitlement,
      otherSubscriptions: others.map((o) => ({ id: Number(o.id), status: o.status })),
      history: history.items,
    };
  }

  /** Reads this subscription from Stripe now, as a message about it would. */
  async readNow(id: bigint) {
    const s = await this.one(id);
    try {
      await this.sync.syncSubscription(s.stripe_id);
    } catch (e) {
      if (e instanceof StripeReadError) baseError(e.message);
      throw e;
    }
    return this.subscriber(id);
  }

  /** The admin decided which of two subscriptions stays: this one is no longer marked. */
  async markChecked(adminId: bigint, id: bigint) {
    const s = await this.one(id);
    await this.prisma.$transaction(async (tx) => {
      if (!(await tx.$executeRaw`UPDATE billing_subscriptions SET review_reason = NULL, updated_at = now() WHERE id = ${id} AND review_reason = 'duplicate'`)) throw new ConflictException('Only a second subscription can be marked as checked. Anything else has to be put right first.');
      await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'subscription.checked', accountId: s.account_id, target: { type: 'billing_subscription', id }, before: { review: 'duplicate' }, after: { review: null } });
    });
    return this.subscriber(id);
  }

  /** Messages of Stripe that failed every time: handled again now. */
  async retryMessages(adminId: bigint) {
    await this.assertReady();
    const n = await this.prisma.$executeRaw`UPDATE billing_events SET status = 'received', attempts = 0, last_error = NULL WHERE status = 'failed' AND livemode = ${this.sync.livemode()}`;
    if (n) await this.prisma.$transaction((tx) => recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'messages.retried', target: { type: 'billing_events', id: 'failed' }, after: { count: n } }));
    await this.events.work();
    const [left] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM billing_events WHERE status IN ('failed', 'received') AND livemode = ${this.sync.livemode()}`;
    return { retried: n, left: Number(left.n) };
  }

  private async one(id: bigint): Promise<{ account_id: bigint; stripe_id: string }> {
    await this.assertReady();
    const [s] = await this.prisma.$queryRaw<{ account_id: bigint; stripe_id: string }[]>`SELECT account_id, stripe_id FROM billing_subscriptions WHERE id = ${id} AND livemode = ${this.sync.livemode()}`;
    if (!s) throw new NotFoundException('Subscription not found');
    return s;
  }

  /** For a student who cannot do it: every renewal of the account goes off, the paid period stays. */
  async turnRenewalOff(adminId: bigint, subscriptionId: bigint, only = false) {
    if (!(await this.sync.disputesReady())) throw new ServiceUnavailableException('Database change 034 is not applied yet (docs/DB_CHANGES.md)');
    const [s] = await this.prisma.$queryRaw<{ account_id: bigint; status: string; cancel_at: Date | null }[]>`SELECT account_id, status, cancel_at FROM billing_subscriptions WHERE id = ${subscriptionId} AND livemode = ${this.sync.livemode()}`;
    if (!s) throw new NotFoundException('Subscription not found');
    if (!isOpen(s.status) || s.status === 'incomplete' || s.cancel_at) throw new ConflictException('This subscription does not renew');
    if (only) {
      try {
        await this.manage.turnOffOne(s.account_id, adminId, subscriptionId);
      } catch (e) {
        if (e instanceof StripeReadError) baseError(e.message);
        throw e;
      }
      return { done: true };
    }
    await this.prisma.$transaction((tx) => this.manage.requestOff(tx, s.account_id, adminId, 'admin'));
    return { done: await this.manage.performRequested(s.account_id) };
  }

  async settings() {
    const ready = await this.sync.settingsReady();
    const [s] = ready ? await this.prisma.$queryRaw<{ grace_days: number; updated_at: Date; by: string | null }[]>`SELECT s.grace_days, s.updated_at, u.email AS by FROM billing_settings s LEFT JOIN admin_users u ON u.id = s.updated_by` : [];
    return { ready, graceDays: s?.grace_days ?? DEFAULT_GRACE_DAYS, maxGraceDays: MAX_GRACE_DAYS, updatedAt: s?.by ? s.updated_at : null, updatedBy: s?.by ?? null, buyingEnabled: this.env.billing.checkoutEnabled };
  }

  /** For grace periods that start from now on. One that runs keeps the date the student was told. */
  async saveSettings(adminId: bigint, body: Record<string, unknown>) {
    if (!(await this.sync.settingsReady())) throw new ServiceUnavailableException('Database change 033 is not applied yet (docs/DB_CHANGES.md)');
    const days = body.graceDays;
    throwIfErrors({ graceDays: typeof days === 'number' && Number.isInteger(days) && days >= 0 && days <= MAX_GRACE_DAYS ? [] : [`Enter a whole number of days, 0 to ${MAX_GRACE_DAYS}`] });
    await this.prisma.$transaction(async (tx) => {
      const [before] = await tx.$queryRaw<{ grace_days: number }[]>`SELECT grace_days FROM billing_settings FOR UPDATE`;
      if (before.grace_days === days) return;
      await tx.$executeRaw`UPDATE billing_settings SET grace_days = ${days as number}, updated_by = ${adminId}, updated_at = now()`;
      await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'settings.changed', target: { type: 'billing_settings', id: 1n }, before: { graceDays: before.grace_days }, after: { graceDays: days } });
    });
    return this.settings();
  }

  async testAccounts() {
    if (!(await this.sync.ready())) return { ready: false, items: [] };
    const rows = await this.prisma.$queryRaw<{ id: bigint; account_id: bigint; email: string; user_name: string | null; added_at: Date; added_by: string | null; subscribed: boolean }[]>`
      SELECT t.id, t.account_id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name, t.added_at, u.email AS added_by,
             EXISTS (SELECT 1 FROM billing_subscriptions s JOIN billing_prices p ON p.id = s.price_id WHERE s.account_id = a.id AND s.status = ANY(${OPEN_STATUSES}::text[]) AND p.audience = 'test_accounts') AS subscribed
      FROM billing_test_accounts t JOIN accounts a ON a.id = t.account_id LEFT JOIN admin_users u ON u.id = t.added_by WHERE t.removed_at IS NULL ORDER BY t.id DESC`;
    return { ready: true, items: rows.map((r) => ({ accountId: Number(r.account_id), email: r.email, userName: r.user_name, addedAt: r.added_at, addedBy: r.added_by, hasTestSubscription: r.subscribed })) };
  }

  /** By the exact email or user name of one app account. */
  async addTestAccount(adminId: bigint, body: Record<string, unknown>) {
    await this.assertReady();
    const who = typeof body.account === 'string' ? body.account.trim() : '';
    throwIfErrors({ account: who && who.length <= 255 ? [] : ['Enter the email or user name of an app account'] });
    const found = await this.prisma.$queryRaw<{ id: bigint; status: number | null; guest: boolean }[]>`
      SELECT DISTINCT a.id, a.status, a.email ILIKE '%@guest.invalid' AS guest FROM accounts a LEFT JOIN bx_block_profile_profiles p ON p.account_id = a.id WHERE lower(a.email) = lower(${who}) OR lower(p.user_name) = lower(${who}) LIMIT 2`;
    const [account] = found;
    throwIfErrors({ account: !account || account.status === 2 || account.guest ? ['No app account has this email or user name'] : found.length > 1 ? ['Several accounts match: use the email'] : [] });
    await this.prisma.$transaction(async (tx) => {
      const added = await tx.$executeRaw`INSERT INTO billing_test_accounts (account_id, added_by) VALUES (${account.id}, ${adminId}) ON CONFLICT DO NOTHING`;
      if (!added) throw new ConflictException('This account is already on the list');
      await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'test_account.added', accountId: account.id, target: { type: 'account', id: account.id } });
    });
    return this.testAccounts();
  }

  /** It no longer sees the prices for test accounts. A subscription it already has goes on until it ends. */
  async removeTestAccount(adminId: bigint, accountId: bigint) {
    await this.assertReady();
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.$executeRaw`UPDATE billing_test_accounts SET removed_at = now(), removed_by = ${adminId} WHERE account_id = ${accountId} AND removed_at IS NULL`;
      if (!removed) throw new NotFoundException('This account is not on the list');
      await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'test_account.removed', accountId, target: { type: 'account', id: accountId } });
    });
    return this.testAccounts();
  }

  private async assertReady(): Promise<void> {
    if (!(await this.sync.ready())) throw new ServiceUnavailableException('Database change 032 is not applied yet (docs/DB_CHANGES.md)');
  }
}
