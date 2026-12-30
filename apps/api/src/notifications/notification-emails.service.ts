import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EmailName, EmailValues, renderEmail } from '../mail/email-templates';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { PrizeKey } from './notification-types';
import { prizeStates } from './prize-states';
import { notificationsReady } from './ready';

type Db = Prisma.TransactionClient | PrismaService;

const SWEEP_MS = 15_000;
/** The wait after each failed try: 6 tries in about 15 hours. */
export const RETRY_AFTER_SECONDS = [60, 5 * 60, 30 * 60, 2 * 3600, 12 * 3600] as const;
export const MAX_ATTEMPTS = RETRY_AFTER_SECONDS.length + 1;
/** A server that stopped while sending: its email is taken again. Longer than nodemailer waits for a mail server. */
const LOST_AFTER = Prisma.raw(`interval '30 minutes'`);

export interface QueuedEmail {
  /** One email per key, ever. Without it every call sends one (the password was changed again). */
  key?: string;
  template: EmailName;
  /** An account: its address and name are read now, unless `to` / `values.name` say otherwise. */
  accountId?: bigint;
  adminUserId?: bigint;
  announcementId?: bigint;
  to?: string;
  /** Never a private link: these are stored. */
  values?: Partial<EmailValues>;
  /** Of no use after this: cancelled. */
  expiresAt?: Date;
  /** Checked right before sending (STILL_TRUE): what the email is about. */
  about?: { subscriptionId?: string; periodEnd?: string; prizes?: PrizeKey[] };
}

interface EmailRow {
  id: bigint; template: EmailName; recipient: string; payload: { values: Partial<EmailValues>; about?: QueuedEmail['about'] }; attempts: number; announcement_id: bigint | null; expired: boolean;
}

/**
 * The emails of notifications: saved first (with what happened, in its transaction), then sent, and tried again when sending fails. Without db change
 * 038 they are sent at once, as before. Emails with a private link (verify, reset, confirm, parent) never come here.
 *
 * One email is taken at a time (FOR UPDATE SKIP LOCKED), so several servers share the work and none is sent twice. The one exception: a server that
 * stops after the mail server took the email and before that is saved; it is then sent once more.
 */
