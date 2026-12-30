import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { EmailName } from '../../mail/email-templates';
import { MailService } from '../../mail/mail.service';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { recordAudit } from '../entitlements/billing-audit';
import { amountText } from './catalogue.rules';
import { CheckoutService } from './checkout.service';
import { ACCEPT_ENDS_MS, ANSWER_ENDS_MS, AnswerRow, answerView, dayText, NOTICE_SPARE_DAYS, NoAnswer, noticeTexts, StripeTodo } from './price-change.rules';
import { StripeReader, StripeReadError } from './stripe-reader';
import { StripeWriter } from './stripe-writer';
import { SubscriptionManageService } from './subscription-manage.service';
import { isOpen, OPEN_STATUSES, StripeSubscription } from './subscription.rules';
import { ANSWER_SELECT, SubscriptionSyncService } from './subscription-sync.service';

type Tx = Prisma.TransactionClient;
const BATCH = 50;
const DAY_MS = 86_400_000;
export interface AnswerInput { id: number; newAmount: string; currency: string }
/** What came out of a step in Stripe, for the email. */
type Done = 'accepted' | 'kept' | 'off' | null;

/**
 * A higher price for subscribers (db change 035). The rule: nobody is charged more without a saved yes.
 * - The answer is saved first, in its own transaction. Only then Stripe is asked to change the price, from the next renewal on.
 * - Stripe not answering: tried again every few minutes. When the renewal comes first, it is charged at the old price.
 * - No, or no answer: the renewal goes off, or the old price stays, as the admin chose for this price change.
 * - An invoice of another amount than the one agreed to gives no Premium by itself and is shown to the admins (SubscriptionSyncService).
 */
@Injectable()
export class PriceChangeService {
  private readonly logger = new Logger('StripePriceChanges');

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly writer: StripeWriter,
    private readonly sync: SubscriptionSyncService,
    private readonly manage: SubscriptionManageService,
    private readonly checkout: CheckoutService,
    private readonly rate: RateLimiterService,
    private readonly mail: MailService,
    private readonly emails: NotificationEmailsService,
    private readonly notifications: NotificationsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ------------------------------------------------------------------ the student's answer

