import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { recordAudit } from '../entitlements/billing-audit';
import { EntitlementsService, OLD_SUBSCRIPTION } from '../entitlements/entitlements.service';
import { amountText, idOf } from './catalogue.rules';
import { answerView, needsAnswer } from './price-change.rules';
import { PreviousAppService } from './previous-app.service';
import { StripeReader, StripeReadError } from './stripe-reader';
import { webhookSecret } from './stripe-signature';
import { StripeWriter } from './stripe-writer';
import { checkoutLocale, disputeStage, isOpen, nextRenewal, OPEN_STATUSES, stateOf, StripeCheckoutSession, StripeSubscription } from './subscription.rules';
import { CheckoutRow, SubscriptionSyncService } from './subscription-sync.service';

type Tx = Prisma.TransactionClient;
/** Stripe accepts 30 minutes to 24 hours. Short, so that a forgotten page cannot be paid the next day. */
const PAGE_MINUTES = 60;
/** An open page is offered again while it has at least this long left. */
const REUSE_MINUTES = 10;
/** Coming back from the payment page, the app asks every few seconds: Stripe is asked at most this often. */
const RECHECK_MS = 3_000;

interface PlanRow { id: bigint; stripe_id: string; name: string; description: string | null; unit_amount: bigint; currency: string; recurring_interval: 'month' | 'year'; interval_count: number; audience: 'everyone' | 'test_accounts' }

