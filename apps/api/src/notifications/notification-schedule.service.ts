import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../common/db-changes';
import { AppEnv } from '../config/env';
import { APP_ENV } from '../config/env.module';
import { PrismaService } from '../prisma/prisma.service';
import { APP_TIME_ZONE } from '../common/time-zone';
import { MAX_ATTEMPTS, PERIODIC_FREE_ENTRIES, SPECIAL_ARENA_SHADOWS } from '../app-api/campaign-arena/campaign-arena.rules';
import { GRANT_COUNTS, OLD_SUBSCRIPTION } from '../app-api/entitlements/entitlements.service';
import { OPEN_STATUSES } from '../app-api/billing/subscription.rules';
import { HAS_PREMIUM, IS_STUDENT, RECEIVES, SWITCH_ON } from './audience';
import { appPages } from './email-links';
import { PrizeKey, prizesOf, REMINDERS } from './notification-types';
import { NewNotification, NotificationsService } from './notifications.service';
import { PrizeState, prizeStates } from './prize-states';

const EVERY_MS = 60_000;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/** What opened longer ago (the server was down) is no news any more. */
const NEWS_FOR = Prisma.raw(`interval '6 hours'`);
const PUBLISHED = 1;
const REMIND_PRIZE_AFTER_DAYS = 7;
const KEEP_READ_DAYS = 90;
const KEEP_DAYS = 180;

type Row = Record<string, any>;

/**
 * The notifications that a time brings, not an action: something opens, a last day, a prize still waiting, a link that expired, Premium that ends
 * soon. Every minute; every key names the event, so a repeated or parallel run adds nothing. One kind failing does not stop the others.
 * Premium that renews soon asks Stripe first: app-api/billing/renewal-reminder.service.ts.
 */
