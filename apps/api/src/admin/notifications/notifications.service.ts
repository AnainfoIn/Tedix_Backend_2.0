import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { baseError, FieldErrors, throwIfErrors } from '../../common/validation-error';
import { renderEmail } from '../../mail/email-templates';
import { MailService } from '../../mail/mail.service';
import {
  Audience, AUDIENCE_FROM, announcementAudience, AnnouncementSenderService, audienceOf, contentOf, idsOf, INAPP_CLASS, toRichText,
} from '../../notifications/announcement-sender.service';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { DELIVERY } from '../../notifications/notification-schedule.service';
import { Screen } from '../../notifications/notification-types';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';

type Tx = Prisma.TransactionClient;
type Row = Record<string, any>;

export const MESSAGE_TYPES = ['news', 'service'] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];
export const STATUSES = ['draft', 'scheduled', 'sending', 'sent', 'withdrawn'] as const;
type Status = (typeof STATUSES)[number];
/** What the button of an announcement can open: screens that need no id. */
export const BUTTON_SCREENS: readonly Screen[] = ['home', 'competitions', 'periodic', 'special', 'weekly', 'tip', 'titles', 'shields', 'subscription'];
const TITLE_MAX = 120;
const TEXT_MAX = 1000;
const BUTTON_MAX = 30;
const FAILED_SHOWN = 100;
const RICH_CLASSES = [INAPP_CLASS, 'BxBlockNotifications::AdminPushNotification', 'BxBlockNotifications::AdminEmailNotification'];

/** What a row shows: withdrawn before the rest; a message of the old page is always a draft, whatever that page saved. */
const STATUS = Prisma.sql`CASE WHEN u.message_type IS NULL THEN 'draft' WHEN u.withdrawn_at IS NOT NULL THEN 'withdrawn' WHEN u.status IN ('scheduled', 'sending', 'sent') THEN u.status ELSE 'draft' END`;

const strings = (v: unknown): string[] => (v === undefined || v === null || v === '' ? [] : [...new Set((Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean))]);
const trimmed = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Announcements: a message that an admin writes to a group of students, and how it was delivered (db change 038). In the tables of the old page
 * (unified_notifications, admin_inapp_notifications and its rich text), so nothing saved there is lost; those old messages are drafts here and are
 * never sent by themselves.
 *
 * draft → scheduled → sending → sent, and withdrawn. Only a draft or a scheduled one can be changed. Emails go out for service messages only
 * (maintenance, downtime): news needs a way to unsubscribe that does not exist.
 */
