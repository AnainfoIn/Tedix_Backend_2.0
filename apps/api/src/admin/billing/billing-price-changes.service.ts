import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { amountText, factsOf, StripePrice } from '../../app-api/billing/catalogue.rules';
import { ANSWER_ENDS_MS, changeProblem, MAX_NOTICE_DAYS, MIN_NOTICE_DAYS, NOTICE_SPARE_DAYS, noticeTexts, shortestPeriod } from '../../app-api/billing/price-change.rules';
import { StripeReader, StripeReadError } from '../../app-api/billing/stripe-reader';
import { priceColumns } from '../../app-api/billing/price-columns';
import { SubscriptionSyncService } from '../../app-api/billing/subscription-sync.service';
import { OPEN_STATUSES } from '../../app-api/billing/subscription.rules';
import { recordAudit } from '../../app-api/entitlements/billing-audit';
import { baseError, throwIfErrors } from '../../common/validation-error';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountService } from '../account/account.service';

const PER_PAGE = 50;
interface PriceRow { id: bigint; product_id: bigint; product: string; stripe_id: string; livemode: boolean; type: string; currency: string; unit_amount: bigint | null; recurring_interval: string | null; interval_count: number | null; tax_behavior: string | null; status: string; stripe_active: boolean; deleted_at: Date | null; subscribers: bigint }

/**
 * Admin > Subscriptions > Price changes (db change 035): asking the subscribers of an old price to accept a higher one. Starting one changes
 * nothing in Stripe: that happens for each subscriber after a yes (PriceChangeService).
 */
