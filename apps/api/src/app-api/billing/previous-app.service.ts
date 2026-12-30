import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { recordAudit } from '../entitlements/billing-audit';
import { idOf } from './catalogue.rules';
import { StripeReader } from './stripe-reader';
import { StripeWriter } from './stripe-writer';
import { cancelHow, isOpen, OPEN_STATUSES, resumable, StripeInvoice, StripeSubscription } from './subscription.rules';
import { SubscriptionSyncService } from './subscription-sync.service';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
const CHECK_EVERY_MS = 3_600_000;
const day = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export interface OldRow { id: bigint; account_id: bigint; stripe_id: string | null; status: string; auto_renewal: boolean | null; end_date: Date | null; created_at: Date; customer: string | null; price: string | null }

/**
 * Subscriptions sold by the previous (Rails) app, in its own table. That app can still run next to this one, or be switched off: in both cases
 * the student keeps what was paid, sees the subscription and can switch its renewal off.
 *
 * What is written to the old row is what the previous app writes itself after a message of Stripe, and only that: whether it renews, and a
 * LATER end date, after Stripe confirmed that the period is paid. Never an earlier end, never another status, never accounts.payment_premium.
 */
@Injectable()
export class PreviousAppService {
  private readonly logger = new Logger('PreviousAppSubscriptions');
  private readonly checked = new Map<bigint, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly writer: StripeWriter,
    private readonly sync: SubscriptionSyncService,
    private readonly emails: NotificationEmailsService,
  ) {}

  /** The running one of this account, when it has no open subscription of this app. */
  async running(accountId: bigint, db: Db = this.prisma): Promise<OldRow | null> {
    const [row] = await db.$queryRaw<OldRow[]>`
      SELECT s.id, s.account_id, s.stripe_id, s.status, s.auto_renewal, s.end_date, s.created_at, a.stripe_id AS customer, p.stripe_price_id AS price
      FROM bx_block_stripe_integration_subscriptions s JOIN accounts a ON a.id = s.account_id LEFT JOIN bx_block_stripe_integration_plans p ON p.id = s.plan_id
      WHERE s.account_id = ${accountId} AND s.status = 'active' AND (s.end_date IS NULL OR s.end_date >= CURRENT_DATE)
        AND NOT EXISTS (SELECT 1 FROM billing_subscriptions n WHERE n.account_id = a.id AND n.livemode = ${this.sync.livemode()} AND n.status = ANY(${OPEN_STATUSES}::text[]))
      ORDER BY s.id DESC LIMIT 1`;
    return row ?? null;
  }

  /** Renewal off or on, asked by the student. In Stripe first; the paid time stays. */
  async setRenewal(accountId: bigint, on: boolean): Promise<void> {
    const changed = await this.sync.exclusive(accountId, async (tx) => {
      const row = await this.running(accountId, tx);
      if (!row) throw new AppError(404, 'NO_SUBSCRIPTION');
      const s = await this.read(row);
      // Not in this Stripe account and mode, or not this student's customer: nothing is changed.
      if (!s) throw new AppError(409, 'PREVIOUS_APP_SUBSCRIPTION');
      let did = false;
      if (on) {
        const can = resumable(s);
        if (can === 'no') throw new AppError(409, 'RESUME_NOT_POSSIBLE');
        if ((did = can === 'yes')) await this.writer.updateSubscription(s.id, { cancel_at_period_end: false }, randomUUID());
      } else {
        const how = cancelHow(s);
        if (how === 'at_period_end') await this.writer.updateSubscription(s.id, { cancel_at_period_end: true }, randomUUID());
        if (how === 'now') await this.writer.cancelSubscription(s.id);
        did = how !== 'already';
      }
      await this.record(tx, row, (await this.read(row)) ?? s);
      if (did) await recordAudit(tx, { actor: { type: 'student', id: accountId }, action: `previous_app.renewal_${on ? 'on' : 'off'}`, accountId, target: { type: 'previous_app_subscription', id: row.id } });
      return did ? row : null;
    });
    if (changed) await this.tell(accountId, on);
  }

  /** News from Stripe about a subscription that is not one of this app. */
  async syncByStripeId(subscriptionId: string): Promise<'processed' | 'ignored'> {
    const [row] = await this.prisma.$queryRaw<OldRow[]>`
      SELECT s.id, s.account_id, s.stripe_id, s.status, s.auto_renewal, s.end_date, s.created_at, a.stripe_id AS customer, NULL AS price
      FROM bx_block_stripe_integration_subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.stripe_id = ${subscriptionId} AND s.status = 'active' ORDER BY s.id DESC LIMIT 1`;
    if (!row) return 'ignored';
    return this.sync.exclusive(row.account_id, async (tx) => {
      const s = await this.read(row);
      if (!s) return 'ignored';
      await this.record(tx, row, s);
      return 'processed';
    });
  }

  async syncByInvoice(invoiceId: string): Promise<'processed' | 'ignored'> {
    const i = await this.stripe.get<StripeInvoice>(`invoices/${invoiceId}`);
    const id = i.parent?.type === 'subscription_details' ? idOf(i.parent.subscription_details?.subscription) : null;
    return id ? this.syncByStripeId(id) : 'ignored';
  }

  /** Renewals whose message never came here or to the previous app: asked around the end of the paid period, each at most once an hour. */
  async reconcile(): Promise<void> {
    if (!this.stripe.key() || !(await this.sync.ready())) return;
    const rows = await this.prisma.$queryRaw<{ id: bigint; stripe_id: string }[]>`
      SELECT id, stripe_id FROM bx_block_stripe_integration_subscriptions
      WHERE status = 'active' AND stripe_id LIKE 'sub\\_%' AND auto_renewal IS NOT FALSE AND end_date BETWEEN CURRENT_DATE - 40 AND CURRENT_DATE ORDER BY end_date DESC LIMIT 100`;
    for (const r of rows.filter((x) => Date.now() - (this.checked.get(x.id) ?? 0) >= CHECK_EVERY_MS)) {
      this.checked.set(r.id, Date.now());
      await this.syncByStripeId(r.stripe_id).catch((e: unknown) => this.logger.warn(`Subscription ${r.id} of the previous app: ${(e as Error).message}`));
    }
  }

  /** Read only. null: not in this Stripe account and mode, or of another customer than the account's. */
  async read(row: Pick<OldRow, 'stripe_id' | 'customer'>): Promise<StripeSubscription | null> {
    if (!row.stripe_id || !/^sub_\w+$/.test(row.stripe_id) || !this.stripe.key()) return null;
    const s = await this.stripe.find<StripeSubscription>('subscriptions', row.stripe_id, { expand: ['latest_invoice'] });
    return s && s.livemode === this.sync.livemode() && idOf(s.customer) === row.customer ? s : null;
  }

  private async record(tx: Tx, row: OldRow, s: StripeSubscription): Promise<void> {
    const invoice = s.latest_invoice && typeof s.latest_invoice === 'object' ? s.latest_invoice : null;
    const end = s.items.data[0]?.current_period_end;
    const paidUntil = s.status === 'active' && invoice?.status === 'paid' && end ? day(new Date(end * 1000)) : null;
    const renews = isOpen(s.status) && !s.cancel_at_period_end && s.cancel_at === null;
    const [now] = await tx.$queryRaw<{ end_date: Date | null; auto_renewal: boolean }[]>`
      UPDATE bx_block_stripe_integration_subscriptions SET auto_renewal = ${renews}, end_date = CASE WHEN end_date IS NULL THEN NULL ELSE GREATEST(end_date, ${paidUntil}::date) END, updated_at = (now() AT TIME ZONE 'UTC')
      WHERE id = ${row.id} AND (auto_renewal IS DISTINCT FROM ${renews} OR end_date < ${paidUntil}::date) RETURNING end_date, auto_renewal`;
    if (now) await recordAudit(tx, { actor: { type: 'stripe' }, action: 'previous_app.updated', accountId: row.account_id, target: { type: 'previous_app_subscription', id: row.id }, before: { endDate: row.end_date, renews: row.auto_renewal }, after: { endDate: now.end_date, renews: now.auto_renewal } });
  }

  private async tell(accountId: bigint, on: boolean): Promise<void> {
    try {
      const [a] = await this.prisma.$queryRaw<{ email: string; name: string | null; end_date: Date | null }[]>`
        SELECT a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name, s.end_date
        FROM accounts a JOIN bx_block_stripe_integration_subscriptions s ON s.account_id = a.id WHERE a.id = ${accountId} ORDER BY s.id DESC LIMIT 1`;
      const until = a.end_date?.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
      const detail = on ? `It renews${until ? ` on ${until}` : ''}. Nothing was charged today.` : `What you paid for stays yours${until ? ` until ${until}` : ''}. Nothing more will be charged.`;
      await this.emails.deliver({ template: on ? 'premium-renewal-on' : 'premium-renewal-off', accountId, to: a.email, values: { name: a.name?.trim() || 'there', detail } });
    } catch (e) {
      this.logger.error(`Renewal email for account ${accountId}: ${(e as Error).message}`);
    }
  }
}