@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly emails: NotificationEmailsService,
    private readonly sender: AnnouncementSenderService,
    private readonly mail: MailService,
  ) {}

  // ------------------------------------------------------------------ read

  async list(q: { skip: number; take: number; q?: string; sortOrder: 'asc' | 'desc'; filters: Record<string, unknown> }) {
    await this.ensureReady();
    const conds = [Prisma.sql`true`];
    const f = q.filters;
    if (STATUSES.includes(f.status as Status)) conds.push(Prisma.sql`${STATUS} = ${f.status}`);
    if (MESSAGE_TYPES.includes(f.type as MessageType)) conds.push(Prisma.sql`u.message_type = ${f.type}`);
    if (f.problems === true || f.problems === 'true') conds.push(Prisma.sql`EXISTS (SELECT 1 FROM notification_emails e WHERE e.announcement_id = u.id AND e.status = 'failed')`);
    if (q.q) conds.push(Prisma.sql`EXISTS (SELECT 1 FROM admin_inapp_notifications i WHERE i.unified_notification_id = u.id AND i.subject ILIKE ${`%${q.q.replace(/[\\%_]/g, '\\$&')}%`})`);
    const where = Prisma.join(conds, ' AND ');
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total FROM unified_notifications u WHERE ${where}`;
    const rows = await this.rows(Prisma.sql`WHERE ${where} ORDER BY u.id ${q.sortOrder === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`} LIMIT ${q.take} OFFSET ${q.skip}`);
    return { data: await Promise.all(rows.map((r) => this.present(r))), total };
  }

  async many(ids: bigint[]) {
    await this.ensureReady();
    const rows = await this.rows(Prisma.sql`WHERE u.id = ANY(${ids}::bigint[]) ORDER BY u.id`);
    return { data: await Promise.all(rows.map((r) => this.present(r))), total: rows.length };
  }

  /** With the emails that failed: to whom and why. */
  async get(id: bigint) {
    await this.ensureReady();
    const failed = await this.prisma.$queryRaw<Row[]>`
      SELECT e.id, e.recipient, e.last_error, e.attempts, e.updated_at, e.account_id, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = e.account_id ORDER BY id LIMIT 1) AS user_name
      FROM notification_emails e WHERE e.announcement_id = ${id} AND e.status = 'failed' ORDER BY e.updated_at DESC, e.id LIMIT ${FAILED_SHOWN}`;
    return {
      ...(await this.present(await this.find(this.prisma, id))),
      failedEmails: failed.map((e) => ({ id: Number(e.id), student: e.user_name, email: e.recipient, reason: e.last_error, tries: e.attempts, lastTryAt: e.updated_at })),
    };
  }

  /** How many students a form would reach now. */
  async count(body: Row): Promise<{ students: number }> {
    await this.ensureReady();
    const { audience, accountIds } = targeting(body);
    return { students: await this.reach(audience, accountIds, body.type === 'service' ? 'service' : 'news') };
  }

  /** Cities, schools or grades of students in the chosen countries, to choose from. */
  async options(type: string, countries: string[], cities: string[], schools: string[]) {
    const column = { cities: 'city', schools: 'school', grades: 'grade' }[type];
    if (!column || !countries.length) return [];
    const c = Prisma.raw(`p.${column}`);
    const rows = await this.prisma.$queryRaw<{ v: string }[]>`
      SELECT DISTINCT ${c} AS v FROM bx_block_profile_profiles p WHERE COALESCE(p.country_id, p.app_country_id) IN (SELECT id FROM account_block_countries WHERE name = ANY(${countries}::text[]))
        ${cities.length ? Prisma.sql`AND p.city = ANY(${cities}::text[])` : Prisma.empty} ${schools.length ? Prisma.sql`AND p.school = ANY(${schools}::text[])` : Prisma.empty} AND ${c} IS NOT NULL AND ${c} <> '' ORDER BY 1`;
    return rows.map((r) => r.v);
  }

  // ------------------------------------------------------------------ write

  async create(body: Row, admin: AuthenticatedAdmin) {
    await this.ensureReady();
    const v = validate(body);
    const id = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO unified_notifications (status, schedule_type, inapp, push, sms, created_by_admin_id, created_at, updated_at)
        VALUES ('draft', 'now', true, false, false, ${admin.id}, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')) RETURNING id`;
      await this.write(tx, row.id, v);
      return row.id;
    });
    return this.get(id);
  }

  /** A draft, or one that waits for its time (it keeps the time). */
  async update(id: bigint, body: Row) {
    await this.ensureReady();
    const current = await this.present(await this.find(this.prisma, id));
    const v = validate({ ...current, ...body });
    await this.prisma.$transaction(async (tx) => {
      this.mustBe(await this.find(tx, id, true), ['draft', 'scheduled'], 'It was sent already, so it cannot be changed. Duplicate it to send a new one.');
      await this.write(tx, id, v);
    });
    return this.get(id);
  }

  /** Now, or at a time (an instant). `students`: how many the admin saw; when more or fewer would get it, they are asked again. */
  async send(id: bigint, body: Row) {
    await this.ensureReady();
    const at = body.at === undefined || body.at === null || body.at === '' ? null : new Date(String(body.at));
    if (at && (Number.isNaN(at.getTime()) || at.getTime() < Date.now() - 60_000 || at.getTime() > Date.now() + 366 * 86_400_000)) throwIfErrors({ at: ['Choose a time from now to one year ahead'] });
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, id, true);
      this.mustBe(row, ['draft', 'scheduled'], 'It was sent already.');
      if (!row.message_type) baseError('Choose News or Service message and save it first.');
      const students = await this.reach(audienceOf(row.targeting_settings), idsOf(row.account_ids), row.message_type, tx);
      if (!students) baseError('No student matches these choices, so there is nobody to send it to.');
      if (body.students !== undefined && Number(body.students) !== students) throw new ConflictException({ statusCode: 409, message: `${students} students match now, not ${Number(body.students)}. Check it, then send again.`, students });
      await tx.$executeRaw`
        UPDATE unified_notifications SET status = 'scheduled', schedule_type = ${at ? 'once' : 'now'}, schedule_time = ${(at ?? new Date()).toISOString()}::timestamptz AT TIME ZONE 'UTC', recipients_count = ${students}, updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${id}`;
    });
    if (!at) await this.sender.work();
    return this.get(id);
  }

  /** Scheduled → draft. */
  async cancel(id: bigint) {
    await this.change(id, ['scheduled'], 'Only a scheduled announcement can be cancelled.', Prisma.sql`status = 'draft', schedule_time = NULL`);
    return this.get(id);
  }

  /** While it is sent: nobody more gets it, and emails that wait are not sent. Those who have it keep it. */
  async stop(id: bigint) {
    await this.change(id, ['sending'], 'It is not being sent.', Prisma.sql`status = 'sent', stopped_at = now(), sent_at = now()`);
    return this.get(id);
  }

  /** Taken out of every student's list. An email that was sent cannot be taken back. */
  async withdraw(id: bigint) {
    await this.ensureReady();
    await this.prisma.$transaction(async (tx) => {
      this.mustBe(await this.find(tx, id, true), ['sending', 'sent'], 'Only an announcement that was sent can be withdrawn.');
      await tx.$executeRaw`UPDATE unified_notifications SET status = 'sent', withdrawn_at = now(), sent_at = COALESCE(sent_at, now()), updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${id}`;
      await tx.$executeRaw`UPDATE notifications SET status = 2, updated_at = (now() AT TIME ZONE 'UTC') WHERE announcement_id = ${id}`;
    });
    return this.get(id);
  }

  async duplicate(id: bigint, admin: AuthenticatedAdmin) {
    await this.ensureReady();
    const { title, ...from } = await this.present(await this.find(this.prisma, id));
    if (!from.type) baseError('Choose News or Service message and save it first.');
    return this.create({ ...from, title }, admin);
  }

  /** Only to the admin's own address, as students would get it. */
  async test(id: bigint, admin: AuthenticatedAdmin) {
    await this.ensureReady();
    const c = await contentOf(this.prisma, (await this.find(this.prisma, id)).id);
    const sent = await this.mail.attempt({ to: admin.email, ...renderEmail('announcement', { name: 'there', url: '', validFor: '', subject: `[Test] ${c.title}`, headline: c.title, detail: c.text }, this.mail.brand()) });
    if (!sent.sent) baseError(`The test email could not be sent. ${sent.reason}.`);
    return { message: `A test was sent to ${admin.email}.` };
  }

  async retryEmails(id: bigint) {
    await this.ensureReady();
    this.mustBe(await this.find(this.prisma, id), ['sent'], 'Only the emails of an announcement that was sent can be tried again.');
    const retried = await this.emails.retryFailed(id);
    if (!retried) baseError('No email of this announcement failed.');
    void this.emails.work().catch(() => undefined);
    return { ...(await this.get(id)), retried };
  }

  /** Only a draft: what was sent stays, with its delivery. */
  async remove(id: bigint) {
    await this.ensureReady();
    const record = await this.get(id);
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, id, true);
      this.mustBe(row, ['draft'], 'Only a draft can be deleted. Withdraw an announcement that was sent, or cancel one that is scheduled.');
      // The old page's own rows for students, if the previous app ever sent it, hang on its parts.
      const [had] = await tx.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM notifications n WHERE n.admin_notification_id IN (SELECT id FROM admin_inapp_notifications WHERE unified_notification_id = ${Number(id)}) AND n.kind IS NULL`;
      if (had.n) baseError('The previous app sent this message to students, so it is kept.');
      for (const table of ['admin_inapp_notifications', 'admin_push_notifications', 'admin_email_notifications', 'admin_sms_notifications']) {
        await tx.$executeRaw`DELETE FROM action_text_rich_texts WHERE record_type = ${RICH_CLASSES.find((c) => table === tableOf(c)) ?? ''} AND record_id IN (SELECT id FROM ${Prisma.raw(table)} WHERE unified_notification_id = ${Number(id)})`;
        await tx.$executeRaw`DELETE FROM ${Prisma.raw(table)} WHERE unified_notification_id = ${Number(id)}`;
      }
      await tx.$executeRaw`DELETE FROM unified_notifications WHERE id = ${id}`;
    });
    return record;
  }

  // ------------------------------------------------------------------ helpers

  private async ensureReady(): Promise<void> {
    if (!(await this.notifications.ready())) throw new ConflictException({ statusCode: 409, code: 'NEEDS_DB_CHANGE', message: 'Announcements need database change 038 (docs/DB_CHANGES.md).' });
  }

  private rows(rest: Prisma.Sql, db: Tx | PrismaService = this.prisma): Promise<Row[]> {
    return db.$queryRaw<Row[]>`
      SELECT u.*, ${STATUS} AS shown, CASE WHEN u.sending_started_at IS NULL THEN NULL ELSE COALESCE(u.delivery, ${DELIVERY}) END AS counted, (SELECT email FROM admin_users WHERE id = u.created_by_admin_id) AS created_by
      FROM unified_notifications u ${rest}`;
  }

  private async find(db: Tx | PrismaService, id: bigint, lock = false): Promise<Row> {
    if (lock) await db.$queryRaw`SELECT id FROM unified_notifications WHERE id = ${id} FOR UPDATE`;
    const [row] = await this.rows(Prisma.sql`WHERE u.id = ${id}`, db);
    if (!row) throw new NotFoundException('Announcement not found');
    return row;
  }

  private mustBe(row: Row, states: Status[], message: string): void {
    if (!states.includes(row.shown)) throw new ConflictException({ statusCode: 409, message });
  }

  private async change(id: bigint, from: Status[], message: string, set: Prisma.Sql): Promise<void> {
    await this.ensureReady();
    await this.prisma.$transaction(async (tx) => {
      this.mustBe(await this.find(tx, id, true), from, message);
      await tx.$executeRaw`UPDATE unified_notifications SET ${set}, updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${id}`;
    });
  }

  private async reach(audience: Audience, accountIds: number[], type: MessageType, db: Tx | PrismaService = this.prisma): Promise<number> {
    const [r] = await db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM ${AUDIENCE_FROM} WHERE ${announcementAudience(audience, accountIds, type)}`;
    return r.n;
  }

  private async write(tx: Tx, id: bigint, v: Valid): Promise<void> {
    await tx.$executeRaw`
      UPDATE unified_notifications SET message_type = ${v.type}, email = ${v.email}, inapp = true, push = false, sms = false, targeting_settings = ${JSON.stringify(v.audience)}::jsonb, account_ids = ${v.accountIds}::int[],
        recurrence_interval = 1, recurrence_weekday = '[]'::jsonb, recurrence_day_of_month = NULL, end_time = NULL, updated_at = (now() AT TIME ZONE 'UTC'),
        -- An old message becomes a draft of this page.
        status = CASE WHEN message_type IS NULL THEN 'draft' ELSE status END, schedule_time = CASE WHEN message_type IS NULL THEN NULL ELSE schedule_time END
      WHERE id = ${id}`;
    const [part] = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM admin_inapp_notifications WHERE unified_notification_id = ${Number(id)} ORDER BY id LIMIT 1`;
    const [{ id: partId }] = part
      ? await tx.$queryRaw<{ id: bigint }[]>`UPDATE admin_inapp_notifications SET subject = ${v.title}, only_informative = ${!v.buttonScreen}, is_button = ${!!v.buttonScreen}, button_url = ${v.buttonScreen}, button_content = ${v.buttonText}, updated_at = now() WHERE id = ${part.id} RETURNING id`
      : await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO admin_inapp_notifications (unified_notification_id, subject, only_informative, is_button, button_url, button_content, created_at, updated_at)
          VALUES (${Number(id)}, ${v.title}, ${!v.buttonScreen}, ${!!v.buttonScreen}, ${v.buttonScreen}, ${v.buttonText}, now(), now()) RETURNING id`;
    const body = toRichText(v.text);
    if (!(await tx.$executeRaw`UPDATE action_text_rich_texts SET body = ${body}, updated_at = now() WHERE record_type = ${INAPP_CLASS} AND record_id = ${partId} AND name = 'content'`)) {
      await tx.$executeRaw`INSERT INTO action_text_rich_texts (name, body, record_type, record_id, created_at, updated_at) VALUES ('content', ${body}, ${INAPP_CLASS}, ${partId}, now(), now())`;
    }
  }

  private async present(row: Row) {
    const id = row.id as bigint;
    const c = await contentOf(this.prisma, id);
    const a = audienceOf(row.targeting_settings);
    const accountIds = idsOf(row.account_ids);
    const status = row.shown as Status;
    const fixed = status === 'draft' || status === 'scheduled';
    const screen = BUTTON_SCREENS.includes(c.screen as Screen) ? c.screen : null;
    const counted = row.counted as { delivered: number; read: number; emailsSent: number; emailsWaiting: number; emailsFailed: number } | null;
    const parts = [a.country, a.city, a.school, a.grade].filter((x) => x.length).map((x) => x.join(', '));
    return {
      id: Number(id), type: (row.message_type as MessageType | null) ?? null, title: c.title, text: c.text, buttonText: screen ? c.button : null, buttonScreen: screen, email: row.message_type === 'service' && !!row.email,
      countries: a.country, cities: a.city, schools: a.school, grades: a.grade, premium: a.premium_status.filter((x) => x === 'premium' || x === 'free'), accountIds,
      audienceText: [...parts, ...(a.premium_status.length === 1 ? [a.premium_status[0] === 'premium' ? 'with Premium' : 'without Premium'] : []), ...(accountIds.length ? [`${accountIds.length} chosen account${accountIds.length === 1 ? '' : 's'}`] : [])].join(' · ') || 'Nobody chosen',
      status, stopped: !!row.stopped_at, fromOldPage: !row.message_type,
      scheduledAt: row.message_type && status !== 'draft' ? row.schedule_time : null, sentAt: row.sent_at, withdrawnAt: row.withdrawn_at, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
      // Before it is sent: who would get it now. Afterwards: who was meant to.
      students: fixed ? await this.reach(a, accountIds, row.message_type ?? 'news') : row.recipients_count,
      delivery: counted,
    };
  }
}

