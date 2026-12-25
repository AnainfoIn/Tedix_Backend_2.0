import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { AuditActor } from '../entitlements/billing-audit';
import { amountText, idOf } from './catalogue.rules';
import { CheckoutService, stripeCall } from './checkout.service';
import { StripeReader, StripeReadError } from './stripe-reader';
import { StripeWriter } from './stripe-writer';
import { cancelHow, cardOf, checkoutLocale, isOpen, OPEN_STATUSES, resumable, StripeCheckoutSession, StripeInvoice, StripePaymentMethod, StripeSubscription } from './subscription.rules';
import { SubscriptionSyncService } from './subscription-sync.service';

type Tx = Prisma.TransactionClient;
const PAGE_MINUTES = 60;
/** How far back a finished card page is looked for when the student comes back before Stripe's message. */
const CARD_PAGE_HOURS = 24;

interface OpenRow { id: bigint; stripe_id: string; status: string; price_id: bigint | null; audience: string | null; listed: boolean }
type SetupSession = StripeCheckoutSession & { metadata: Record<string, string> | null; setup_intent: { status: string; payment_method: StripePaymentMethod | null } | string | null };
type Changed = 'renewal_off' | 'renewal_on' | 'ended' | null;

/**
 * Living with a subscription: renewal off and on, the card, the invoices. The student never sends a subscription, customer or card: what is
 * changed is found from the sign-in. Stripe is changed first, then read again and saved (SubscriptionSyncService), so Tedix never says
 * something Stripe does not.
 */
@Injectable()
export class SubscriptionManageService {
  private readonly logger = new Logger('StripeSubscriptions');

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly writer: StripeWriter,
    private readonly sync: SubscriptionSyncService,
    private readonly checkout: CheckoutService,
    private readonly rate: RateLimiterService,
    private readonly mail: MailService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ------------------------------------------------------------------ renewal

  /**
   * Renewal off. The period already paid stays, to its last second. When the current period is not paid (a renewal refused, or not charged
   * yet) it ends now instead: "at the end of the period" would let Stripe charge the whole new period first.
   * Every open subscription of the student: after this nothing is charged any more, also when there were two by mistake.
   */
  async cancel(accountId: bigint) {
    await this.ready();
    this.rate.hit([[RATE_RULES.subscriptionPerAccount, String(accountId)]]);
    const actor: AuditActor = { type: 'student', id: accountId };
    const changed = await stripeCall(() =>
      this.sync.exclusive(accountId, async (tx): Promise<Changed> => {
        const open = await this.open(tx, accountId);
        let result: Changed = null;
        for (const row of open) {
          const s = await this.read(row.stripe_id);
          const how = cancelHow(s);
          if (how === 'at_period_end') await this.writer.updateSubscription(s.id, { cancel_at_period_end: true }, randomUUID());
          if (how === 'now') await this.writer.cancelSubscription(s.id);
          const saved = await this.sync.save(tx, s.id, actor);
          if (how === 'at_period_end') result = 'renewal_off';
          else if (how === 'now' && saved.result === 'saved' && !isOpen(saved.status)) result ??= 'ended';
        }
        return result;
      }),
    );
    if (changed) await this.tell(accountId, changed);
    return this.checkout.subscription(accountId);
  }

  /** Renewal on again, at the price the student already has. Nothing is charged now. Only before the paid period ends. */
  async resume(accountId: bigint) {
    await this.ready();
    this.rate.hit([[RATE_RULES.subscriptionPerAccount, String(accountId)]]);
    const changed = await stripeCall(() =>
      this.sync.exclusive(accountId, async (tx): Promise<Changed | AppError> => {
        // With two, only the one the student sees: the other one was the mistake.
        const [row] = await this.open(tx, accountId);
        const s = await this.read(row.stripe_id);
        const can = resumable(s);
        if (can === 'renews') {
          await this.sync.save(tx, s.id, { type: 'student', id: accountId });
          return null;
        }
        // A test account taken off the list does not start a free plan again.
        if (can === 'no' || (row.audience === 'test_accounts' && !row.listed)) {
          await this.sync.save(tx, s.id, { type: 'system' });
          return new AppError(409, 'RESUME_NOT_POSSIBLE');
        }
        await this.writer.updateSubscription(s.id, { cancel_at_period_end: false }, randomUUID());
        await this.sync.save(tx, s.id, { type: 'student', id: accountId });
        return 'renewal_on';
      }),
    );
    // Thrown here, not inside: what was read and saved on the way stays.
    if (changed instanceof AppError) throw changed;
    if (changed) await this.tell(accountId, changed);
    return this.checkout.subscription(accountId);
  }