  /**
   * Yes or no, for the signed-in student. The amount shown must come back: a yes counts for that amount only. It can be changed until the
   * renewal. The answer is safe before Stripe is asked; `pending` says that Stripe still has to do it.
   */
  async answer(accountId: bigint, yes: boolean, input: AnswerInput) {
    if (!(await this.sync.priceChangesReady())) throw new AppError(404, 'NO_SUBSCRIPTION');
    this.rate.hit([[RATE_RULES.subscriptionPerAccount, String(accountId)]]);
    const saved = await this.sync.exclusive(accountId, async (tx): Promise<AppError | bigint> => {
      const [mine] = await tx.$queryRaw<{ subscription_id: bigint }[]>`
        SELECT r.subscription_id FROM billing_price_answers r JOIN billing_subscriptions s ON s.id = r.subscription_id WHERE r.id = ${input.id}::bigint AND s.account_id = ${accountId} AND s.livemode = ${this.sync.livemode()} FOR UPDATE OF r`;
      const row = mine && (await this.sync.openAnswer(tx, mine.subscription_id));
      if (!mine) return new AppError(404, 'NOT_FOUND');
      if (!row || row.id !== BigInt(input.id)) return new AppError(409, 'PRICE_CHANGE_CLOSED');
      const view = answerView(row);
      if (view.newAmount !== input.newAmount || view.currency !== input.currency.toUpperCase()) return new AppError(409, 'PRICE_CHANGE_DIFFERENT');
      if (row.status === (yes ? 'accepted' : 'declined')) return row.id;
      if (yes ? !view.actions.accept : !view.actions.decline) return new AppError(409, 'PRICE_CHANGE_CLOSED');
      const [s] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM billing_subscriptions WHERE id = ${row.subscription_id}`;
      if (!isOpen(s.status)) return new AppError(409, 'PRICE_CHANGE_CLOSED');
      if (yes && (await this.manage.isDisputed(tx, row.subscription_id))) return new AppError(409, 'RESUME_NOT_POSSIBLE');
      const todo: StripeTodo | null = yes ? 'price_and_renew' : row.no_answer === 'end' ? (row.status === 'accepted' ? 'back_and_stop' : 'stop') : row.status === 'accepted' ? 'back' : null;
      await tx.$executeRaw`
        UPDATE billing_price_answers SET status = ${yes ? 'accepted' : 'declined'}, answered_at = now(), accepted_at = CASE WHEN ${yes} THEN now() ELSE accepted_at END, stripe_todo = ${todo}, stripe_done_at = NULL, last_error = NULL, updated_at = now()
        WHERE id = ${row.id}`;
      // The proof, in the log that cannot be changed: who, when, and to which words.
      await recordAudit(tx, {
        actor: { type: 'student', id: accountId }, action: yes ? 'price_change.accepted' : 'price_change.declined', accountId, target: { type: 'billing_price_answer', id: row.id }, before: { status: row.status },
        after: { oldAmount: row.old_amount, newAmount: row.new_amount, currency: row.currency, from: row.effective_at, ...(yes ? { statement: row.statement } : {}) },
      });
      return row.id;
    });
    // Thrown here, not inside: nothing of it is about Stripe.
    if (saved instanceof AppError) throw saved;
    await this.perform(saved, accountId);
    return this.checkout.subscription(accountId);
  }

  // ------------------------------------------------------------------ Stripe

  /** Does in Stripe what the answer needs. false: not done yet, it is tried again. */
  async perform(answerId: bigint, accountId: bigint): Promise<boolean> {
    try {
      const done = await this.sync.exclusive(accountId, async (tx): Promise<{ what: Done; row: AnswerRow; note?: string } | null> => {
        const [row] = await tx.$queryRaw<AnswerRow[]>`${ANSWER_SELECT} WHERE r.id = ${answerId} FOR UPDATE OF r`;
        if (!row?.stripe_todo) return null;
        if (row.stripe_todo === 'price' || row.stripe_todo === 'price_and_renew') return { row, what: await this.newPrice(tx, row, row.stripe_todo === 'price_and_renew') };
        return { row, ...(await this.oldPriceOrStop(tx, row)) };
      });
      if (done?.what) await this.tell(done.row, done.what, done.note);
      return true;
    } catch (e) {
      const message = (e as Error).message;
      this.logger.error(`Price answer ${answerId} is not done in Stripe yet, tried again: ${message}`);
      await this.prisma.$executeRaw`UPDATE billing_price_answers SET last_error = ${message.slice(0, 300)}, updated_at = now() WHERE id = ${answerId}`;
      return false;
    }
  }

  private read(row: AnswerRow): Promise<StripeSubscription> {
    return this.stripe.get<StripeSubscription>(`subscriptions/${row.stripe_id}`, { expand: ['latest_invoice'] });
  }

  private async newPrice(tx: Tx, row: AnswerRow, renew: boolean): Promise<Done> {
    const s = await this.read(row);
    const [item] = s.items.data;
    const renews = !s.cancel_at_period_end && s.cancel_at === null;
    if (!isOpen(s.status)) return this.close(tx, row, 'ended');
    const samePeriod = item.current_period_end * 1000 === row.effective_at.getTime();
    if (item.price.id !== row.to_stripe || (renew && !renews)) {
      // The renewal came first: it was charged at the old price, and this yes was for that renewal only.
      if (!samePeriod || row.effective_at.getTime() - ACCEPT_ENDS_MS / 2 <= Date.now()) return this.close(tx, row, 'missed');
      const invoice = s.latest_invoice && typeof s.latest_invoice === 'object' ? s.latest_invoice : null;
      const usual = s.status === 'active' && invoice?.status === 'paid' && s.items.data.length === 1 && !s.schedule && (item.price.id === row.from_stripe || item.price.id === row.to_stripe) && (renews || s.cancel_at_period_end);
      if (!usual) throw new Error('The subscription in Stripe is not as it was when the student was asked');
      await this.writer.setPrice(s.id, { itemId: item.id, priceId: row.to_stripe, ...(renew && !renews ? { renews: true as const } : {}) }, randomUUID());
      const now = await this.read(row);
      const after = now.latest_invoice && typeof now.latest_invoice === 'object' ? now.latest_invoice.id : null;
      // Stripe says that nothing is charged for this. If it ever were, an admin must know.
      if (after !== invoice?.id || now.items.data[0].current_period_end !== item.current_period_end) this.logger.error(`Stripe made an invoice or moved the renewal of subscription ${row.subscription_id} when its price changed`);
    }
    await this.done(tx, row, 'price_change.applied');
    await this.sync.save(tx, s.id, { type: 'student', id: row.account_id });
    return 'accepted';
  }

  private async oldPriceOrStop(tx: Tx, row: AnswerRow): Promise<{ what: Done; note?: string }> {
    const actor = row.status === 'declined' ? ({ type: 'student', id: row.account_id } as const) : ({ type: 'system' } as const);
    let what: Done = null;
    let note: string | undefined;
    // First what protects the student: no renewal.
    if (row.stripe_todo !== 'back') what = (await this.manage.turnOff(tx, row.account_id, actor)) ? 'off' : null;
    if (row.stripe_todo !== 'stop') {
      const s = await this.read(row);
      const [item] = s.items.data;
      if (isOpen(s.status) && item.price.id === row.to_stripe) {
        try {
          await this.writer.setPrice(s.id, { itemId: item.id, priceId: row.from_stripe }, randomUUID());
        } catch (e) {
          if (!(e instanceof StripeReadError) || e.status < 400 || e.status >= 500 || e.status === 409 || e.status === 429) throw e;
          // The old price was archived in Stripe. Never the new one without a yes: then the renewal goes off.
          this.logger.warn(`The old price of subscription ${row.subscription_id} cannot be set again: ${e.message}`);
          if (row.stripe_todo === 'back' && (await this.manage.turnOff(tx, row.account_id, actor))) [what, note] = ['off', 'The old price is no longer available, so renewal was turned off.'];
        }
      }
      if (row.stripe_todo === 'back') what ??= 'kept';
    }
    await this.done(tx, row, 'price_change.not_applied');
    await this.sync.save(tx, row.stripe_id, actor);
    return { what, note };
  }

  private async done(tx: Tx, row: AnswerRow, action: string): Promise<void> {
    await tx.$executeRaw`UPDATE billing_price_answers SET stripe_todo = NULL, stripe_done_at = now(), last_error = NULL, updated_at = now() WHERE id = ${row.id}`;
    await recordAudit(tx, { actor: { type: 'system' }, action, accountId: row.account_id, target: { type: 'billing_price_answer', id: row.id }, after: { did: row.stripe_todo } });
  }

  private async close(tx: Tx, row: AnswerRow, status: 'ended' | 'missed'): Promise<null> {
    await tx.$executeRaw`UPDATE billing_price_answers SET status = ${status}, stripe_todo = NULL, updated_at = now() WHERE id = ${row.id}`;
    await recordAudit(tx, { actor: { type: 'system' }, action: `price_change.${status}`, accountId: row.account_id, target: { type: 'billing_price_answer', id: row.id }, before: { status: row.status }, after: { status } });
    await this.sync.save(tx, row.stripe_id, { type: 'system' });
    return null;
  }

  // ------------------------------------------------------------------ regular work

  /** Every few minutes: what Stripe has not done, answers whose time is over, reminders and new notices. */
  async work(): Promise<void> {
    if (!this.stripe.key() || !(await this.sync.priceChangesReady())) return;
    const livemode = this.sync.livemode();
    const ofMode = Prisma.sql`subscription_id IN (SELECT id FROM billing_subscriptions WHERE livemode = ${livemode})`;
    await this.prisma.$executeRaw`
      UPDATE billing_price_answers SET status = 'ended', updated_at = now() WHERE status IN ('preparing', 'asked') AND ${ofMode} AND NOT EXISTS (SELECT 1 FROM billing_subscriptions s WHERE s.id = subscription_id AND s.status = ANY(${OPEN_STATUSES}::text[]))`;
    // Too late to tell, or this server stood still until the renewal: that one kept the old price.
    await this.prisma.$executeRaw`
      UPDATE billing_price_answers r SET status = 'missed', updated_at = now() WHERE ${ofMode} AND ((status = 'asked' AND effective_at <= now())
        OR (status = 'preparing' AND effective_at < now() + (SELECT notice_days FROM billing_price_changes c WHERE c.id = r.change_id) * interval '1 day'))`;

    const todo = await this.prisma.$queryRaw<{ id: bigint; account_id: bigint }[]>`SELECT r.id, s.account_id FROM billing_price_answers r JOIN billing_subscriptions s ON s.id = r.subscription_id WHERE r.stripe_todo IS NOT NULL AND s.livemode = ${livemode} ORDER BY r.updated_at LIMIT ${BATCH}`;
    for (const r of todo) await this.perform(r.id, r.account_id);

    const over = await this.prisma.$queryRaw<{ id: bigint; account_id: bigint }[]>`SELECT r.id, s.account_id FROM billing_price_answers r JOIN billing_subscriptions s ON s.id = r.subscription_id WHERE r.status = 'asked' AND r.answer_by <= now() AND s.livemode = ${livemode} ORDER BY r.effective_at LIMIT ${BATCH}`;
    for (const r of over) await this.each(`No answer ${r.id}`, () => this.timeOver(r.id, r.account_id));

    await this.remind(14, livemode);
    await this.remind(3, livemode);
    await this.notices(livemode);
  }

  private async each(what: string, work: () => Promise<unknown>): Promise<void> {
    await work().catch((e: unknown) => this.logger.warn(`${what}: ${(e as Error).message}`));
  }

  private async timeOver(id: bigint, accountId: bigint): Promise<void> {
    const over = await this.sync.exclusive(accountId, async (tx) => {
      const [row] = await tx.$queryRaw<AnswerRow[]>`${ANSWER_SELECT} WHERE r.id = ${id} AND r.status = 'asked' FOR UPDATE OF r`;
      if (!row) return false;
      await tx.$executeRaw`UPDATE billing_price_answers SET status = 'no_answer', stripe_todo = ${row.no_answer === 'end' ? 'stop' : null}, updated_at = now() WHERE id = ${id}`;
      await recordAudit(tx, { actor: { type: 'system' }, action: 'price_change.no_answer', accountId, target: { type: 'billing_price_answer', id }, before: { status: 'asked' }, after: { status: 'no_answer', renewal: row.no_answer === 'end' ? 'off' : 'old price' } });
      return true;
    });
    if (over) await this.perform(id, accountId);
  }

  // ------------------------------------------------------------------ notices and reminders

  /**
   * Who is told now: subscribers of the old price whose renewal is `notice_days` to `notice_days` + 7 days away. One that is nearer when a
   * change starts keeps the old price for that renewal and is asked before the next one.
   */
  private async notices(livemode: boolean): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ change_id: bigint; id: bigint; stripe_id: string; account_id: bigint }[]>`
      SELECT c.id AS change_id, s.id, s.stripe_id, s.account_id
      FROM billing_price_changes c JOIN billing_subscriptions s ON s.price_id = c.from_price_id JOIN billing_prices t ON t.id = c.to_price_id JOIN accounts a ON a.id = s.account_id
      WHERE c.status = 'running' AND c.livemode = ${livemode} AND s.livemode = ${livemode} AND t.stripe_active AND t.deleted_at IS NULL AND ${this.canBeAsked()}
        AND s.current_period_end >= now() + c.notice_days * interval '1 day' AND s.current_period_end <= now() + (c.notice_days + ${NOTICE_SPARE_DAYS}::int) * interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM billing_price_answers r WHERE r.change_id = c.id AND r.subscription_id = s.id AND (r.status NOT IN ('missed', 'preparing') OR (r.effective_at = s.current_period_end AND (r.status = 'missed' OR r.notice_tried_at > now() - interval '1 hour'))))
      ORDER BY s.current_period_end LIMIT ${BATCH}`;
    for (const r of rows) await this.each(`Price notice for subscription ${r.id}`, () => this.notice(r));
  }

  /** Renews, is paid, and nothing about it waits for an admin, a bank or a blocked account. */
  private canBeAsked(): Prisma.Sql {
    return Prisma.sql`(s.status = 'active' AND s.access_phase = 'paid' AND s.cancel_at IS NULL AND s.review_reason IS NULL AND s.renewal_off_requested_at IS NULL AND a.status IS DISTINCT FROM 1 AND a.status IS DISTINCT FROM 2 AND a.is_blacklisted IS NOT TRUE
      AND NOT EXISTS (SELECT 1 FROM billing_disputes d WHERE d.subscription_id = s.id AND d.status NOT IN ('won', 'warning_closed')))`;
  }

  private async notice(r: { change_id: bigint; id: bigint; stripe_id: string; account_id: bigint }): Promise<void> {
    // The date and the price come from Stripe now, not from yesterday.
    await this.sync.syncSubscription(r.stripe_id);
    const [f] = await this.prisma.$queryRaw<{ period_end: Date; notice_days: number; no_answer: NoAnswer; plan: string; old_amount: bigint; new_amount: bigint; currency: string; interval: string; interval_count: number }[]>`
      SELECT s.current_period_end AS period_end, c.notice_days, c.no_answer, b.name AS plan, f.unit_amount AS old_amount, t.unit_amount AS new_amount, t.currency, t.recurring_interval AS interval, t.interval_count
      FROM billing_subscriptions s JOIN billing_price_changes c ON c.id = ${r.change_id} AND c.from_price_id = s.price_id JOIN billing_prices f ON f.id = c.from_price_id JOIN billing_prices t ON t.id = c.to_price_id JOIN billing_products b ON b.id = t.product_id JOIN accounts a ON a.id = s.account_id
      WHERE s.id = ${r.id} AND c.status = 'running' AND ${this.canBeAsked()}`;
    if (!f || f.period_end.getTime() < Date.now() + f.notice_days * DAY_MS) return;
    const answerBy = new Date(f.period_end.getTime() - ANSWER_ENDS_MS);
    const text = noticeTexts({ plan: f.plan, oldAmount: Number(f.old_amount), newAmount: Number(f.new_amount), currency: f.currency, interval: f.interval, intervalCount: f.interval_count, effectiveAt: f.period_end, answerBy, noAnswer: f.no_answer });
    // One server takes it. One whose email failed is taken again after an hour.
    const [claimed] = await this.prisma.$queryRaw<{ id: bigint }[]>`
      INSERT INTO billing_price_answers AS r (change_id, subscription_id, effective_at, answer_by, old_amount, new_amount, currency, language, notice_text, statement)
      VALUES (${r.change_id}, ${r.id}, ${f.period_end}, ${answerBy}, ${f.old_amount}, ${f.new_amount}, ${f.currency}, 'en', ${text.notice}, ${text.statement})
      ON CONFLICT (change_id, subscription_id, effective_at) DO UPDATE SET notice_tried_at = now(), notice_text = EXCLUDED.notice_text, statement = EXCLUDED.statement WHERE r.status = 'preparing' AND r.notice_tried_at <= now() - interval '1 hour'
      RETURNING id`;
    if (!claimed || !(await this.send(r.account_id, 'premium-price-change', text.notice))) return;
    // Only now the student is asked: a notice that was not sent is no notice.
    await this.prisma.$transaction(async (tx) => {
      if (!(await tx.$executeRaw`UPDATE billing_price_answers SET status = 'asked', notice_sent_at = now(), updated_at = now() WHERE id = ${claimed.id} AND status = 'preparing'`)) return;
      await recordAudit(tx, { actor: { type: 'system' }, action: 'price_change.asked', accountId: r.account_id, target: { type: 'billing_price_answer', id: claimed.id }, after: { oldAmount: f.old_amount, newAmount: f.new_amount, currency: f.currency, from: f.period_end, answerBy, text: text.notice } });
      await this.notifications.add(tx, [{ accountId: r.account_id, kind: 'price_question', key: `price_question:${claimed.id}`, data: { reminder: false, from: f.period_end.toISOString() } }]);
    });
  }

  private async remind(days: 14 | 3, livemode: boolean): Promise<void> {
    const column = days === 14 ? Prisma.sql`reminder_14_at` : Prisma.sql`reminder_3_at`;
    const rows = await this.prisma.$queryRaw<{ id: bigint; account_id: bigint; text: string; from: Date }[]>`
      UPDATE billing_price_answers r SET ${column} = now() FROM billing_subscriptions s
      WHERE s.id = r.subscription_id AND s.livemode = ${livemode} AND s.cancel_at IS NULL AND r.id IN (
        SELECT id FROM billing_price_answers WHERE status = 'asked' AND ${column} IS NULL AND answer_by > now() AND effective_at <= now() + ${days}::int * interval '1 day' AND effective_at > now() + ${days === 14 ? 3 : 0}::int * interval '1 day' LIMIT ${BATCH})
      RETURNING r.id, s.account_id, r.notice_text AS text, r.effective_at AS from`;
    for (const r of rows) {
      if (await this.send(r.account_id, 'premium-price-reminder', r.text)) await this.notifications.addSafely([{ accountId: r.account_id, kind: 'price_question', key: `price_question:${r.id}:${days}`, data: { reminder: true, from: r.from.toISOString() } }]);
      else await this.prisma.$executeRaw`UPDATE billing_price_answers SET ${column} = NULL WHERE id = ${r.id}`;
    }
  }

  // ------------------------------------------------------------------ email

  /** What was done, in writing. An email that fails is logged: the answer itself is saved. */
  private async tell(row: AnswerRow, what: Exclude<Done, null>, note?: string): Promise<void> {
    if (what === 'off') return this.manage.tell(row.account_id, 'renewal_off', note ?? (row.status === 'no_answer' ? 'You did not answer about the new price, so renewal was turned off.' : 'You did not accept the new price, so renewal was turned off.'));
    const amount = (n: bigint) => `${amountText(Number(n), row.currency)} ${row.currency.toUpperCase()}`;
    const detail = what === 'accepted'
      ? `You accepted the new price: ${amount(row.new_amount)} instead of ${amount(row.old_amount)}, from ${dayText(row.effective_at)}. Nothing was charged today. You can change your answer until then.`
      : `Your price stays ${amount(row.old_amount)}. Nothing was charged today.`;
    if (!(await this.send(row.account_id, 'premium-price-answer', detail))) this.logger.warn(`Price answer email for account ${row.account_id} not sent`);
  }

  private async send(accountId: bigint, template: EmailName, detail: string): Promise<boolean> {
    const [a] = await this.prisma.$queryRaw<{ email: string; name: string | null }[]>`SELECT email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name FROM accounts a WHERE id = ${accountId} AND status IS DISTINCT FROM 2`;
    // To the page, never an address that answers by itself: mail programs open links.
    // The notice and its reminders have a rule of their own: nobody was asked before the mail server took the email, and each is tried again every
    // hour (notices, remind). So they do not go through the queue; the answer does.
    if (a && template === 'premium-price-answer') return this.emails.deliver({ template, accountId, to: a.email, values: { name: a.name?.trim() || 'there', detail } });
    return !!a && this.mail.sendTemplate(a.email, template, { name: a.name?.trim() || 'there', url: `${this.env.app.webUrl}${this.env.app.checkoutPath}`, validFor: '', detail });
  }
}