/** Buying Premium on Stripe's own page. Tedix never sees the card. */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger('StripePurchases');

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly writer: StripeWriter,
    private readonly sync: SubscriptionSyncService,
    private readonly entitlements: EntitlementsService,
    private readonly rate: RateLimiterService,
    private readonly previous: PreviousAppService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** The switch, the key, the signing secret (without messages a purchase could stay unconfirmed) and the db changes. */
  private async available(): Promise<boolean> {
    return this.env.billing.checkoutEnabled && !!this.stripe.key() && !!webhookSecret() && (await this.sync.readyToSell());
  }

  async plans(accountId: bigint) {
    const available = await this.available();
    const plans = available ? await this.visiblePlans(this.prisma, accountId) : [];
    return { available, plans: plans.map((p) => ({ ...planAnswer(p), renewsAt: nextRenewal(new Date(), p.recurring_interval, p.interval_count).toISOString() })) };
  }

  async subscription(accountId: bigint) {
    if (!(await this.sync.ready())) return NO_SUBSCRIPTION;
    const [r] = await this.prisma.$queryRaw<(PlanRow & { status: string; cancel_at: Date | null; review_reason: string | null; activated_at: Date | null; started_at: Date | null; current_period_end: Date | null; ended_at: Date | null; price_id: bigint | null; access_phase: string | null; grace_until: Date | null; unpaid_invoice: bigint | null; subscription_id: bigint })[]>`
      SELECT to_jsonb(s) ->> 'access_phase' AS access_phase, (to_jsonb(s) ->> 'grace_until')::timestamptz AS grace_until, -- db change 033
             (SELECT i.id FROM billing_invoices i WHERE i.subscription_id = s.id AND i.status = 'open' ORDER BY i.stripe_created_at DESC, i.id DESC LIMIT 1) AS unpaid_invoice,
             s.id AS subscription_id, s.status, s.cancel_at, s.review_reason, s.activated_at, s.started_at, s.current_period_end, s.ended_at, s.price_id, p.id, p.stripe_id, b.name, b.description, p.unit_amount, p.currency, p.recurring_interval, p.interval_count, p.audience
      FROM billing_subscriptions s LEFT JOIN billing_prices p ON p.id = s.price_id LEFT JOIN billing_products b ON b.id = p.product_id
      WHERE s.account_id = ${accountId} AND s.livemode = ${this.sync.livemode()} AND s.status <> 'incomplete_expired'
      ORDER BY s.status = ANY(${OPEN_STATUSES}::text[]) DESC, s.id DESC LIMIT 1`;
    if (!r || !isOpen(r.status)) {
      const old = await this.previousApp(accountId);
      if (old) return old;
    }
    if (!r) return NO_SUBSCRIPTION;
    const state = stateOf(r);
    const disputed = await this.disputeOpen(this.prisma, accountId);
    const question = isOpen(r.status) ? await this.sync.openAnswer(this.prisma, r.subscription_id) : null;
    const iso = (d: Date | null) => d?.toISOString() ?? null;
    return {
      state,
      previousApp: false,
      plan: r.price_id === null ? null : planAnswer(r),
      startedAt: iso(r.started_at),
      renewsAt: state === 'active' ? iso(r.current_period_end) : null,
      endsAt: state === 'cancelling' ? iso(r.cancel_at) : state === 'ended' ? iso(r.ended_at) : null,
      payment: state === 'payment_problem' ? { premiumUntil: iso(r.grace_until), invoiceId: r.unpaid_invoice === null ? null : Number(r.unpaid_invoice) } : null,
      disputed,
      priceChange: question && answerView(question),
      // What the app shows a button for. The server decides again when it is pressed.
      actions: { cancel: isOpen(r.status) && r.status !== 'incomplete' && !r.cancel_at, resume: state === 'cancelling' && !disputed && !needsAnswer(question), changeCard: isOpen(r.status) && r.status !== 'incomplete' && Number(r.unit_amount ?? 1) > 0 },
    };
  }

  /** Bought in the previous app and running: its price as Stripe has it, when the catalogue knows it. The card is not managed here. */
  private async previousApp(accountId: bigint) {
    const old = await this.previous.running(accountId);
    if (!old) return null;
    const [p] = await this.prisma.$queryRaw<PlanRow[]>`
      SELECT p.id, p.stripe_id, b.name, b.description, p.unit_amount, p.currency, p.recurring_interval, p.interval_count, p.audience FROM billing_prices p JOIN billing_products b ON b.id = p.product_id
      WHERE p.stripe_id = ${old.price} AND p.livemode = ${this.sync.livemode()} AND p.unit_amount IS NOT NULL AND cardinality(p.unsupported) = 0`;
    const renews = old.auto_renewal !== false;
    const end = old.end_date?.toISOString() ?? null;
    return {
      state: renews ? ('active' as const) : ('cancelling' as const), previousApp: true, plan: p ? planAnswer(p) : null, startedAt: old.created_at.toISOString(), renewsAt: renews ? end : null, endsAt: renews ? null : end,
      payment: null, disputed: false, priceChange: null, actions: { cancel: renews, resume: !renews, changeCard: false },
    };
  }

  /**
   * Opens a payment page for a plan, or answers the one already open. Everything comes from the server: the account from the sign-in, the
   * price from the published plan. Refused when the student already has a subscription, here, in the previous app or in Stripe.
   */
  async start(accountId: bigint, input: { planId: number; confirmAlreadyPremium?: boolean }) {
    if (!(await this.available())) throw new AppError(503, 'CHECKOUT_NOT_AVAILABLE');
    this.rate.hit([[RATE_RULES.checkoutPerAccount, String(accountId)]]);
    // Before anything is sent to Stripe; checked again once the account is held.
    if (!(await this.visiblePlans(this.prisma, accountId)).some((p) => p.id === BigInt(input.planId))) throw new AppError(404, 'PLAN_NOT_AVAILABLE');
    const customerId = await stripeCall(() => this.customer(accountId));
    const answer = await stripeCall(() =>
      this.sync.exclusive(accountId, async (tx): Promise<{ error: AppError } | { row: CheckoutRow; url: string }> => {
        const plan = (await this.visiblePlans(tx, accountId)).find((p) => p.id === BigInt(input.planId));
        if (!plan) return { error: new AppError(404, 'PLAN_NOT_AVAILABLE') };
        if (await this.hasSubscription(tx, accountId, customerId)) return { error: new AppError(409, 'SUBSCRIPTION_EXISTS') };

        const open = await this.openPage(tx, accountId);
        if (open) {
          // Paid in another tab a moment ago: said as it is, never a second page.
          if (open.row.finished_at || open.row.status === 'processing') {
            if (open.row.status === 'processing') return { error: new AppError(409, 'CHECKOUT_PROCESSING') };
            if (open.row.status === 'completed' || open.row.status === 'review') return { error: new AppError(409, 'SUBSCRIPTION_EXISTS') };
          } else if (open.url && open.row.price_id === plan.id && open.row.expires_at.getTime() - Date.now() > REUSE_MINUTES * 60_000) {
            return { row: open.row, url: open.url };
          } else if (!(await this.close(tx, open.row))) return { error: new AppError(409, 'CHECKOUT_PROCESSING') };
        }
        if (await this.disputeOpen(tx, accountId)) return { error: new AppError(409, 'PAYMENT_DISPUTED') };
        const premium = await this.entitlements.of(accountId, tx);
        if (premium.premium && !input.confirmAlreadyPremium) return { error: new AppError(409, 'ALREADY_PREMIUM') };
        return this.open(tx, accountId, customerId, plan);
      }),
    );
    // Errors come out here, not inside: what was saved on the way (a payment found) stays.
    if ('error' in answer) throw answer.error;
    return { ...this.checkoutAnswer(answer.row), url: answer.url };
  }

  /** After the payment page: where the payment is. It asks Stripe itself, so Premium opens also when the message is late. */
  async status(accountId: bigint, id: string) {
    const row = (await this.sync.ready()) ? await this.sync.checkout(id) : null;
    if (!row || row.account_id !== accountId) throw new AppError(404, 'NOT_FOUND');
    if (row.finished_at || Date.now() - (row.checked_at?.getTime() ?? 0) < RECHECK_MS) return this.checkoutAnswer(row);
    try {
      return this.checkoutAnswer(await this.sync.exclusive(accountId, (tx) => this.sync.confirm(tx, id)));
    } catch (e) {
      // The student can ask again; the message and the regular check do the same.
      this.logger.warn(`Payment page ${id}: ${(e as Error).message}`);
      return this.checkoutAnswer(row);
    }
  }

  // ------------------------------------------------------------------ steps

  /** The published prices this student may see: for everyone, or for test accounts when an admin put the account on the list. */
  private visiblePlans(db: Tx | PrismaService, accountId: bigint): Promise<PlanRow[]> {
    return db.$queryRaw<PlanRow[]>`
      SELECT p.id, p.stripe_id, b.name, b.description, p.unit_amount, p.currency, p.recurring_interval, p.interval_count, p.audience
      FROM billing_prices p JOIN billing_products b ON b.id = p.product_id
      WHERE p.status = 'published' AND p.livemode = ${this.sync.livemode()} AND b.stripe_active AND b.deleted_at IS NULL
        AND (p.audience = 'everyone' OR EXISTS (SELECT 1 FROM billing_test_accounts t WHERE t.account_id = ${accountId} AND t.removed_at IS NULL))
      ORDER BY p.unit_amount DESC, p.id`;
  }

  /** In Tedix, in the previous app, or found in Stripe (made there directly, or its message is still on the way). */
  private async hasSubscription(tx: Tx, accountId: bigint, customerId: string): Promise<boolean> {
    const mine = () => tx.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM billing_subscriptions WHERE account_id = ${accountId} AND livemode = ${this.sync.livemode()} AND status = ANY(${OPEN_STATUSES}::text[])) OR ${OLD_SUBSCRIPTION} AS found FROM accounts a WHERE a.id = ${accountId}`;
    if ((await mine())[0].found) return true;
    const inStripe = await this.stripe.list<StripeSubscription>('subscriptions', { customer: customerId, status: 'all' });
    // Not paid at the first try: the same payment page can still finish it.
    const open = inStripe.filter((s) => isOpen(s.status) && s.status !== 'incomplete');
    for (const s of open) await this.sync.save(tx, s.id, { type: 'system' });
    return open.length > 0;
  }

  private async openPage(tx: Tx, accountId: bigint): Promise<{ row: CheckoutRow; url: string | null } | null> {
    const [row] = await tx.$queryRaw<CheckoutRow[]>`SELECT * FROM billing_checkouts WHERE account_id = ${accountId} AND livemode = ${this.sync.livemode()} AND finished_at IS NULL`;
    if (!row) return null;
    const now = await this.sync.confirm(tx, row.id);
    if (now.finished_at || now.status === 'processing') return { row: now, url: null };
    const session = await this.stripe.get<StripeCheckoutSession>(`checkout/sessions/${row.stripe_session_id}`);
    return { row: now, url: session.status === 'open' ? session.url : null };
  }

  /** A blocked account: an open payment page cannot be paid any more. It closes by itself within the hour when Stripe does not answer. */
  async closePage(accountId: bigint): Promise<void> {
    if (!(await this.sync.ready()) || !this.stripe.key()) return;
    await this.sync.exclusive(accountId, async (tx) => {
      const open = await this.openPage(tx, accountId);
      if (open && !open.row.finished_at && open.row.status === 'open') await this.close(tx, open.row);
    });
  }

  /** The bank is deciding about a payment of this account. */
  private async disputeOpen(db: Tx | PrismaService, accountId: bigint): Promise<boolean> {
    if (!(await this.sync.disputesReady())) return false;
    const rows = await db.$queryRaw<{ status: string }[]>`SELECT d.status FROM billing_disputes d JOIN billing_subscriptions s ON s.id = d.subscription_id WHERE s.account_id = ${accountId} AND s.livemode = ${this.sync.livemode()}`;
    return rows.some((r) => disputeStage(r.status) === 'open');
  }

  /** Closes an open page in Stripe, so that it cannot be paid any more. false: it was just paid. */
  private async close(tx: Tx, row: CheckoutRow): Promise<boolean> {
    try {
      await this.writer.post(`checkout/sessions/${row.stripe_session_id}/expire`, {}, `expire-${row.id}`);
    } catch (e) {
      // Stripe refuses when the page is not open any more: look at what it is now.
      if (!(e instanceof StripeReadError) || e.status === 0 || e.status >= 500) throw e;
    }
    return (await this.sync.confirm(tx, row.id)).status === 'expired';
  }

  private async open(tx: Tx, accountId: bigint, customerId: string, plan: PlanRow): Promise<{ row: CheckoutRow; url: string }> {
    const id = randomUUID();
    const [{ code }] = await tx.$queryRaw<{ code: string | null }[]>`SELECT l.language_code AS code FROM accounts a LEFT JOIN bx_block_language_options_languages l ON l.id = a.app_language_id WHERE a.id = ${accountId}`;
    const page = `${this.env.app.webUrl}${this.env.app.checkoutPath}?checkout=${id}`;
    const metadata = { checkout_id: id, account_id: String(accountId), environment: this.sync.environment() };
    const session = await this.writer.post<StripeCheckoutSession>(
      'checkout/sessions',
      {
        mode: 'subscription',
        customer: customerId,
        client_reference_id: id,
        line_items: [{ price: plan.stripe_id, quantity: 1 }],
        success_url: `${page}&result=success`,
        cancel_url: `${page}&result=cancelled`,
        expires_at: Math.floor(Date.now() / 1000) + PAGE_MINUTES * 60,
        locale: checkoutLocale(code),
        // A free plan asks for no card.
        payment_method_collection: 'if_required',
        // The student pays the amount and currency of the plan, whatever the account's setting says.
        adaptive_pricing: { enabled: false },
        metadata,
        subscription_data: { metadata },
      },
      `checkout-${id}`,
    );
    if (session.livemode !== this.sync.livemode() || session.amount_total !== Number(plan.unit_amount) || session.currency !== plan.currency || !session.url?.startsWith('https://')) {
      await this.writer.post(`checkout/sessions/${session.id}/expire`, {}, `expire-${id}`).catch(() => undefined);
      this.logger.error(`Stripe opened a payment page for another amount than plan ${plan.id}: closed`);
      throw new AppError(502, 'STRIPE_UNAVAILABLE');
    }
    const [row] = await tx.$queryRaw<CheckoutRow[]>`
      INSERT INTO billing_checkouts (id, account_id, price_id, livemode, stripe_session_id, expires_at) VALUES (${id}::uuid, ${accountId}, ${plan.id}, ${session.livemode}, ${session.id}, ${new Date(session.expires_at * 1000)}) RETURNING *`;
    await recordAudit(tx, { actor: { type: 'student', id: accountId }, action: 'checkout.opened', accountId, target: { type: 'billing_checkout', id }, after: { priceId: plan.id, unitAmount: plan.unit_amount, currency: plan.currency } });
    return { row, url: session.url };
  }

  /**
   * The Stripe customer of the account. The one of the previous app is used only when it exists in this mode and carries this account's
   * number; it is never looked up by email, which could be somebody else's. Only the email and the account number go to Stripe.
   */
  private async customer(accountId: bigint): Promise<string> {
    const livemode = this.sync.livemode();
    const known = async () => (await this.prisma.$queryRaw<{ stripe_id: string }[]>`SELECT stripe_id FROM billing_customers WHERE account_id = ${accountId} AND livemode = ${livemode}`)[0]?.stripe_id;
    const existing = await known();
    if (existing) return existing;
    const [a] = await this.prisma.$queryRaw<{ email: string; stripe_id: string | null }[]>`SELECT email, stripe_id FROM accounts WHERE id = ${accountId}`;
    let id: string | null = null;
    if (a.stripe_id && /^cus_\w+$/.test(a.stripe_id)) {
      const old = await this.stripe.find<{ id: string; livemode: boolean; metadata: Record<string, string> }>('customers', a.stripe_id);
      if (old && old.livemode === livemode && old.metadata?.account_id === String(accountId)) id = old.id;
    }
    id ??= idOf(await this.writer.post<{ id: string }>('customers', { email: a.email, metadata: { account_id: String(accountId), environment: this.sync.environment() } }, `customer-${this.sync.environment()}-${accountId}`));
    await this.prisma.$executeRaw`INSERT INTO billing_customers (account_id, livemode, stripe_id) VALUES (${accountId}, ${livemode}, ${id}) ON CONFLICT DO NOTHING`;
    const saved = await known();
    if (!saved) throw new Error(`The Stripe customer of account ${accountId} belongs to another account`);
    return saved;
  }

  private checkoutAnswer(row: CheckoutRow) {
    return { id: row.id, status: row.status, planId: Number(row.price_id), expiresAt: row.expires_at.toISOString() };
  }
}

/** Stripe not answering is the student's 502, with the reason in the log only. */
export async function stripeCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof StripeReadError)) throw e;
    new Logger('Stripe').error(e.message);
    throw new AppError(502, 'STRIPE_UNAVAILABLE');
  }
}

const NO_SUBSCRIPTION = { state: 'none' as const, previousApp: false, plan: null, startedAt: null, renewsAt: null, endsAt: null, payment: null, disputed: false, priceChange: null, actions: { cancel: false, resume: false, changeCard: false } };

const planAnswer = (p: PlanRow) => ({
  id: Number(p.id), name: p.name, description: p.description, amount: amountText(Number(p.unit_amount), p.currency)!, currency: p.currency.toUpperCase(), interval: p.recurring_interval, intervalCount: p.interval_count,
  free: Number(p.unit_amount) === 0, testAccountsOnly: p.audience === 'test_accounts',
});