  /**
   * For a deleted account: ends in Stripe what no longer renews. Refuses while one still renews, so that nobody loses paid time without
   * having switched renewal off first. The caller has asked the student.
   */
  async endForDeletion(accountId: bigint): Promise<void> {
    if (!(await this.sync.ready())) return;
    await stripeCall(() =>
      this.sync.exclusive(accountId, async (tx) => {
        const rows = await this.openRows(tx, accountId);
        const now = await Promise.all(rows.map((r) => this.read(r.stripe_id)));
        if (now.some((s) => isOpen(s.status) && !s.cancel_at && !s.cancel_at_period_end)) throw new AppError(409, 'SUBSCRIPTION_ACTIVE');
        for (const s of now) {
          if (isOpen(s.status)) await this.writer.cancelSubscription(s.id);
          await this.sync.save(tx, s.id, { type: 'student', id: accountId });
        }
      }),
    );
  }

  // ------------------------------------------------------------------ card

  /** The card that will be charged, read from Stripe when asked for. Tedix keeps nothing of it. */
  async card(accountId: bigint) {
    await this.ready();
    return stripeCall(async () => {
      const [row] = await this.open(this.prisma, accountId);
      return { card: await this.currentCard(row.stripe_id) };
    });
  }

  /** Stripe's page for another card. Nothing is charged there. */
  async cardPage(accountId: bigint) {
    await this.ready();
    this.rate.hit([[RATE_RULES.checkoutPerAccount, String(accountId)]]);
    return stripeCall(async () => {
      const [row] = await this.open(this.prisma, accountId);
      const s = await this.read(row.stripe_id);
      const [{ code }] = await this.prisma.$queryRaw<{ code: string | null }[]>`SELECT l.language_code AS code FROM accounts a LEFT JOIN bx_block_language_options_languages l ON l.id = a.app_language_id WHERE a.id = ${accountId}`;
      const page = `${this.env.app.webUrl}${this.env.app.checkoutPath}`;
      const metadata = this.cardMetadata(accountId);
      const expiresAt = Math.floor(Date.now() / 1000) + PAGE_MINUTES * 60;
      // docs.stripe.com/payments/checkout/subscriptions/update-payment-details
      const session = await this.writer.post<StripeCheckoutSession>(
        'checkout/sessions',
        { mode: 'setup', customer: idOf(s.customer), currency: s.currency, success_url: `${page}?card=success`, cancel_url: `${page}?card=cancelled`, expires_at: expiresAt, locale: checkoutLocale(code), metadata, setup_intent_data: { metadata } },
        `card-${randomUUID()}`,
      );
      if (session.livemode !== this.sync.livemode() || !session.url?.startsWith('https://')) throw new AppError(502, 'STRIPE_UNAVAILABLE');
      return { url: session.url, expiresAt: new Date(session.expires_at * 1000).toISOString() };
    });
  }

  /** Back from the card page: the newest finished one is found through the student's own customer, not from an id in the address. */
  async confirmCard(accountId: bigint) {
    await this.ready();
    this.rate.hit([[RATE_RULES.subscriptionPerAccount, String(accountId)]]);
    return stripeCall(async () => {
      const [row] = await this.open(this.prisma, accountId);
      const customer = await this.customerOf(accountId);
      const since = Math.floor(Date.now() / 1000) - CARD_PAGE_HOURS * 3600;
      const pages = customer ? await this.stripe.list<SetupSession & { created: number }>('checkout/sessions', { customer, status: 'complete', 'created[gte]': since }) : [];
      const [latest] = pages.filter((p) => p.mode === 'setup' && this.isOurCardPage(p, accountId)).sort((a, b) => b.created - a.created);
      const updated = latest ? await this.applyCard(accountId, latest.id) : false;
      return { updated, card: await this.currentCard(row.stripe_id) };
    });
  }

  /** Stripe's message about a finished page that is not a purchase of ours. */
  async cardPageFinished(sessionId: string): Promise<'processed' | 'ignored'> {
    const page = await this.setupPage(sessionId);
    if (!page || page.mode !== 'setup' || page.livemode !== this.sync.livemode()) return 'ignored';
    const [owner] = await this.prisma.$queryRaw<{ account_id: bigint }[]>`SELECT account_id FROM billing_customers WHERE stripe_id = ${idOf(page.customer)} AND livemode = ${page.livemode}`;
    if (!owner || !this.isOurCardPage(page, owner.account_id)) return 'ignored';
    await this.applyCard(owner.account_id, sessionId);
    return 'processed';
  }