@Injectable()
export class NotificationEmailsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('NotificationEmails');
  private timer?: NodeJS.Timeout;
  private running?: Promise<number>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /** Tests call work() themselves. */
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.work().catch((e: unknown) => this.logger.warn(`Emails: ${(e as Error).message}`)), SWEEP_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running?.catch(() => undefined);
  }

  ready(): Promise<boolean> {
    return notificationsReady(this.prisma);
  }

  // ------------------------------------------------------------------ in

  /** Saves emails, in the caller's transaction. Answers the ids of the new ones: a key that is there already adds nothing. */
  async enqueue(db: Db, emails: QueuedEmail[]): Promise<bigint[]> {
    if (!emails.length || !(await this.ready())) return [];
    const rows = emails.map((e) => ({
      key: e.key ?? null, template: e.template, account_id: e.accountId?.toString() ?? null, admin_user_id: e.adminUserId?.toString() ?? null, announcement_id: e.announcementId?.toString() ?? null,
      recipient: e.to ?? null, payload: { values: e.values ?? {}, ...(e.about ? { about: e.about } : {}) }, expires_at: e.expiresAt?.toISOString() ?? null,
    }));
    const saved = await db.$queryRaw<{ id: bigint }[]>`
      INSERT INTO notification_emails (dedupe_key, template, account_id, admin_user_id, announcement_id, recipient, payload, expires_at)
      SELECT x.key, x.template, x.account_id, x.admin_user_id, x.announcement_id, COALESCE(x.recipient, a.email),
             CASE WHEN x.payload->'values' ? 'name' THEN x.payload ELSE jsonb_set(x.payload, '{values,name}', to_jsonb(COALESCE(NULLIF(btrim(p.user_name), ''), 'there'))) END, x.expires_at
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
             AS x(key text, template text, account_id bigint, admin_user_id bigint, announcement_id bigint, recipient text, payload jsonb, expires_at timestamptz)
      LEFT JOIN accounts a ON a.id = x.account_id
      LEFT JOIN LATERAL (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE COALESCE(x.recipient, a.email) IS NOT NULL AND COALESCE(x.recipient, a.email) NOT ILIKE '%.invalid'
      ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id`;
    return saved.map((r) => r.id);
  }

  /**
   * Outside a transaction: saves one email and tries it at once. true: sent, or saved to be tried again. Without 038: sent as before, true only
   * when the mail server took it.
   */
  async deliver(email: QueuedEmail & { to: string; values: Partial<EmailValues> & { name: string } }): Promise<boolean> {
    if (!(await this.ready())) return this.mail.sendTemplate(email.to, email.template, valuesOf(email.values));
    const [id] = await this.enqueue(this.prisma, [email]);
    if (id !== undefined) await this.sendNow([id]);
    return true;
  }

  /** The first try of emails just saved, without waiting for the timer. Never throws: the timer tries them again. */
  async sendNow(ids: bigint[]): Promise<void> {
    for (const id of ids) {
      try {
        const row = await this.take(id);
        if (row) await this.send(row);
      } catch (e) {
        this.logger.warn(`Email ${id} is tried again: ${(e as Error).message}`);
      }
    }
  }

  // ------------------------------------------------------------------ out

  /** Sends what is due, one after the other. Several calls at once share one round. */
  work(max = 200): Promise<number> {
    this.running ??= this.round(max).finally(() => (this.running = undefined));
    return this.running;
  }

  private async round(max: number): Promise<number> {
    if (!(await this.ready())) return 0;
    let done = 0;
    while (done < max) {
      const row = await this.take();
      if (!row) break;
      await this.send(row);
      done++;
    }
    return done;
  }

  /** Takes one that is due, for this server alone. What a single student waits for comes before an announcement to many. */
  private async take(id?: bigint): Promise<EmailRow | null> {
    const [row] = await this.prisma.$queryRaw<EmailRow[]>`
      UPDATE notification_emails e SET status = 'sending', attempts = e.attempts + 1, locked_at = now(), updated_at = now()
      WHERE e.id = (
        SELECT id FROM notification_emails WHERE ${id === undefined ? Prisma.sql`true` : Prisma.sql`id = ${id}`}
          AND ((status = 'pending' AND next_attempt_at <= now()) OR (status = 'sending' AND locked_at < now() - ${LOST_AFTER}))
        ORDER BY (announcement_id IS NOT NULL), next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING e.id, e.template, e.recipient, e.payload, e.attempts, e.announcement_id, COALESCE(e.expires_at <= now(), false) AS expired`;
    return row ?? null;
  }

  private async send(row: EmailRow): Promise<void> {
    if (row.expired || !(await this.stillTrue(row))) {
      await this.prisma.$executeRaw`UPDATE notification_emails SET status = 'cancelled', last_error = ${row.expired ? 'Too late to be of use' : 'No longer true'}, updated_at = now() WHERE id = ${row.id}`;
      return;
    }
    let result: Awaited<ReturnType<MailService['attempt']>>;
    try {
      result = await this.mail.attempt({ to: row.recipient, ...renderEmail(row.template, valuesOf(row.payload.values), this.mail.brand()) });
    } catch (e) {
      this.logger.error(`Email ${row.id} (${row.template}): ${(e as Error).message}`);
      result = { sent: false, reason: 'The email could not be written', final: true };
    }
    // The address of a deleted account is not kept once its last email is out.
    if (row.template === 'account-deleted' && (result.sent || result.final || row.attempts >= MAX_ATTEMPTS)) {
      await this.prisma.$executeRaw`DELETE FROM notification_emails WHERE id = ${row.id}`;
      return;
    }
    if (result.sent) {
      await this.prisma.$executeRaw`UPDATE notification_emails SET status = 'sent', sent_at = now(), last_error = NULL, updated_at = now() WHERE id = ${row.id}`;
      return;
    }
    const wait = RETRY_AFTER_SECONDS[row.attempts - 1];
    const over = result.final || wait === undefined;
    if (over) this.logger.error(`Email ${row.id} (${row.template}) given up after ${row.attempts} tries: ${result.reason}`);
    await this.prisma.$executeRaw`
      UPDATE notification_emails SET status = ${over ? 'failed' : 'pending'}, last_error = ${result.reason}, next_attempt_at = now() + ${wait ?? 0}::int * interval '1 second', updated_at = now() WHERE id = ${row.id}`;
  }

  /** An email that waited can have become wrong: the renewal was switched off, the prize was claimed, the announcement was withdrawn. */
  private async stillTrue(row: EmailRow): Promise<boolean> {
    if (row.announcement_id !== null) {
      const [a] = await this.prisma.$queryRaw<{ ok: boolean }[]>`SELECT (withdrawn_at IS NULL AND stopped_at IS NULL) AS ok FROM unified_notifications WHERE id = ${row.announcement_id}`;
      return !!a?.ok;
    }
    const about = row.payload.about;
    if (about?.subscriptionId && about.periodEnd) {
      const [s] = await this.prisma.$queryRaw<{ ok: boolean }[]>`
        SELECT (status = 'active' AND cancel_at IS NULL AND renewal_off_requested_at IS NULL AND current_period_end = ${about.periodEnd}::timestamptz) AS ok FROM billing_subscriptions WHERE id = ${BigInt(about.subscriptionId)}`;
      return !!s?.ok;
    }
    if (about?.prizes) {
      const states = await prizeStates(this.prisma, this.prisma, about.prizes);
      return [...states.values()].some((p) => p.status === 'to_claim');
    }
    return true;
  }

  // ------------------------------------------------------------------ Admin

  /** Tries the failed emails of an announcement again, from the start. Answers how many. */
  async retryFailed(announcementId: bigint): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE notification_emails SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL, updated_at = now() WHERE announcement_id = ${announcementId} AND status = 'failed'`;
  }
}

const valuesOf = (v: Partial<EmailValues>): EmailValues => ({ url: '', validFor: '', ...v, name: v.name?.trim() || 'there' });
