import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RECEIVES, SWITCH_ON } from './audience';
import { Screen } from './notification-types';
import { NewNotification, NotificationsService } from './notifications.service';

const EVERY_MS = 20_000;
const BATCH = 500;

/** unified_notifications.targeting_settings: names, as the old page saved them. */
export interface Audience {
  country: string[];
  city: string[];
  school: string[];
  grade: string[];
  premium_status: string[];
}
export interface Content {
  title: string;
  text: string;
  button: string | null;
  screen: Screen | null;
}

/**
 * Who gets an announcement, as a condition on the account `a` with its profile `p`: everybody who matches EVERY choice, and the accounts added by
 * hand. News only with the Notifications switch on. No country and no account: nobody.
 */
export function announcementAudience(t: Audience, accountIds: number[], type: 'news' | 'service'): Prisma.Sql {
  const premium = t.premium_status.includes('premium') === t.premium_status.includes('free')
    ? Prisma.sql`true`
    : t.premium_status.includes('premium')
      ? Prisma.sql`(a.payment_premium IS TRUE OR a.learning_premium IS TRUE)`
      : Prisma.sql`(a.payment_premium IS NOT TRUE AND a.learning_premium IS NOT TRUE)`;
  const one = (column: string, values: string[]) => (values.length ? Prisma.sql`${Prisma.raw(column)} = ANY(${values}::text[])` : Prisma.sql`true`);
  const matches = t.country.length
    ? Prisma.sql`(COALESCE(p.country_id, p.app_country_id) IN (SELECT id FROM account_block_countries WHERE name = ANY(${t.country}::text[]))
        AND ${one('p.city', t.city)} AND ${one('p.school', t.school)} AND ${one('p.grade', t.grade)} AND ${premium})`
    : Prisma.sql`false`;
  return Prisma.sql`(${matches} OR a.id = ANY(${accountIds}::bigint[])) AND ${RECEIVES} AND ${type === 'news' ? SWITCH_ON : Prisma.sql`true`}`;
}

export const AUDIENCE_FROM = Prisma.sql`accounts a LEFT JOIN LATERAL (SELECT * FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true`;

/**
 * Sends the announcements whose time has come, in batches in the order of the accounts, each batch in one transaction with how far it came: a server
 * that stops goes on where it was, and two servers never send the same batch. Only announcements made in the 2.0 page (message_type is set).
 */
@Injectable()
export class AnnouncementSenderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Announcements');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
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
      .catch((e: unknown) => this.logger.warn(`Announcements: ${(e as Error).message}`))
      .finally(() => (this.running = undefined));
    return this.running;
  }

  private async round(): Promise<void> {
    if (!(await this.notifications.ready())) return;
    await this.prisma.$executeRaw`
      UPDATE unified_notifications SET status = 'sending', sending_started_at = now(), updated_at = (now() AT TIME ZONE 'UTC')
      WHERE message_type IS NOT NULL AND status = 'scheduled' AND schedule_time <= (now() AT TIME ZONE 'UTC')`;
    const sending = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM unified_notifications WHERE message_type IS NOT NULL AND status = 'sending' ORDER BY sending_started_at, id`;
    for (const { id } of sending) {
      try {
        while (await this.batch(id));
      } catch (e) {
        this.logger.error(`Announcement ${id} goes on in a moment: ${(e as Error).message}`);
      }
    }
  }

  /** true: there is more. */
  private async batch(id: bigint, size = BATCH): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        const [n] = await tx.$queryRaw<{ message_type: 'news' | 'service'; targeting_settings: unknown; account_ids: unknown; email: boolean | null; last_account_id: bigint | null }[]>`
          SELECT message_type, targeting_settings, account_ids, email, last_account_id FROM unified_notifications WHERE id = ${id} AND status = 'sending' FOR UPDATE SKIP LOCKED`;
        // Stopped or withdrawn meanwhile, or another server has it.
        if (!n) return false;
        const content = await contentOf(tx, id);
        const accounts = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT a.id FROM ${AUDIENCE_FROM} WHERE a.id > ${n.last_account_id ?? 0n} AND ${announcementAudience(audienceOf(n.targeting_settings), idsOf(n.account_ids), n.message_type)} ORDER BY a.id LIMIT ${size}`;
        const email = n.message_type === 'service' && !!n.email;
        await this.notifications.add(tx, accounts.map(({ id: accountId }): NewNotification => ({
          accountId, kind: 'announcement', key: `announcement:${id}:${accountId}`, announcementId: id, switchable: n.message_type === 'news', data: content,
          ...(email ? { email: { template: 'announcement', announcementId: id, values: { subject: content.title, headline: content.title, detail: content.text } } } : {}),
        })));
        const more = accounts.length === size;
        await tx.$executeRaw`
          UPDATE unified_notifications SET last_account_id = ${accounts.at(-1)?.id ?? n.last_account_id}, status = ${more ? 'sending' : 'sent'}, sent_at = CASE WHEN ${more} THEN NULL ELSE now() END, updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${id}`;
        if (!more) this.logger.log(`Announcement ${id} sent`);
        return more;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
export const audienceOf = (settings: unknown): Audience => {
  const s = (settings && typeof settings === 'object' ? settings : {}) as Record<string, unknown>;
  return { country: strings(s.country), city: strings(s.city), school: strings(s.school), grade: strings(s.grade), premium_status: strings(s.premium_status) };
};
export const idsOf = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);

export const INAPP_CLASS = 'BxBlockNotifications::AdminInappNotification';

/** Title, text and button of an announcement (the in-app part of the old page's tables). */
export async function contentOf(db: Prisma.TransactionClient | PrismaService, id: bigint): Promise<Content> {
  const [c] = await db.$queryRaw<{ subject: string | null; button: string | null; screen: string | null; body: string | null }[]>`
    SELECT i.subject, i.button_content AS button, i.button_url AS screen,
           (SELECT t.body FROM action_text_rich_texts t WHERE t.record_type = ${INAPP_CLASS} AND t.record_id = i.id AND t.name = 'content' ORDER BY t.id LIMIT 1) AS body
    FROM admin_inapp_notifications i WHERE i.unified_notification_id = ${Number(id)} ORDER BY i.id LIMIT 1`;
  return { title: c?.subject ?? '', text: toPlainText(c?.body ?? null), button: c?.button || null, screen: (c?.screen as Screen) || null };
}

/** The text is stored as Rails' rich text. */
export const toRichText = (plain: string) => `<div>${plain.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')}</div>`;
export const toPlainText = (html: string | null) =>
  (html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