  /**
   * Sets the new card on the subscription itself: the one chosen when buying is stored there and wins over the customer's
   * (docs.stripe.com/api/subscriptions/update, default_payment_method). true: it is the card that will be charged now.
   */
  private async applyCard(accountId: bigint, sessionId: string): Promise<boolean> {
    return this.sync.exclusive(accountId, async (tx) => {
      const page = await this.setupPage(sessionId);
      const setup = page?.setup_intent && typeof page.setup_intent === 'object' ? page.setup_intent : null;
      const card = setup?.payment_method;
      if (!page || page.status !== 'complete' || setup?.status !== 'succeeded' || !card || idOf(card.customer) !== idOf(page.customer) || !this.isOurCardPage(page, accountId)) return false;
      let used = false;
      for (const row of await this.openRows(tx, accountId)) {
        const s = await this.stripe.get<StripeSubscription>(`subscriptions/${row.stripe_id}`, { expand: ['default_payment_method'] });
        if (!isOpen(s.status) || idOf(s.customer) !== idOf(page.customer)) continue;
        const current = s.default_payment_method && typeof s.default_payment_method === 'object' ? s.default_payment_method : null;
        if (current?.id !== card.id) {
          // A message that comes late never brings an older card back.
          if (current && current.created > card.created) continue;
          await this.writer.updateSubscription(s.id, { default_payment_method: card.id }, randomUUID());
        }
        used = true;
      }
      return used;
    });
  }

  private async setupPage(id: string): Promise<SetupSession | null> {
    try {
      return await this.stripe.get<SetupSession>(`checkout/sessions/${id}`, { expand: ['setup_intent.payment_method'] });
    } catch (e) {
      if (e instanceof StripeReadError && e.status === 404) return null;
      throw e;
    }
  }

  private cardMetadata(accountId: bigint) {
    return { purpose: 'card', account_id: String(accountId), environment: this.sync.environment() };
  }

  private isOurCardPage(p: SetupSession, accountId: bigint): boolean {
    return Object.entries(this.cardMetadata(accountId)).every(([k, v]) => p.metadata?.[k] === v);
  }

  private async currentCard(subscriptionId: string) {
    const s = await this.stripe.get<StripeSubscription>(`subscriptions/${subscriptionId}`, { expand: ['default_payment_method'] });
    if (s.default_payment_method && typeof s.default_payment_method === 'object') return cardOf(s.default_payment_method);
    const c = await this.stripe.get<{ invoice_settings?: { default_payment_method: StripePaymentMethod | string | null } }>(`customers/${idOf(s.customer)}`, { expand: ['invoice_settings.default_payment_method'] });
    const fallback = c.invoice_settings?.default_payment_method;
    return fallback && typeof fallback === 'object' ? cardOf(fallback) : null;
  }

  // ------------------------------------------------------------------ invoices

  async invoices(accountId: bigint) {
    if (!(await this.sync.ready())) return { invoices: [] };
    const rows = await this.prisma.$queryRaw<{ id: bigint; number: string | null; status: string; currency: string; total: bigint; stripe_created_at: Date; paid_at: Date | null; plan: string | null }[]>`
      SELECT i.id, i.number, i.status, i.currency, i.total, i.stripe_created_at, i.paid_at, b.name AS plan
      FROM billing_invoices i JOIN billing_subscriptions s ON s.id = i.subscription_id LEFT JOIN billing_prices p ON p.id = s.price_id LEFT JOIN billing_products b ON b.id = p.product_id
      WHERE s.account_id = ${accountId} AND s.livemode = ${this.sync.livemode()} AND i.status IN ('open', 'paid', 'uncollectible', 'void') ORDER BY i.stripe_created_at DESC, i.id DESC LIMIT 100`;
    return {
      invoices: rows.map((r) => ({
        id: Number(r.id), number: r.number, date: r.stripe_created_at.toISOString(), amount: amountText(Number(r.total), r.currency), currency: r.currency.toUpperCase(),
        status: r.status === 'paid' ? ('paid' as const) : r.status === 'open' ? ('unpaid' as const) : ('cancelled' as const), paidAt: r.paid_at?.toISOString() ?? null, plan: r.plan,
      })),
    };
  }

