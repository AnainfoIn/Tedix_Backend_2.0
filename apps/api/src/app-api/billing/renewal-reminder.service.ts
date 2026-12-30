import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { appPages } from '../../notifications/email-links';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { dayText } from '../../notifications/notification-types';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { amountText } from './catalogue.rules';
import { StripeReader } from './stripe-reader';
import { SubscriptionSyncService } from './subscription-sync.service';

type Tx = Prisma.TransactionClient;

const EVERY_MS = 10 * 60_000;
/** A subscription that Stripe could not answer about is asked again after an hour. */
const AGAIN_MS = 3_600_000;
export const REMIND_DAYS = 14;
/** Too late to be a reminder: a server that was down does not send one on the last day. */
const NOT_LATER_THAN_DAYS = 2;
const BATCH = 50;

interface Due {
  id: bigint; stripe_id: string; account_id: bigint; period_end: Date; amount: bigint; currency: string; email: string; name: string | null;
}

/**
 * "Your Premium renews soon": Tedix tells it itself, in the app and by email, 14 days before a plan of 6 months or longer renews (Stripe's own
 * "Send emails about upcoming renewals" stays off, in Test and in Live, or students get two).
 *
 * Safe: the date, the price and that it still renews are read from Stripe right before; the key is the subscription and the day it renews, so there
 * is one reminder per renewal, whatever runs twice or on several servers; and an email that had to wait is checked again before it goes out
 * (NotificationEmailsService). Not for a renewal whose new price still waits for an answer: that question has its own reminders. Nothing is written to Stripe.
 */
@Injectable()
export class RenewalReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('RenewalReminders');
  private readonly tried = new Map<bigint, number>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeReader,
    private readonly sync: SubscriptionSyncService,
    private readonly emails: NotificationEmailsService,
    private readonly notifications: NotificationsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Tests call work() themselves. */
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.work(), EVERY_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  work(): Promise<void> {
    this.running ??= this.round()
      .catch((e: unknown) => this.logger.warn(`Renewal reminders: ${(e as Error).message}`))
      .finally(() => (this.running = undefined));
    return this.running;
  }

  private async round(): Promise<void> {
    if (!this.stripe.key() || !(await this.emails.ready()) || !(await this.sync.disputesReady())) return;
    const skip = [...this.tried].filter(([, at]) => Date.now() - at < AGAIN_MS).map(([id]) => id);
    for (const [id, at] of this.tried) if (Date.now() - at >= AGAIN_MS) this.tried.delete(id);
    for (const d of await this.due(this.prisma, Prisma.sql`s.id <> ALL(${skip}::bigint[])`)) {
      this.tried.set(d.id, Date.now());
      try {
        await this.sync.syncSubscription(d.stripe_id);
        await this.remind(d.id);
      } catch (e) {
        this.logger.warn(`Subscription ${d.id} is asked again in an hour: ${(e as Error).message}`);
      }
    }
  }

  /** Renews within the window, for certain, and nobody was reminded of this renewal. */
  private async due(db: Tx | PrismaService, which: Prisma.Sql): Promise<Due[]> {
    const noQuestion = (await this.sync.priceChangesReady())
      ? Prisma.sql`NOT EXISTS (SELECT 1 FROM billing_price_answers q WHERE q.subscription_id = s.id AND q.status IN ('preparing', 'asked') AND q.effective_at > now())`
      : Prisma.sql`true`;
    return db.$queryRaw<Due[]>`
      SELECT s.id, s.stripe_id, s.account_id, s.current_period_end AS period_end, p.unit_amount AS amount, p.currency, a.email,
             (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name
      FROM billing_subscriptions s JOIN billing_prices p ON p.id = s.price_id JOIN accounts a ON a.id = s.account_id
      WHERE ${which} AND s.livemode = ${this.sync.livemode()} AND s.status = 'active' AND s.access_phase = 'paid' AND s.cancel_at IS NULL AND s.renewal_off_requested_at IS NULL
        AND (s.review_reason IS NULL OR s.review_reason = 'duplicate') AND a.status IS DISTINCT FROM 2
        AND (p.recurring_interval = 'year' OR (p.recurring_interval = 'month' AND p.interval_count >= 6))
        AND s.current_period_end > now() + ${NOT_LATER_THAN_DAYS}::int * interval '1 day' AND s.current_period_end <= now() + ${REMIND_DAYS}::int * interval '1 day'
        AND ${noQuestion} AND NOT EXISTS (SELECT 1 FROM notification_emails e WHERE e.dedupe_key = ${KEY})
      ORDER BY s.current_period_end LIMIT ${BATCH}`;
  }

  /** The caller has just read the subscription from Stripe. */
  private async remind(id: bigint): Promise<void> {
    const ids = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM billing_subscriptions WHERE id = ${id} FOR UPDATE`;
      const [d] = await this.due(tx, Prisma.sql`s.id = ${id}`);
      if (!d) return [];
      // The price of the next period: the new one, once the student agreed to it.
      const answer = await this.sync.openAnswer(tx, d.id);
      const amount = `${amountText(Number(answer?.status === 'accepted' ? answer.new_amount : d.amount), d.currency)} ${d.currency.toUpperCase()}`;
      const key = `premium_renews:${d.id}:${d.period_end.toISOString().slice(0, 10)}`;
      // The email goes also to a suspended account whose renewal was kept: it is charged. The app shows nothing there.
      const emails = await this.emails.enqueue(tx, [{
        key, template: 'premium-renews-soon', accountId: d.account_id, to: d.email, expiresAt: d.period_end, about: { subscriptionId: d.id.toString(), periodEnd: d.period_end.toISOString() },
        values: { name: d.name?.trim() || 'there', url: appPages(this.env.app.webUrl).subscription, detail: `On ${dayText(d.period_end)} we charge ${amount} for the next period.` },
      }]);
      if (emails.length) await this.notifications.add(tx, [{ accountId: d.account_id, kind: 'premium_renews', key, data: { on: d.period_end.toISOString(), amount } }]);
      return emails;
    });
    await this.emails.sendNow(ids);
  }
}

const KEY = Prisma.sql`'premium_renews:' || s.id || ':' || to_char(s.current_period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
