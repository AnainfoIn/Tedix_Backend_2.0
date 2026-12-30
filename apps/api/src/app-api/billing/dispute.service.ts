import { Injectable, Logger } from '@nestjs/common';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { PrismaService } from '../../prisma/prisma.service';
import { recordAudit } from '../entitlements/billing-audit';
import { amountText, idOf } from './catalogue.rules';
import { disputeStage, StripeDispute, StripeInvoice, takesPaymentBack } from './subscription.rules';
import { StripeReader } from './stripe-reader';
import { SubscriptionManageService } from './subscription-manage.service';
import { SubscriptionSyncService } from './subscription-sync.service';

const LIST_EVERY_MS = 6 * 3_600_000;
/** How far back missed disputes are looked for. */
const LIST_DAYS = 30;

/**
 * Bank disputes (docs.stripe.com/disputes/how-disputes-work). Stripe is only read about them: answering a dispute stays in Stripe.
 * - A question of the bank (warning_*): shown to the admins, nothing else. No money moved.
 * - A dispute: renewal goes off, once, because Stripe would go on charging a card whose owner disputes it. Paid Premium stays while the bank decides.
 * - Lost: the payment was taken back, so the Premium of exactly that payment ends (SubscriptionSyncService), and the subscription with it.
 * - Won, also late: the payment counts again. Renewal stays off until the student switches it on.
 */