@Injectable()
export class NotificationScheduleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('NotificationSchedule');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private cleanedAt = 0;
  private readonly pages: ReturnType<typeof appPages>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.pages = appPages(env.app.webUrl);
  }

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
    this.running ??= this.round().finally(() => (this.running = undefined));
    return this.running;
  }

  private async round(): Promise<void> {
    let since: Date;
    try {
      if (!(await this.notifications.ready())) return;
      since = await this.notifications.since();
    } catch (e) {
      return void this.logger.warn(`Not started: ${(e as Error).message}`);
    }
    const jobs: Array<[string, () => Promise<unknown>]> = [
      ['Arenas that open', () => this.arenasOpen(since)],
      ['Weekly challenges that open', () => this.weeklyOpen(since)],
      ['TIP competitions that open', () => this.tipOpen(since)],
      ['Last days of arenas', () => this.lastDays()],
      ['Prizes that wait', () => this.prizeReminders()],
      ['Parent links that expired', () => this.parentLinks(since)],
      ['Premium that ends soon', () => this.premiumEndsSoon()],
      ['Clean-up', () => this.cleanUp()],
    ];
    for (const [what, job] of jobs) await job().catch((e: unknown) => this.logger.warn(`${what}: ${(e as Error).message}`));
  }

  // ------------------------------------------------------------------ something opens

  /** Only students the campaign is for (as the app lists it) who can enter it: Premium and 5 Shadows, or Premium or a free entry. */
  private async arenasOpen(since: Date): Promise<void> {
    const named = (column: string) => Prisma.raw(`COALESCE(cardinality(array_remove(c.${column}, '')), 0) = 0`);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.name, c.arena_type, a.id AS account_id
      FROM campaigns c CROSS JOIN accounts a
      LEFT JOIN LATERAL (SELECT country_id, category_id, city_id, school_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE c.status = ${PUBLISHED} AND c.arena_type IN ('periodic', 'special') AND ${this.justOpened(Prisma.sql`c.from_date`, Prisma.sql`c.to_date`, since)}
        AND ${RECEIVES} AND ${IS_STUDENT} AND ${SWITCH_ON}
        AND (${named('country_ids')} OR p.country_id::text = ANY(c.country_ids)) AND (${named('grade_ids')} OR p.category_id::text = ANY(c.grade_ids))
        AND (${named('city_ids')} OR p.city_id::text = ANY(c.city_ids)) AND (${named('school_ids')} OR p.school_id::text = ANY(c.school_ids))
        AND CASE WHEN c.arena_type = 'special' THEN ${HAS_PREMIUM} AND (SELECT COUNT(*) FROM account_shadows s WHERE s.account_id = a.id) >= ${SPECIAL_ARENA_SHADOWS}
                 ELSE ${HAS_PREMIUM} OR COALESCE(a.freemium_arena_attempts_count, 0) < ${PERIODIC_FREE_ENTRIES} END
        AND ${this.notYet(Prisma.sql`'arena_open:' || c.id || ':' || a.id`)}`;
    await this.add(rows.map((r) => ({ accountId: r.account_id, kind: 'arena_open', key: `arena_open:${r.id}:${r.account_id}`, data: { arenaId: Number(r.id), arena: r.name, arenaType: r.arena_type } })));
  }

  private async weeklyOpen(since: Date): Promise<void> {
    if (!(await hasDbChange(this.prisma, 'weeklyChallengeFlow'))) return;
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT w.id, w.title, a.id AS account_id
      FROM weekly_challenges w CROSS JOIN accounts a
      LEFT JOIN LATERAL (SELECT country_id, category_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE w.status = ${PUBLISHED} AND ${this.justOpened(Prisma.sql`w.week_start_date`, Prisma.sql`w.week_end_date`, since)}
        AND w.country_id = p.country_id AND w.category_id = p.category_id AND ${RECEIVES} AND ${IS_STUDENT} AND ${SWITCH_ON}
        AND ${this.notYet(Prisma.sql`'weekly_open:' || w.id || ':' || a.id`)}`;
    await this.add(rows.map((r) => ({ accountId: r.account_id, kind: 'weekly_open', key: `weekly_open:${r.id}:${r.account_id}`, data: { challengeId: Number(r.id), challenge: r.title?.trim() || null } })));
  }

  private async tipOpen(since: Date): Promise<void> {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.title, a.id AS account_id FROM tip_competitions c CROSS JOIN accounts a
      WHERE c.status = ${PUBLISHED} AND ${this.justOpened(Prisma.sql`c.start_date`, Prisma.sql`c.end_date`, since)} AND ${RECEIVES} AND ${IS_STUDENT} AND ${SWITCH_ON}
        AND ${this.notYet(Prisma.sql`'tip_open:' || c.id || ':' || a.id`)}`;
    await this.add(rows.map((r) => ({ accountId: r.account_id, kind: 'tip_open', key: `tip_open:${r.id}:${r.account_id}`, data: { tipId: Number(r.id), tip: r.title } })));
    if (!(await hasDbChange(this.prisma, 'tipVoting'))) return;
    // Voting goes on when Rails has set the competition Closed after its submissions. Only with an entry of someone else.
    const voting = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.title, a.id AS account_id FROM tip_competitions c CROSS JOIN accounts a
      WHERE c.status IN (1, 2) AND c.voting_start_date IS NOT NULL AND c.rewards_finalized IS NOT TRUE AND ${this.justOpened(Prisma.sql`c.voting_start_date`, Prisma.sql`c.voting_end_date`, since)}
        AND EXISTS (SELECT 1 FROM tip_submissions s WHERE s.tip_competition_id = c.id AND s.account_id <> a.id) AND ${RECEIVES} AND ${IS_STUDENT} AND ${SWITCH_ON}
        AND ${this.notYet(Prisma.sql`'tip_voting:' || c.id || ':' || a.id`)}`;
    await this.add(voting.map((r) => ({ accountId: r.account_id, kind: 'tip_voting_open', key: `tip_voting:${r.id}:${r.account_id}`, data: { tipId: Number(r.id), tip: r.title } })));
  }

  // ------------------------------------------------------------------ reminders: at most one a day

  /** In the last 24 hours of an arena of 3 days or more: a student who played it and has attempts left. The one that ends first. */
  private async lastDays(): Promise<void> {
    if (!(await hasDbChange(this.prisma, 'arenaAttempts'))) return;
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT DISTINCT ON (a.id) a.id AS account_id, c.id, c.name, c.arena_type, x.used
      FROM campaigns c
      JOIN LATERAL (SELECT s.account_id, COUNT(*)::int AS used FROM arena_sessions s WHERE s.campaign_id = c.id GROUP BY s.account_id) x ON x.used < ${MAX_ATTEMPTS}
      JOIN accounts a ON a.id = x.account_id
      WHERE c.status = ${PUBLISHED} AND c.arena_type IN ('periodic', 'special') AND c.to_date > ${NOW} AND c.to_date <= ${NOW} + interval '24 hours' AND c.to_date - c.from_date >= interval '3 days'
        AND ${RECEIVES} AND ${SWITCH_ON} AND ${this.noReminderToday()} AND ${this.notYet(Prisma.sql`'arena_last_day:' || c.id || ':' || a.id`)}
      ORDER BY a.id, c.to_date, c.id`;
    await this.add(rows.map((r) => ({
      accountId: r.account_id, kind: 'arena_last_day', key: `arena_last_day:${r.id}:${r.account_id}`, data: { arenaId: Number(r.id), arena: r.name, arenaType: r.arena_type, attemptsLeft: MAX_ATTEMPTS - r.used },
    })));
  }

  /**
   * 7 days after the notification that told about a prize, once: it still waits to be claimed, or it was claimed and no parent was asked yet.
   * Several prizes of a student are one reminder. Prizes from before notifications started have no such notification: no reminder.
   */
  private async prizeReminders(): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ account_id: bigint; data: unknown }[]>`
      SELECT n.account_id, n.data FROM notifications n JOIN accounts a ON a.id = n.account_id
      WHERE n.kind IN ('arena_results', 'tip_results', 'monthly_titles') AND jsonb_typeof(n.data->'prizes') = 'array'
        AND n.created_at <= ${NOW} - ${REMIND_PRIZE_AFTER_DAYS}::int * interval '1 day' AND n.created_at > ${NOW} - interval '10 days'
        AND ${RECEIVES} AND ${this.noReminderToday()}
        AND NOT EXISTS (SELECT 1 FROM notifications r WHERE r.account_id = n.account_id AND r.kind = 'prize_reminder' AND r.data->'covers' @> (n.data->'prizes'))
      ORDER BY n.account_id, n.id`;
    if (!rows.length) return;
    const keys = [...new Set(rows.flatMap((r) => prizesOf(r.data)))];
    const states = await prizeStates(this.prisma, this.prisma, keys);
    const consents = await this.consents(rows.map((r) => r.account_id));
    const gifts = new Map<string, string>();
    for (const r of rows) {
      const gift = (r.data as { gift?: string | null }).gift;
      if (gift) for (const k of prizesOf(r.data)) if (states.get(k)?.gift) gifts.set(k, gift);
    }
    const byAccount = new Map<string, PrizeKey[]>();
    for (const r of rows) byAccount.set(r.account_id.toString(), [...new Set([...(byAccount.get(r.account_id.toString()) ?? []), ...prizesOf(r.data)])]);

    const items: NewNotification[] = [];
    for (const [account, prizes] of byAccount) {
      const waiting = prizes.filter((k) => states.get(k)?.status === 'to_claim');
      const unasked = consents && !consents.has(account) ? prizes.filter((k) => this.claimedLongAgo(states.get(k))) : [];
      const about = waiting.length ? waiting : unasked;
      if (!about.length) continue;
      const askParent = !waiting.length;
      const physical = about.filter((k) => states.get(k)?.gift);
      const gift = physical.length === 1 ? (gifts.get(physical[0]) ?? null) : null;
      const [it, prize] = physical.length === 1 ? ['it', `your prize${gift ? ` (${gift})` : ''}`] : ['them', 'your prizes'];
      items.push({
        accountId: BigInt(account), kind: 'prize_reminder', key: `prize_reminder:${[...prizes].sort()[0]}:${account}`,
        data: { prizes: about, covers: prizes, count: about.length, gift, askParent },
        ...(physical.length
          ? {
              email: {
                template: 'prize-reminder' as const,
                values: {
                  url: this.pages.prizes, headline: askParent ? 'Ask a parent to confirm your prize' : physical.length === 1 ? 'Your prize is waiting' : 'Your prizes are waiting',
                  detail: askParent
                    ? `You told us where to send ${prize}. We can send ${it} only after a parent agrees: ask one from the app.`
                    : `Tell us where to send ${prize}, and ask a parent to confirm.`,
                },
                ...(askParent ? {} : { about: { prizes: physical } }),
              },
            }
          : {}),
      });
    }
    await this.add(items);
  }

  // ------------------------------------------------------------------ parent, Premium

  /** The students who asked a parent, whatever the answer; null before db change 022. */
  private async consents(accounts: bigint[]): Promise<Set<string> | null> {
    if (!(await hasDbChange(this.prisma, 'tipVoting'))) return null;
    const rows = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT account_id AS id FROM parent_consents WHERE account_id = ANY(${accounts}::bigint[])`;
    return new Set(rows.map((r) => r.id.toString()));
  }

  /** The link is over without an answer, and a physical prize waits for it. */
  private async parentLinks(since: Date): Promise<void> {
    if (!(await hasDbChange(this.prisma, 'tipVoting'))) return;
    const waits = (table: string, extra: string) => Prisma.raw(`EXISTS (SELECT 1 FROM ${table} t WHERE t.account_id = a.id AND t.prize_type = 0 AND t.shipped_at IS NULL AND t.delivered_at IS NULL${extra})`);
    const rows = await this.prisma.$queryRaw<{ id: bigint; asked: string }[]>`
      SELECT a.id, EXTRACT(EPOCH FROM k.requested_at)::bigint::text AS asked FROM parent_consents k JOIN accounts a ON a.id = k.account_id
      WHERE k.status = 'pending' AND k.token_expires_at <= ${NOW} AND k.token_expires_at > ${NOW} - interval '7 days' AND k.token_expires_at > (${since}::timestamptz AT TIME ZONE 'UTC') AND ${RECEIVES}
        AND (${waits('campaign_reward_allocations', '')} OR ${waits('monthly_reward_allocations', '')}
          OR ${waits('tip_competition_reward_allocations', ' AND EXISTS (SELECT 1 FROM tip_competitions c WHERE c.id = t.tip_competition_id AND c.rewards_finalized IS TRUE)')})`;
    await this.add(rows.map((r) => ({ accountId: r.id, kind: 'parent_link_expired', key: `parent_link_expired:${r.id}:${r.asked}`, data: {} })));
  }

  /**
   * 7 days before Paid Premium ends for good: renewal is off, or a gift longer than 14 days runs out. Nothing when a subscription renews, when
   * another gift or subscription goes on, or in the extra days after a refused payment (that has its own message).
   */
  private async premiumEndsSoon(): Promise<void> {
    if (!(await hasDbChange(this.prisma, 'premiumGrants'))) return;
    const renews = (await hasDbChange(this.prisma, 'stripePurchases'))
      ? Prisma.sql`EXISTS (SELECT 1 FROM billing_subscriptions s WHERE s.account_id = a.id AND s.status = ANY(${OPEN_STATUSES}::text[]) AND s.status <> 'incomplete' AND s.cancel_at IS NULL)`
      : Prisma.sql`false`;
    const rows = await this.prisma.$queryRaw<{ id: bigint; ends: Date }[]>`
      SELECT a.id, l.ends_at AS ends FROM accounts a
      JOIN LATERAL (SELECT g.ends_at, g.starts_at, g.source FROM premium_grants g WHERE g.account_id = a.id AND ${GRANT_COUNTS} ORDER BY g.ends_at DESC NULLS FIRST LIMIT 1) l ON true
      WHERE l.ends_at IS NOT NULL AND l.ends_at <= now() + interval '7 days' AND l.ends_at > now() + interval '1 day' AND l.ends_at - l.starts_at > interval '14 days'
        AND NOT ${renews} AND NOT ${OLD_SUBSCRIPTION} AND ${RECEIVES}
        AND NOT EXISTS (SELECT 1 FROM premium_grants f WHERE f.account_id = a.id AND f.ended_at IS NULL AND f.starts_at > now() AND f.starts_at <= l.ends_at + interval '1 day')`;
    await this.add(rows.map((r) => ({ accountId: r.id, kind: 'premium_ends_soon', key: `premium_ends_soon:${r.id}:${r.ends.toISOString().slice(0, 10)}`, data: { on: r.ends.toISOString() } })));
  }

  // ------------------------------------------------------------------ clean-up

  /**
   * Once a day: read notifications after 90 days, all after 180, sent and given-up emails and finished work after 90. The delivery numbers of an
   * announcement are written down first. Rows of the previous app (no kind) are never touched.
   */
  private async cleanUp(): Promise<void> {
    if (Date.now() - this.cleanedAt < 24 * 3_600_000) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE unified_notifications u SET delivery = ${DELIVERY} WHERE u.message_type IS NOT NULL AND u.delivery IS NULL AND u.sent_at < now() - ${KEEP_READ_DAYS - 1}::int * interval '1 day'`;
      await tx.$executeRaw`DELETE FROM notifications WHERE kind IS NOT NULL AND (created_at < ${NOW} - ${KEEP_DAYS}::int * interval '1 day' OR read_at < ${NOW} - ${KEEP_READ_DAYS}::int * interval '1 day')`;
      await tx.$executeRaw`DELETE FROM notification_emails WHERE status IN ('sent', 'failed', 'cancelled') AND updated_at < now() - ${KEEP_READ_DAYS}::int * interval '1 day'`;
      await tx.$executeRaw`DELETE FROM admin_alerts WHERE done_at < now() - ${KEEP_READ_DAYS}::int * interval '1 day'`;
    });
    this.cleanedAt = Date.now();
  }

  // ------------------------------------------------------------------ helpers

  /** A physical prize claimed at least a day ago: right after the claim the app itself asks for a parent. */
  private claimedLongAgo(p: PrizeState | undefined): boolean {
    return !!p?.gift && p.status === 'claimed' && !!p.claimedAt && Date.now() - p.claimedAt.getTime() > 24 * 3_600_000;
  }

  private justOpened(from: Prisma.Sql, to: Prisma.Sql, since: Date): Prisma.Sql {
    return Prisma.sql`(${from} <= ${NOW} AND ${from} > ${NOW} - ${NEWS_FOR} AND ${from} >= (${since}::timestamptz AT TIME ZONE 'UTC') AND ${to} > ${NOW})`;
  }

  private notYet(key: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`NOT EXISTS (SELECT 1 FROM notifications n0 WHERE n0.dedupe_key = ${key})`;
  }

  /** Days in India time, as everywhere. */
  private noReminderToday(): Prisma.Sql {
    const day = (t: Prisma.Sql) => Prisma.sql`(${t} AT TIME ZONE ${Prisma.raw(`'${APP_TIME_ZONE}'`)})::date`;
    return Prisma.sql`NOT EXISTS (SELECT 1 FROM notifications n1 WHERE n1.account_id = a.id AND n1.kind = ANY(${[...REMINDERS]}::text[]) AND n1.created_at > ${NOW} - interval '2 days' AND ${day(Prisma.sql`(n1.created_at AT TIME ZONE 'UTC')`)} = ${day(Prisma.sql`now()`)})`;
  }

  private add(items: NewNotification[]): Promise<number> {
    if (!items.length) return Promise.resolve(0);
    return this.prisma.$transaction((tx) => this.notifications.add(tx, items), { timeout: 120_000, maxWait: 10_000 });
  }
}

/** The delivery numbers of the announcement `u`, counted from its rows (the Admin page and the clean-up). */
export const DELIVERY = Prisma.sql`(SELECT jsonb_build_object(
    'delivered', (SELECT COUNT(*) FROM notifications n WHERE n.announcement_id = u.id), 'read', (SELECT COUNT(*) FROM notifications n WHERE n.announcement_id = u.id AND n.is_read IS TRUE),
    'emailsSent', COUNT(*) FILTER (WHERE e.status = 'sent'), 'emailsWaiting', COUNT(*) FILTER (WHERE e.status IN ('pending', 'sending')), 'emailsFailed', COUNT(*) FILTER (WHERE e.status = 'failed'))
  FROM notification_emails e WHERE e.announcement_id = u.id)`;
