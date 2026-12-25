import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { throwIfErrors } from '../../common/validation-error';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { amountText } from '../../app-api/billing/catalogue.rules';
import { SubscriptionSyncService } from '../../app-api/billing/subscription-sync.service';
import { DEFAULT_GRACE_DAYS, MAX_GRACE_DAYS, OPEN_STATUSES, Review, REVIEW, stateOf } from '../../app-api/billing/subscription.rules';
import { recordAudit } from '../../app-api/entitlements/billing-audit';

const PER_PAGE = 50;

/** Admin > Subscriptions: who bought what (read-only) and the list of test accounts (db change 032). */
@Injectable()
export class BillingSubscribersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SubscriptionSyncService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async subscribers(query: { page?: string; view?: string }) {
    if (!(await this.sync.ready())) return { ready: false, total: 0, needsAttention: 0, page: 1, perPage: PER_PAGE, items: [] };
    const page = Math.max(1, Math.min(100_000, Number.parseInt(query.page ?? '1', 10) || 1));
    const review = query.view === 'review';
    const livemode = this.sync.livemode();
    const [items, [counts]] = await Promise.all([
      this.prisma.$queryRaw<{ id: bigint; account_id: bigint; email: string; user_name: string | null; stripe_id: string; status: string; cancel_at: Date | null; review_reason: Review | null; activated_at: Date | null; started_at: Date | null; current_period_end: Date | null; ended_at: Date | null; product: string | null; unit_amount: bigint | null; currency: string | null; recurring_interval: string | null; interval_count: number | null; paid: bigint | null; invoices: bigint; access_phase: string | null; grace_until: Date | null }[]>`
        SELECT to_jsonb(s) ->> 'access_phase' AS access_phase, (to_jsonb(s) ->> 'grace_until')::timestamptz AS grace_until, s.id, s.account_id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name, s.stripe_id, s.status, s.cancel_at, s.review_reason, s.activated_at, s.started_at,
               s.current_period_end, s.ended_at, b.name AS product, p.unit_amount, p.currency, p.recurring_interval, p.interval_count,
               (SELECT SUM(amount_paid)::bigint FROM billing_invoices WHERE subscription_id = s.id) AS paid, (SELECT COUNT(*) FROM billing_invoices WHERE subscription_id = s.id AND status = 'paid') AS invoices
        FROM billing_subscriptions s JOIN accounts a ON a.id = s.account_id LEFT JOIN billing_prices p ON p.id = s.price_id LEFT JOIN billing_products b ON b.id = p.product_id
        WHERE s.livemode = ${livemode} AND (NOT ${review} OR s.review_reason IS NOT NULL) ORDER BY s.id DESC LIMIT ${PER_PAGE} OFFSET ${(page - 1) * PER_PAGE}`,
      this.prisma.$queryRaw<{ total: bigint; review: bigint }[]>`SELECT COUNT(*) FILTER (WHERE NOT ${review} OR review_reason IS NOT NULL) AS total, COUNT(*) FILTER (WHERE review_reason IS NOT NULL) AS review FROM billing_subscriptions WHERE livemode = ${livemode}`,
    ]);
    return {
      ready: true, total: Number(counts.total), needsAttention: Number(counts.review), page, perPage: PER_PAGE,
      items: items.map((r) => ({
        id: Number(r.id), accountId: Number(r.account_id), email: r.email, userName: r.user_name, stripeId: r.stripe_id, state: stateOf(r), stripeStatus: r.status, startedAt: r.started_at, periodEnd: r.current_period_end, cancelAt: r.cancel_at,
        endedAt: r.ended_at, graceUntil: r.grace_until, review: r.review_reason ? { code: r.review_reason, text: REVIEW[r.review_reason] ?? r.review_reason } : null,
        plan: r.product && r.currency ? { name: r.product, amount: amountText(Number(r.unit_amount), r.currency), currency: r.currency.toUpperCase(), interval: r.recurring_interval, intervalCount: r.interval_count } : null,
        paid: r.currency ? amountText(Number(r.paid ?? 0), r.currency) : null, paidInvoices: Number(r.invoices),
      })),
    };
  }

  async settings() {
    const ready = await this.sync.readyToSell();
    const [s] = ready ? await this.prisma.$queryRaw<{ grace_days: number; updated_at: Date; by: string | null }[]>`SELECT s.grace_days, s.updated_at, u.email AS by FROM billing_settings s LEFT JOIN admin_users u ON u.id = s.updated_by` : [];
    return { ready, graceDays: s?.grace_days ?? DEFAULT_GRACE_DAYS, maxGraceDays: MAX_GRACE_DAYS, updatedAt: s?.by ? s.updated_at : null, updatedBy: s?.by ?? null, buyingEnabled: this.env.billing.checkoutEnabled };
  }

  /** For grace periods that start from now on. One that runs keeps the date the student was told. */
  async saveSettings(adminId: bigint, body: Record<string, unknown>) {
    if (!(await this.sync.readyToSell())) throw new ServiceUnavailableException('Database change 033 is not applied yet (docs/DB_CHANGES.md)');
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