  /** The links of one of the student's own invoices, fresh from Stripe: they expire, and whoever has one can open it, so they are never kept. */
  async invoice(accountId: bigint, id: number) {
    await this.ready();
    const [row] = await this.prisma.$queryRaw<{ stripe_id: string }[]>`
      SELECT i.stripe_id FROM billing_invoices i JOIN billing_subscriptions s ON s.id = i.subscription_id WHERE i.id = ${id}::bigint AND s.account_id = ${accountId} AND s.livemode = ${this.sync.livemode()}`;
    if (!row) throw new AppError(404, 'NOT_FOUND');
    const i = await stripeCall(() => this.stripe.get<StripeInvoice & { hosted_invoice_url: string | null; invoice_pdf: string | null }>(`invoices/${row.stripe_id}`));
    const link = (url: string | null | undefined) => (url?.startsWith('https://') ? url : null);
    return { id, url: link(i.hosted_invoice_url), pdf: link(i.invoice_pdf) };
  }

  // ------------------------------------------------------------------ helpers

  private async ready(): Promise<void> {
    if (!(await this.sync.ready())) throw new AppError(404, 'NO_SUBSCRIPTION');
  }

  /** The student's open subscriptions, the one GET /me/subscription shows first. */
  private openRows(db: Tx | PrismaService, accountId: bigint): Promise<OpenRow[]> {
    return db.$queryRaw<OpenRow[]>`
      SELECT s.id, s.stripe_id, s.status, s.price_id, p.audience, EXISTS (SELECT 1 FROM billing_test_accounts t WHERE t.account_id = s.account_id AND t.removed_at IS NULL) AS listed
      FROM billing_subscriptions s LEFT JOIN billing_prices p ON p.id = s.price_id
      WHERE s.account_id = ${accountId} AND s.livemode = ${this.sync.livemode()} AND s.status = ANY(${OPEN_STATUSES}::text[]) ORDER BY s.id DESC`;
  }

  /** Without the ones whose first payment is still open: Stripe closes those by itself. */
  private async open(db: Tx | PrismaService, accountId: bigint): Promise<OpenRow[]> {
    const rows = await this.openRows(db, accountId);
    const usable = rows.filter((r) => r.status !== 'incomplete');
    if (!usable.length) throw rows.length ? new AppError(409, 'CHECKOUT_PROCESSING') : new AppError(404, 'NO_SUBSCRIPTION');
    return usable;
  }

  private read(id: string): Promise<StripeSubscription> {
    return this.stripe.get<StripeSubscription>(`subscriptions/${id}`, { expand: ['latest_invoice'] });
  }

  private async customerOf(accountId: bigint): Promise<string | null> {
    const [c] = await this.prisma.$queryRaw<{ stripe_id: string }[]>`SELECT stripe_id FROM billing_customers WHERE account_id = ${accountId} AND livemode = ${this.sync.livemode()}`;
    return c?.stripe_id ?? null;
  }

  /** What the student did, in writing. An email that fails is logged: the change itself is done. */
  private async tell(accountId: bigint, what: Exclude<Changed, null>): Promise<void> {
    try {
      const [r] = await this.prisma.$queryRaw<{ email: string; name: string | null; amount: bigint | null; currency: string | null; period_end: Date | null; cancel_at: Date | null }[]>`
        SELECT a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name, p.unit_amount AS amount, p.currency, s.current_period_end AS period_end, s.cancel_at
        FROM billing_subscriptions s JOIN accounts a ON a.id = s.account_id LEFT JOIN billing_prices p ON p.id = s.price_id
        WHERE s.account_id = ${accountId} AND s.livemode = ${this.sync.livemode()} ORDER BY s.status = ANY(${OPEN_STATUSES}::text[]) DESC, s.id DESC LIMIT 1`;
      const on = (d: Date | null) => d?.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) ?? '';
      const detail = {
        renewal_off: `What you paid for stays yours until ${on(r.cancel_at ?? r.period_end)}. Nothing more will be charged.`,
        ended: 'The new period was not paid, so your subscription has ended. Nothing more will be charged.',
        renewal_on: r.amount !== null && r.currency ? `The next charge is ${amountText(Number(r.amount), r.currency)} ${r.currency.toUpperCase()} on ${on(r.period_end)}. Nothing was charged today.` : `It renews on ${on(r.period_end)}. Nothing was charged today.`,
      }[what];
      const sent = await this.mail.sendTemplate(r.email, what === 'renewal_on' ? 'premium-renewal-on' : 'premium-renewal-off', { name: r.name?.trim() || 'there', url: '', validFor: '', detail });
      if (!sent) this.logger.warn(`Renewal email for account ${accountId} not sent`);
    } catch (e) {
      this.logger.error(`Renewal email for account ${accountId}: ${(e as Error).message}`);
    }
  }
}