@Injectable()
export class BillingPriceChangesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly sync: SubscriptionSyncService,
    private readonly account: AccountService,
  ) {}

  async overview() {
    if (!(await this.sync.priceChangesReady())) return { ready: false, minNoticeDays: MIN_NOTICE_DAYS, maxNoticeDays: MAX_NOTICE_DAYS, options: [], changes: [] };
    const prices = await this.prices(this.prisma);
    const running = new Set((await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT from_price_id AS id FROM billing_price_changes WHERE status = 'running'`).map((r) => r.id));
    const options = prices.flatMap((from) => prices.filter((to) => to.id !== from.id && from.subscribers > 0n && !running.has(from.id) && !changeProblem(from, to)).map((to) => this.option(from, to)));
    const changes = await this.prisma.$queryRaw<{ id: bigint; status: string; notice_days: number; no_answer: string; started_at: Date; stopped_at: Date | null; by: string | null; product: string; from_amount: bigint; to_amount: bigint; currency: string; interval: string; interval_count: number; counts: Record<string, number> | null; subscribers: bigint; next: Date | null; problems: bigint }[]>`
      SELECT c.id, c.status, c.notice_days, c.no_answer, c.started_at, c.stopped_at, u.email AS by, b.name AS product, f.unit_amount AS from_amount, t.unit_amount AS to_amount, t.currency, t.recurring_interval AS interval, t.interval_count,
             (SELECT jsonb_object_agg(x.status, x.n) FROM (SELECT status, COUNT(*) AS n FROM billing_price_answers WHERE change_id = c.id GROUP BY status) x) AS counts,
             (SELECT COUNT(*) FROM billing_price_answers r WHERE r.change_id = c.id AND r.stripe_todo IS NOT NULL AND r.last_error IS NOT NULL) AS problems,
             (SELECT COUNT(*) FROM billing_subscriptions s WHERE ${this.waiting()}) AS subscribers, (SELECT MIN(s.current_period_end) FROM billing_subscriptions s WHERE ${this.waiting()}) AS next
      FROM billing_price_changes c JOIN billing_prices f ON f.id = c.from_price_id JOIN billing_prices t ON t.id = c.to_price_id JOIN billing_products b ON b.id = t.product_id LEFT JOIN admin_users u ON u.id = c.started_by
      WHERE c.livemode = ${this.sync.livemode()} ORDER BY c.id DESC LIMIT 100`;
    return {
      ready: true, minNoticeDays: MIN_NOTICE_DAYS, maxNoticeDays: MAX_NOTICE_DAYS, options,
      changes: changes.map((c) => ({
        id: Number(c.id), status: c.status, plan: c.product, currentAmount: amountText(Number(c.from_amount), c.currency), newAmount: amountText(Number(c.to_amount), c.currency), currency: c.currency.toUpperCase(), interval: c.interval, intervalCount: c.interval_count,
        noticeDays: c.notice_days, noAnswer: c.no_answer, startedAt: c.started_at, startedBy: c.by, stoppedAt: c.stopped_at,
        counts: Object.fromEntries(['asked', 'accepted', 'declined', 'no_answer', 'missed', 'stopped', 'ended'].map((k) => [k, c.counts?.[k] ?? 0])),
        /** Still on the old price, renewing, and not asked yet. */
        notAsked: c.status === 'running' ? Number(c.subscribers) : 0,
        nextNoticeAt: c.status === 'running' && c.next ? new Date(c.next.getTime() - (c.notice_days + NOTICE_SPARE_DAYS) * 86_400_000) : null,
        problems: Number(c.problems),
      })),
    };
  }

  /** Renewing subscribers of the old price of change c, without an answer row that counts. */
  private waiting(): Prisma.Sql {
    return Prisma.sql`s.price_id = c.from_price_id AND s.livemode = c.livemode AND s.status = ANY(${OPEN_STATUSES}::text[]) AND s.cancel_at IS NULL AND NOT EXISTS (SELECT 1 FROM billing_price_answers r WHERE r.change_id = c.id AND r.subscription_id = s.id AND r.status NOT IN ('missed', 'preparing'))`;
  }

  async answers(id: bigint, page: number) {
    await this.assertReady();
    const rows = await this.prisma.$queryRaw<{ id: bigint; account_id: bigint; email: string; user_name: string | null; status: string; effective_at: Date; answer_by: Date; notice_sent_at: Date | null; answered_at: Date | null; notice_text: string; statement: string; stripe_todo: string | null; last_error: string | null; total: bigint }[]>`
      SELECT r.id, s.account_id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name, r.status, r.effective_at, r.answer_by, r.notice_sent_at, r.answered_at, r.notice_text, r.statement, r.stripe_todo, r.last_error, COUNT(*) OVER () AS total
      FROM billing_price_answers r JOIN billing_subscriptions s ON s.id = r.subscription_id JOIN accounts a ON a.id = s.account_id WHERE r.change_id = ${id} ORDER BY (r.stripe_todo IS NOT NULL AND r.last_error IS NOT NULL) DESC, r.effective_at, r.id LIMIT ${PER_PAGE} OFFSET ${(page - 1) * PER_PAGE}`;
    return {
      total: Number(rows[0]?.total ?? 0), page, perPage: PER_PAGE,
      items: rows.map((r) => ({
        id: Number(r.id), accountId: Number(r.account_id), email: r.email, userName: r.user_name, status: r.status, renewalAt: r.effective_at, answerBy: r.answer_by, noticeSentAt: r.notice_sent_at, answeredAt: r.answered_at,
        noticeText: r.notice_text, statement: r.status === 'accepted' ? r.statement : null, pending: r.stripe_todo !== null, problem: r.stripe_todo ? r.last_error : null,
      })),
    };
  }

  /** `seen`: the two amounts on the page. The new price is read from Stripe again, as when it is put on sale. */
  async start(adminId: bigint, body: Record<string, unknown>) {
    await this.assertReady();
    const whole = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
    const seen = (body.seen ?? {}) as Record<string, unknown>;
    throwIfErrors({
      fromPriceId: whole(body.fromPriceId, 1, Number.MAX_SAFE_INTEGER) ? [] : ['Choose the current price'],
      toPriceId: whole(body.toPriceId, 1, Number.MAX_SAFE_INTEGER) ? [] : ['Choose the new price'],
      noticeDays: whole(body.noticeDays, MIN_NOTICE_DAYS, MAX_NOTICE_DAYS) ? [] : [`Enter a whole number of days, ${MIN_NOTICE_DAYS} to ${MAX_NOTICE_DAYS}`],
      noAnswer: body.noAnswer === 'end' || body.noAnswer === 'keep' ? [] : ['Choose what happens without an answer'],
      seen: whole(seen.from, 1, Number.MAX_SAFE_INTEGER) && whole(seen.to, 1, Number.MAX_SAFE_INTEGER) ? [] : ['Send the two amounts shown on the page'],
    });
    await this.account.confirmIdentity(adminId, body);
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM billing_prices WHERE id IN (${body.fromPriceId as number}::bigint, ${body.toPriceId as number}::bigint) ORDER BY id FOR UPDATE`;
        const prices = await this.prices(tx);
        const from = prices.find((p) => p.id === BigInt(body.fromPriceId as number));
        const to = prices.find((p) => p.id === BigInt(body.toPriceId as number));
        if (!from || !to) throw new NotFoundException('Price not found');
        const problem = changeProblem(from, to);
        if (problem) baseError(problem);
        if (shortestPeriod(to.recurring_interval, to.interval_count) < (body.noticeDays as number) + NOTICE_SPARE_DAYS) baseError('The period of this price is too short to tell subscribers in time');
        if (Number(from.unit_amount) !== seen.from || Number(to.unit_amount) !== seen.to) throw new ConflictException('The prices are not the ones shown on the page. Load it again and check them.');
        const now = await this.stripe.find<StripePrice>('prices', to.stripe_id).catch((e: unknown) => (e instanceof StripeReadError ? baseError(e.message) : Promise.reject(e)));
        const facts = now ? factsOf(now) : null;
        if (!facts || !facts.active || facts.unitAmount !== seen.to || facts.currency !== to.currency || facts.interval !== to.recurring_interval || facts.intervalCount !== to.interval_count) throw new ConflictException('The new price is not the same in Stripe any more. Read the catalogue again and check it.');
        const [running] = await tx.$queryRaw<unknown[]>`SELECT 1 FROM billing_price_changes WHERE from_price_id = ${from.id} AND status = 'running'`;
        if (running) throw new ConflictException('A price change for the subscribers of this price is already running');
        const [c] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO billing_price_changes (livemode, from_price_id, to_price_id, notice_days, no_answer, started_by) VALUES (${from.livemode}, ${from.id}, ${to.id}, ${body.noticeDays as number}::int, ${body.noAnswer as string}, ${adminId}) RETURNING id`;
        await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'price_change.started', target: { type: 'billing_price_change', id: c.id }, after: { fromPriceId: from.id, toPriceId: to.id, oldAmount: from.unit_amount, newAmount: to.unit_amount, currency: to.currency, noticeDays: body.noticeDays, noAnswer: body.noAnswer } });
      },
      { timeout: 40_000 },
    );
    return this.overview();
  }

  /** Nobody else is asked, and who has not answered keeps the old price. A yes already given stays: that student agreed and was told so. */
  async stop(adminId: bigint, id: bigint) {
    await this.assertReady();
    await this.prisma.$transaction(async (tx) => {
      const [c] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM billing_price_changes WHERE id = ${id} AND livemode = ${this.sync.livemode()} FOR UPDATE`;
      if (!c) throw new NotFoundException('Price change not found');
      if (c.status !== 'running') throw new ConflictException('This price change was already stopped');
      const open = await tx.$executeRaw`UPDATE billing_price_answers SET status = 'stopped', updated_at = now() WHERE change_id = ${id} AND status IN ('preparing', 'asked')`;
      await tx.$executeRaw`UPDATE billing_price_changes SET status = 'stopped', stopped_at = now(), stopped_by = ${adminId} WHERE id = ${id}`;
      await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: 'price_change.stopped', target: { type: 'billing_price_change', id }, before: { status: 'running' }, after: { status: 'stopped', withoutAnswer: open } });
    });
    return this.overview();
  }

  private prices(db: Prisma.TransactionClient | PrismaService): Promise<PriceRow[]> {
    return db.$queryRaw<PriceRow[]>`
      SELECT ${priceColumns('p')}, b.name AS product, (SELECT COUNT(*) FROM billing_subscriptions s WHERE s.price_id = p.id AND s.status = ANY(${OPEN_STATUSES}::text[]) AND s.cancel_at IS NULL) AS subscribers
      FROM billing_prices p JOIN billing_products b ON b.id = p.product_id WHERE p.livemode = ${this.sync.livemode()} AND p.type = 'recurring' ORDER BY p.id`;
  }

  /** The two prices, and the email the subscribers would get, with an example date. */
  private option(from: PriceRow, to: PriceRow) {
    const effectiveAt = new Date(Date.now() + 60 * 86_400_000);
    const text = (noAnswer: 'end' | 'keep') => noticeTexts({ plan: to.product, oldAmount: Number(from.unit_amount), newAmount: Number(to.unit_amount), currency: to.currency, interval: to.recurring_interval, intervalCount: to.interval_count, effectiveAt, answerBy: new Date(effectiveAt.getTime() - ANSWER_ENDS_MS), noAnswer }).notice;
    return {
      fromPriceId: Number(from.id), toPriceId: Number(to.id), plan: to.product, currentAmount: amountText(Number(from.unit_amount), from.currency), newAmount: amountText(Number(to.unit_amount), to.currency), currency: to.currency.toUpperCase(), interval: to.recurring_interval, intervalCount: to.interval_count,
      seen: { from: Number(from.unit_amount), to: Number(to.unit_amount) }, subscribers: Number(from.subscribers), example: { end: text('end'), keep: text('keep') },
    };
  }

  private async assertReady(): Promise<void> {
    if (!(await this.sync.priceChangesReady())) throw new ServiceUnavailableException('Database change 035 is not applied yet (docs/DB_CHANGES.md)');
  }
}