const tableOf = (railsClass: string) => ({ [RICH_CLASSES[0]]: 'admin_inapp_notifications', [RICH_CLASSES[1]]: 'admin_push_notifications', [RICH_CLASSES[2]]: 'admin_email_notifications' })[railsClass];

interface Valid {
  type: MessageType; title: string; text: string; buttonText: string | null; buttonScreen: string | null; email: boolean; audience: Audience; accountIds: number[];
}

function targeting(body: Row): { audience: Audience; accountIds: number[] } {
  return {
    audience: { country: strings(body.countries), city: strings(body.cities), school: strings(body.schools), grade: strings(body.grades), premium_status: strings(body.premium).filter((x) => x === 'premium' || x === 'free') },
    accountIds: [...new Set(strings(body.accountIds).filter((x) => /^[1-9]\d{0,9}$/.test(x)).map(Number).filter((n) => n <= 2_147_483_647))],
  };
}

function validate(body: Row): Valid {
  const errors: FieldErrors = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  const title = trimmed(body.title);
  const text = trimmed(body.text);
  const buttonText = trimmed(body.buttonText);
  const buttonScreen = trimmed(body.buttonScreen);
  const type = body.type as MessageType;
  const email = body.email === true || body.email === 'true';
  if (!MESSAGE_TYPES.includes(type)) add('type', 'Choose News or Service message');
  if (title.length < 3 || title.length > TITLE_MAX) add('title', `Write a title of 3 to ${TITLE_MAX} characters`);
  if (!text || text.length > TEXT_MAX) add('text', `Write a text of up to ${TEXT_MAX} characters`);
  if (buttonText.length > BUTTON_MAX) add('buttonText', `At most ${BUTTON_MAX} characters`);
  if (buttonText && !buttonScreen) add('buttonScreen', 'Choose what the button opens');
  if (buttonScreen && !buttonText) add('buttonText', 'Write the text of the button');
  if (buttonScreen && !BUTTON_SCREENS.includes(buttonScreen as Screen)) add('buttonScreen', 'Choose a screen from the list');
  if (email && type === 'news') add('email', 'Only service messages, such as maintenance, can also go by email');
  const { audience, accountIds } = targeting(body);
  if (!audience.country.length && !accountIds.length) add('countries', 'Choose at least one country or one account');
  if (!audience.country.length && (audience.city.length || audience.school.length || audience.grade.length)) add('countries', 'Choose the country first');
  throwIfErrors(errors);
  return { type, title, text, buttonText: buttonText || null, buttonScreen: buttonScreen || null, email, audience, accountIds };
}