@Injectable()
export class DisputeService {
  private readonly logger = new Logger('StripeDisputes');
  private listedAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly sync: SubscriptionSyncService,
    private readonly manage: SubscriptionManageService,
    private readonly emails: NotificationEmailsService,
  ) {}

  /** Reads one dispute from Stripe and does what follows from it. The message about it says only which one. */
  async syncDispute(disputeId: string): Promise<'processed' | 'ignored'> {
    if (!(await this.sync.disputesReady())) return 'ignored';
    const first = await this.stripe.get<StripeDispute>(`disputes/${disputeId}`);
    if (first.livemode !== this.sync.livemode()) return 'ignored';
    const paid = await this.invoiceOf(first);
    if (!paid) return 'ignored';

    const told = await this.sync.exclusive(paid.accountId, async (tx) => {
      const d = await this.stripe.get<StripeDispute>(`disputes/${disputeId}`);
      const saved = await this.sync.save(tx, paid.subscriptionId, { type: 'stripe' });
      if (saved.result === 'ignored') return null;
      // Often an older invoice than the latest one, which save() keeps.
      await this.sync.saveInvoice(tx, saved.id, paid.invoice);
      const [before] = await tx.$queryRaw<{ status: string; renewal_off_at: Date | null }[]>`SELECT status, renewal_off_at FROM billing_disputes WHERE stripe_id = ${d.id} FOR UPDATE`;
      const [row] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO billing_disputes (subscription_id, invoice_id, livemode, stripe_id, status, reason, currency, amount, respond_by, opened_at)
        SELECT ${saved.id}, i.id, ${d.livemode}, ${d.id}, ${d.status}, ${d.reason?.slice(0, 60) ?? null}, ${d.currency}, ${d.amount}::bigint, ${d.evidence_details?.due_by ? new Date(d.evidence_details.due_by * 1000) : null}, ${new Date(d.created * 1000)}
        FROM billing_invoices i WHERE i.stripe_id = ${paid.invoice.id}
        ON CONFLICT (stripe_id) DO UPDATE SET status = EXCLUDED.status, reason = EXCLUDED.reason, amount = EXCLUDED.amount, currency = EXCLUDED.currency, respond_by = EXCLUDED.respond_by, synced_at = now(), updated_at = now()
        RETURNING id`;
      if (before?.status !== d.status) {
        await recordAudit(tx, { actor: { type: 'stripe' }, action: 'dispute.changed', accountId: paid.accountId, target: { type: 'billing_dispute', id: row.id }, before: before ? { status: before.status } : null, after: { status: d.status, amount: d.amount, currency: d.currency, reason: d.reason } });
      }
      const stage = disputeStage(d.status);
      const takenBack = takesPaymentBack(d, paid.invoice);
      // Again with the dispute known: a payment taken back closes Premium, a won one opens it.
      const now = await this.sync.save(tx, paid.subscriptionId, { type: 'stripe' });
      let off = null;
      if (stage !== 'question' && stage !== 'won' && !before?.renewal_off_at) {
        // Only this subscription's payment was taken back: end it. Otherwise the paid period stays and only the renewal goes.
        off = await this.manage.turnOff(tx, paid.accountId, { type: 'system' }, takenBack && now.result === 'saved' && now.takenBack ? paid.subscriptionId : null);
        await tx.$executeRaw`UPDATE billing_disputes SET renewal_off_at = now() WHERE id = ${row.id}`;
      } else if (takenBack && now.result === 'saved' && now.takenBack) {
        await this.manage.turnOff(tx, paid.accountId, { type: 'system' }, paid.subscriptionId);
      }
      const ended = takenBack && now.result === 'saved' && now.takenBack ? await tx.$executeRaw`UPDATE billing_disputes SET lost_email_at = now() WHERE id = ${row.id} AND lost_email_at IS NULL` : 0;
      return ended ? ('ended' as const) : off === 'renewal_off' ? ('off' as const) : null;
    });
    if (told === 'off') await this.manage.tell(paid.accountId, 'renewal_off', 'A payment for your Premium is being disputed with the bank, so renewal was turned off.');
    if (told === 'ended') await this.tellEnded(paid.accountId, paid.invoice);
    return 'processed';
  }

  /**
   * For messages that never came: the open disputes once a day, and every six hours the ones Stripe has from the last 30 days.
   */
  async reconcile(): Promise<void> {
    if (!this.stripe.key() || !(await this.sync.disputesReady())) return;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT stripe_id AS id FROM billing_disputes WHERE livemode = ${this.sync.livemode()} AND status NOT IN ('won', 'lost', 'warning_closed', 'prevented') AND synced_at < now() - interval '1 day' ORDER BY synced_at LIMIT 50`;
    const ids = new Set(rows.map((r) => r.id));
    if (Date.now() - this.listedAt >= LIST_EVERY_MS && (await this.anySubscription())) {
      const listed = await this.stripe.list<StripeDispute>('disputes', { 'created[gte]': Math.floor(Date.now() / 1000) - LIST_DAYS * 86_400 });
      const known = await this.prisma.$queryRaw<{ id: string; status: string }[]>`SELECT stripe_id AS id, status FROM billing_disputes WHERE stripe_id = ANY(${listed.map((d) => d.id)}::text[])`;
      for (const d of listed) if (known.find((k) => k.id === d.id)?.status !== d.status) ids.add(d.id);
      this.listedAt = Date.now();
    }
    for (const id of ids) await this.syncDispute(id).catch((e: unknown) => this.logger.warn(`Dispute not handled yet: ${(e as Error).message}`));
  }

  private async anySubscription(): Promise<boolean> {
    return (await this.prisma.$queryRaw<unknown[]>`SELECT 1 FROM billing_subscriptions WHERE livemode = ${this.sync.livemode()} LIMIT 1`).length > 0;
  }

  /** The way Stripe describes: the payment, its invoice, the invoice's subscription (docs.stripe.com/billing/subscriptions/webhooks). null: not a payment of ours. */
  private async invoiceOf(d: StripeDispute): Promise<{ accountId: bigint; subscriptionId: string; invoice: StripeInvoice } | null> {
    const payment = idOf(d.payment_intent) ?? idOf((await this.stripe.get<{ payment_intent: string | { id: string } | null }>(`charges/${idOf(d.charge)}`)).payment_intent);
    if (!payment) return null;
    const payments = await this.stripe.list<{ id: string; invoice: string | { id: string } }>('invoice_payments', { 'payment[type]': 'payment_intent', 'payment[payment_intent]': payment, status: 'paid' });
    for (const p of payments) {
      const invoice = await this.stripe.get<StripeInvoice>(`invoices/${idOf(p.invoice)}`);
      const subscriptionId = invoice.parent?.type === 'subscription_details' ? idOf(invoice.parent.subscription_details?.subscription) : null;
      const accountId = subscriptionId && (await this.sync.ownerOf(subscriptionId));
      if (subscriptionId && accountId) return { accountId, subscriptionId, invoice };
    }
    return null;
  }

  private async tellEnded(accountId: bigint, invoice: StripeInvoice): Promise<void> {
    try {
      const [a] = await this.prisma.$queryRaw<{ email: string; name: string | null }[]>`SELECT email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name FROM accounts a WHERE id = ${accountId} AND status IS DISTINCT FROM 2`;
      if (!a) return;
      const detail = `The bank returned the payment of ${amountText(invoice.total, invoice.currency)} ${invoice.currency.toUpperCase()}, so the paid Premium of that payment has ended. Nothing more will be charged.`;
      if (!(await this.emails.deliver({ key: `dispute_ended:${invoice.id}`, template: 'premium-dispute-ended', accountId, to: a.email, values: { name: a.name?.trim() || 'there', detail } }))) this.logger.warn(`Dispute email for account ${accountId} not sent`);
    } catch (e) {
      this.logger.error(`Dispute email for account ${accountId}: ${(e as Error).message}`);
    }
  }
}
