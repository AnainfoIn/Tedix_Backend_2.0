import { Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { baseError } from '../../common/validation-error';
import { PrismaService } from '../../prisma/prisma.service';
import { MonthlyJobService } from '../../app-api/achievements/monthly-job.service';
import { MAX_JOB_ATTEMPTS } from '../../app-api/achievements/monthly-job.rules';
import { RESULTS_DUE } from '../../app-api/campaign-arena/campaign-results.service';
import { amountText } from '../../app-api/billing/catalogue.rules';
import { Review, REVIEW } from '../../app-api/billing/subscription.rules';
import { SubscriptionSyncService } from '../../app-api/billing/subscription-sync.service';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { dayText } from '../../notifications/notification-types';
import { NotificationsService } from '../../notifications/notifications.service';
import { AlertData, AlertKind, ALERT_GROUPS, ALERTS, alertText, resourceOf, workOf } from './alerts.rules';

type Tx = Prisma.TransactionClient;
type Row = Record<string, any>;

const EVERY_MS = 60_000;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/** One scan at a time, over every server. */
const LOCK = 7_310_038;
/** Work found by its own row, once: older rows are not looked at, so what was cleaned up does not come back. */
const LOOK_BACK = Prisma.raw(`interval '60 days'`);
const PER_PAGE = 20;
/** Closed by hand: not opened again for the same key. */
const BY_HAND = (Object.keys(ALERTS) as AlertKind[]).filter((k) => ALERTS[k].byHand);

interface Work<K extends AlertKind = AlertKind> {
  kind: K;
  key: string;
  data: AlertData[K];
}
const STUDENT = Prisma.sql`COALESCE(NULLIF(btrim((SELECT p.user_name FROM bx_block_profile_profiles p WHERE p.account_id = a.id ORDER BY p.id LIMIT 1)), ''), a.email, 'a student')`;

/**
 * The work that waits for the admins (the bell of the panel). Not events but the state of the data: every minute what waits now is read, new work
 * is added, more of the same makes it unread again, and what is done closes by itself for everybody. A scan that fails changes nothing.
 */
@Injectable()
export class AlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('AdminAlerts');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly emails: NotificationEmailsService,
    private readonly monthly: MonthlyJobService,
    private readonly billing: SubscriptionSyncService,
  ) {}

  /** Tests call scan() themselves. */
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.scan(), EVERY_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  // ------------------------------------------------------------------ what waits

  scan(): Promise<void> {
    this.running ??= this.round()
      .catch((e: unknown) => this.logger.warn(`Waiting work not read: ${(e as Error).message}`))
      .finally(() => (this.running = undefined));
    return this.running;
  }

  private async round(): Promise<void> {
    if (!(await this.notifications.ready())) return;
    const since = await this.notifications.since();
    const sources: Array<[AlertKind[], () => Promise<Work[]>]> = [
      [['prizes_to_ship'], () => this.prizesToShip()],
      [['parent_declined'], () => this.parentDeclined()],
      [['tip_needs_prizes'], () => this.tipNeedsPrizes()],
      [['contact_message'], () => this.contactMessages(since)],
      [['new_reports'], () => this.newReports(since)],
      [['dispute'], () => this.disputes()],
      [['subscription_review'], () => this.subscriptionReviews()],
      [['monthly_job'], () => this.monthlyJob()],
      [['arena_results_late'], () => this.lateResults()],
      [['weekly_missing'], () => this.weeklyMissing()],
    ];
    const read: AlertKind[] = [];
    const work: Work[] = [];
    for (const [kinds, find] of sources) {
      try {
        work.push(...(await find()));
        read.push(...kinds);
      } catch (e) {
        // What could not be read stays as it is: it is not "done".
        this.logger.warn(`${kinds[0]}: ${(e as Error).message}`);
      }
    }
    await this.prisma.$transaction((tx) => this.save(tx, read, work), { timeout: 60_000 });
  }

  private async save(tx: Tx, kinds: AlertKind[], work: Work[]): Promise<void> {
    const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK}::bigint) AS ok`;
    if (!lock.ok) return;
    const rows = JSON.stringify(work.map((w) => ({ kind: w.kind, key: w.key, resource: resourceOf(w.kind, w.data), data: w.data })));
    const X = Prisma.sql`jsonb_to_recordset(${rows}::jsonb) AS x(kind text, key text, resource text, data jsonb)`;
    await tx.$executeRaw`UPDATE admin_alerts w SET done_at = now() WHERE w.done_at IS NULL AND w.kind = ANY(${kinds}::text[]) AND NOT EXISTS (SELECT 1 FROM ${X} WHERE x.key = w.dedupe_key)`;
    // More of the same is unread again; less, or another name, only changes the text.
    await tx.$executeRaw`
      UPDATE admin_alerts w SET data = x.data, changed_at = CASE WHEN COALESCE((x.data->>'count')::int, 0) > COALESCE((w.data->>'count')::int, 0) THEN now() ELSE w.changed_at END
      FROM ${X} WHERE x.key = w.dedupe_key AND w.done_at IS NULL AND w.data IS DISTINCT FROM x.data`;
    const added = await tx.$queryRaw<{ kind: string; dedupe_key: string }[]>`
      INSERT INTO admin_alerts (kind, dedupe_key, resource, data) SELECT x.kind, x.key, x.resource, x.data FROM ${X}
      WHERE NOT EXISTS (SELECT 1 FROM admin_alerts o WHERE o.dedupe_key = x.key AND (o.done_at IS NULL OR (o.kind = ANY(${BY_HAND}::text[]) AND o.done_by IS NOT NULL)))
      ON CONFLICT (dedupe_key) WHERE done_at IS NULL DO NOTHING RETURNING kind, dedupe_key`;
    const isNew = new Set(added.map((r) => r.dedupe_key));
    for (const w of work) if (w.kind === 'dispute') await this.disputeEmails(tx, w as Work<'dispute'>, isNew.has(w.key));
  }

  /** Physical prizes that can be shipped now: claimed with an address, and a parent agreed. One line per competition or month. */
  private async prizesToShip(): Promise<Work[]> {
    const agreed = await this.parentAgreed();
    const out: Work[] = [];
    const add = (source: 'campaign' | 'tip' | 'monthly', key: string, r: Row, name: string) =>
      out.push({ kind: 'prizes_to_ship', key: `prizes_to_ship:${source}:${key}`, data: { source, id: r.id == null ? null : Number(r.id), month: r.month ?? null, year: r.year ?? null, name, count: r.n } });
    for (const r of await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.name, COUNT(*)::int AS n FROM campaign_reward_allocations t JOIN campaigns c ON c.id = t.campaign_id
      WHERE t.prize_type = 0 AND t.status = 1 AND t.shipped_at IS NULL AND c.status = 2 AND ${agreed} GROUP BY c.id, c.name`) add('campaign', String(r.id), r, r.name);
    for (const r of await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.title, COUNT(*)::int AS n FROM tip_competition_reward_allocations t JOIN tip_competitions c ON c.id = t.tip_competition_id
      WHERE t.prize_type = 0 AND t.status = 1 AND t.shipped_at IS NULL AND c.rewards_finalized IS TRUE AND c.status = 2 AND ${agreed} GROUP BY c.id, c.title`) add('tip', String(r.id), r, r.title);
    for (const r of await this.prisma.$queryRaw<Row[]>`
      SELECT t.month, t.year, COUNT(*)::int AS n FROM monthly_reward_allocations t
      WHERE t.prize_type = 0 AND (t.status = 1 OR t.claimed_at IS NOT NULL) AND t.shipped_at IS NULL AND t.delivered_at IS NULL AND ${agreed} GROUP BY t.month, t.year`) add('monthly', `${r.year}-${r.month}`, r, `Monthly titles, ${monthName(r.year, r.month)}`);
    return out;
  }

  /** db change 022: a prize is shipped only after a parent's yes. */
  private async parentAgreed(): Promise<Prisma.Sql> {
    return (await hasDbChange(this.prisma, 'tipVoting')) ? Prisma.sql`EXISTS (SELECT 1 FROM parent_consents k WHERE k.account_id = t.account_id AND k.status = 'accepted')` : Prisma.sql`true`;
  }

  private async parentDeclined(): Promise<Work[]> {
    if (!(await hasDbChange(this.prisma, 'tipVoting'))) return [];
    const from = (source: string, table: string, name: string, joins: string, where: string, extra: string) => Prisma.raw(`
      SELECT '${source}' AS source, t.id AS prize, t.account_id, ${extra}, ${name} AS name FROM ${table} t ${joins} WHERE t.prize_type = 0 AND t.shipped_at IS NULL AND t.delivered_at IS NULL${where}`);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT x.*, a.id AS account, ${STUDENT} AS student, EXTRACT(EPOCH FROM k.decided_at)::bigint::text AS decided
      FROM (${from('campaign', 'campaign_reward_allocations', 'c.name', 'JOIN campaigns c ON c.id = t.campaign_id', '', 'c.id AS id, NULL::int AS month, NULL::int AS year')}
        UNION ALL ${from('tip', 'tip_competition_reward_allocations', 'c.title', 'JOIN tip_competitions c ON c.id = t.tip_competition_id', ' AND c.rewards_finalized IS TRUE', 'c.id AS id, NULL::int AS month, NULL::int AS year')}
        UNION ALL ${from('monthly', 'monthly_reward_allocations', `''`, '', '', 'NULL::bigint AS id, t.month, t.year')}) x
      JOIN parent_consents k ON k.account_id = x.account_id JOIN accounts a ON a.id = x.account_id
      WHERE k.status = 'declined' AND k.decided_at > ${NOW} - ${LOOK_BACK} AND COALESCE(a.status, 0) <> 2`;
    return rows.map((r): Work<'parent_declined'> => ({
      kind: 'parent_declined', key: `parent_declined:${r.source}:${r.prize}:${r.decided}`,
      data: { source: r.source, id: r.id == null ? null : Number(r.id), month: r.month, year: r.year, name: r.source === 'monthly' ? `Monthly titles, ${monthName(r.year, r.month)}` : r.name, student: r.student, accountId: Number(r.account) },
    }));
  }

  /** Entries are closed and voting, when there is one, has ended; the prizes are not finalized. Without any entry there is nothing to give. */
  private async tipNeedsPrizes(): Promise<Work[]> {
    const v = await hasDbChange(this.prisma, 'tipVoting');
    const end = v ? Prisma.sql`COALESCE(c.voting_end_date, c.end_date)` : Prisma.sql`c.end_date`;
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.title, ${v ? Prisma.sql`c.voting_end_date IS NOT NULL` : Prisma.sql`false`} AS voting FROM tip_competitions c
      WHERE c.status IN (1, 2) AND c.rewards_finalized IS NOT TRUE AND ${end} <= ${NOW} AND ${end} > ${NOW} - ${LOOK_BACK} AND EXISTS (SELECT 1 FROM tip_submissions s WHERE s.tip_competition_id = c.id)`;
    return rows.map((r): Work<'tip_needs_prizes'> => ({ kind: 'tip_needs_prizes', key: `tip_needs_prizes:${r.id}`, data: { id: Number(r.id), name: r.title, voting: r.voting } }));
  }

  private async contactMessages(since: Date): Promise<Work[]> {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT m.id, m.account_id, COALESCE(NULLIF(btrim(m.name), ''), m.email, 'a student') AS student, left(regexp_replace(COALESCE(m.description, ''), '\\s+', ' ', 'g'), 200) AS text FROM contacts m
      WHERE m.created_at >= (${since}::timestamptz AT TIME ZONE 'UTC') AND m.created_at > ${NOW} - ${LOOK_BACK} AND m.description IS DISTINCT FROM '[removed: account deleted]'`;
    return rows.map((r): Work<'contact_message'> => ({ kind: 'contact_message', key: `contact_message:${r.id}`, data: { id: Number(r.id), student: r.student, text: r.text, accountId: r.account_id == null ? null : Number(r.account_id) } }));
  }

  /** Reports of the 2.0 app that nobody has looked at, one line per exercise or summary. */
  private async newReports(since: Date): Promise<Work[]> {
    if (!(await hasDbChange(this.prisma, 'studentFeedback'))) return [];
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT r.exercise_id, CASE WHEN r.exercise_id IS NULL THEN r.lesson_id END AS lesson_id, COUNT(*)::int AS n, MIN(l.name) AS lesson
      FROM bx_block_request_management_report_problems r LEFT JOIN bx_block_profile_lessons l ON l.id = r.lesson_id
      WHERE r.flow IS NOT NULL AND r.status = 'new' AND r.created_at >= (${since}::timestamptz AT TIME ZONE 'UTC') GROUP BY 1, 2`;
    return rows.map((r): Work<'new_reports'> => ({
      kind: 'new_reports', key: r.exercise_id == null ? `new_reports:lesson:${r.lesson_id ?? 'none'}` : `new_reports:exercise:${r.exercise_id}`,
      data: {
        exerciseId: r.exercise_id == null ? null : Number(r.exercise_id), lessonId: r.lesson_id == null ? null : Number(r.lesson_id), count: r.n,
        about: r.exercise_id == null ? `a summary${r.lesson ? ` of ${r.lesson}` : ''}` : `exercise ${r.exercise_id}${r.lesson ? ` (${r.lesson})` : ''}`,
      },
    }));
  }

  private async disputes(): Promise<Work[]> {
    if (!(await this.billing.disputesReady())) return [];
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT d.id, d.subscription_id, d.amount, d.currency, d.respond_by, a.id AS account, ${STUDENT} AS student FROM billing_disputes d JOIN billing_subscriptions s ON s.id = d.subscription_id JOIN accounts a ON a.id = s.account_id
      WHERE d.livemode = ${this.billing.livemode()} AND d.status IN ('needs_response', 'warning_needs_response')`;
    return rows.map((r): Work<'dispute'> => ({
      kind: 'dispute', key: `dispute:${r.id}`,
      data: { subscriptionId: Number(r.subscription_id), student: r.student, accountId: Number(r.account), amount: `${amountText(Number(r.amount), r.currency)} ${String(r.currency).toUpperCase()}`, respondBy: r.respond_by?.toISOString() ?? null },
    }));
  }

  /** To every admin who can manage subscriptions: when the bank asks, and again in the last 2 days. Each once. */
  private async disputeEmails(tx: Tx, w: Work<'dispute'>, isNew: boolean): Promise<void> {
    const left = w.data.respondBy ? new Date(w.data.respondBy).getTime() - Date.now() : null;
    const last = left !== null && left > 0 && left <= 2 * 86_400_000;
    if (!isNew && !last) return;
    const admins = (await tx.$queryRaw<{ id: bigint; email: string; role: string }[]>`SELECT u.id, u.email, r.name AS role FROM admin_users u JOIN roles r ON r.id = u.role_id`).filter((u) => workOf(u.role).includes('billing'));
    const by = w.data.respondBy ? ` The bank wants the answer by ${dayText(w.data.respondBy)}.` : '';
    await this.emails.enqueue(tx, admins.map((u) => ({
      key: `${w.key}:${last ? 'last' : 'new'}:${u.id}`, template: 'admin-dispute' as const, adminUserId: u.id, to: u.email, ...(w.data.respondBy ? { expiresAt: new Date(w.data.respondBy) } : {}),
      values: { name: 'there', headline: last ? 'Last days to answer a bank dispute' : 'A bank dispute needs an answer', detail: `${w.data.student}, ${w.data.amount}.${by} Answer it in Stripe. The subscriber is in Tedix Admin, under Subscriptions, Subscribers.` },
    })));
  }

  private async subscriptionReviews(): Promise<Work[]> {
    if (!(await this.billing.ready())) return [];
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT s.id, s.review_reason, a.id AS account, ${STUDENT} AS student FROM billing_subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.livemode = ${this.billing.livemode()} AND s.review_reason IS NOT NULL`;
    return rows.map((r): Work<'subscription_review'> => ({
      kind: 'subscription_review', key: `subscription_review:${r.id}:${r.review_reason}`, data: { subscriptionId: Number(r.id), student: r.student, accountId: Number(r.account), reason: REVIEW[r.review_reason as Review] ?? 'It has to be checked' },
    }));
  }

  /** Last month's titles: the job waits for thresholds, or gave up. From 2 hours after the month ended. */
  private async monthlyJob(): Promise<Work[]> {
    if (!(await this.monthly.ready())) return [];
    const due = this.monthly.dueMonth(new Date(Date.now() - 2 * 3_600_000));
    const [run] = await this.prisma.$queryRaw<{ status: string; attempts: number }[]>`SELECT status, attempts FROM monthly_reward_runs WHERE year = ${due.year} AND month = ${due.month}`;
    if (run?.status === 'completed') return [];
    const missing = (await this.monthly.missingThresholds()).length;
    const failed = !!run && run.attempts >= MAX_JOB_ATTEMPTS;
    if (!missing && !failed) return [];
    return [{ kind: 'monthly_job', key: `monthly_job:${due.year}-${due.month}`, data: { month: monthName(due.year, due.month), missing, failed } }];
  }

  private async lateResults(): Promise<Work[]> {
    if (!(await hasDbChange(this.prisma, 'arenaAttempts'))) return [];
    const rows = await this.prisma.$queryRaw<Row[]>`SELECT c.id, c.name FROM campaigns c WHERE ${RESULTS_DUE} AND (c.to_date < ${NOW} - interval '30 minutes' OR (c.status = 2 AND c.updated_at < ${NOW} - interval '30 minutes'))`;
    return rows.map((r): Work<'arena_results_late'> => ({ kind: 'arena_results_late', key: `arena_results_late:${r.id}`, data: { id: Number(r.id), name: r.name } }));
  }

  /** A country and grade with a challenge that ends within 2 days and none published for the week after it. */
  private async weeklyMissing(): Promise<Work[]> {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT date_trunc('hour', w.week_end_date + interval '30 minutes') AS week, array_agg(DISTINCT concat_ws(', ', g.name, c.name)) AS grades, COUNT(DISTINCT (w.country_id, w.category_id))::int AS n
      FROM weekly_challenges w LEFT JOIN categories g ON g.id = w.category_id LEFT JOIN account_block_countries c ON c.id = w.country_id
      WHERE w.status IN (1, 2) AND w.week_start_date <= ${NOW} AND w.week_end_date > ${NOW} AND w.week_end_date <= ${NOW} + interval '2 days'
        AND NOT EXISTS (SELECT 1 FROM weekly_challenges f WHERE f.status = 1 AND f.country_id = w.country_id AND f.category_id = w.category_id AND f.week_start_date >= w.week_end_date - interval '1 day' AND f.week_start_date < w.week_end_date + interval '6 days')
      GROUP BY 1`;
    return rows.map((r): Work<'weekly_missing'> => ({
      kind: 'weekly_missing', key: `weekly_missing:${r.week.toISOString().slice(0, 10)}`, data: { count: r.n, grades: (r.grades as string[]).map((g) => (/^\d/.test(g) ? `grade ${g}` : g)), weekStart: new Date(r.week.getTime() + 330 * 60_000).toISOString() },
    }));
  }

  // ------------------------------------------------------------------ what an admin sees

  /** Only the work this role may do; for the others an empty list, not an error: the bell is on every page. */
  async list(admin: { id: bigint; roleName: string }, q: { page: number; group?: string; view?: string }) {
    if (!(await this.notifications.ready())) return { ready: false, items: [], total: 0, unread: 0, page: q.page, perPage: PER_PAGE };
    const mine = workOf(admin.roleName);
    const kinds = ALERT_GROUPS.includes(q.group as never) ? (Object.keys(ALERTS) as AlertKind[]).filter((k) => ALERTS[k].group === q.group) : (Object.keys(ALERTS) as AlertKind[]);
    const where = Prisma.sql`w.resource = ANY(${mine}::text[]) AND w.kind = ANY(${kinds}::text[]) AND ${q.view === 'done' ? Prisma.sql`w.done_at IS NOT NULL` : Prisma.sql`w.done_at IS NULL`}`;
    const [[{ total }], rows, unread] = await Promise.all([
      this.prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total FROM admin_alerts w WHERE ${where}`,
      this.prisma.$queryRaw<Row[]>`
        SELECT w.id, w.kind, w.data, w.changed_at, w.done_at, u.email AS done_by, (r.read_at IS NOT NULL AND r.read_at >= w.changed_at) AS read
        FROM admin_alerts w LEFT JOIN admin_alert_reads r ON r.alert_id = w.id AND r.admin_user_id = ${admin.id} LEFT JOIN admin_users u ON u.id = w.done_by
        WHERE ${where} ORDER BY ${q.view === 'done' ? Prisma.sql`w.done_at DESC` : Prisma.sql`w.changed_at DESC`}, w.id DESC LIMIT ${PER_PAGE} OFFSET ${(q.page - 1) * PER_PAGE}`,
      this.unread(admin),
    ]);
    const items = rows.flatMap((r) => {
      const text = alertText(r.kind, r.data);
      return text ? [{ id: Number(r.id), kind: r.kind, group: ALERTS[r.kind as AlertKind].group, ...text, read: r.read || !!r.done_at, at: r.changed_at, doneAt: r.done_at, doneBy: r.done_by, canMarkDone: !r.done_at && !!ALERTS[r.kind as AlertKind].byHand }] : [];
    });
    return { ready: true, items, total, unread, page: q.page, perPage: PER_PAGE };
  }

  async unread(admin: { id: bigint; roleName: string }): Promise<number> {
    if (!(await this.notifications.ready())) return 0;
    const [r] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM admin_alerts w WHERE w.done_at IS NULL AND w.resource = ANY(${workOf(admin.roleName)}::text[])
        AND NOT EXISTS (SELECT 1 FROM admin_alert_reads r WHERE r.alert_id = w.id AND r.admin_user_id = ${admin.id} AND r.read_at >= w.changed_at)`;
    return r.n;
  }

  /** One, or all. Work of another role is not found. */
  async read(admin: { id: bigint; roleName: string }, id?: bigint): Promise<{ unread: number }> {
    if (id !== undefined) await this.mine(admin, id);
    if (await this.notifications.ready()) {
      await this.prisma.$executeRaw`
        INSERT INTO admin_alert_reads (alert_id, admin_user_id) SELECT w.id, ${admin.id} FROM admin_alerts w WHERE w.resource = ANY(${workOf(admin.roleName)}::text[]) AND ${id === undefined ? Prisma.sql`w.done_at IS NULL` : Prisma.sql`w.id = ${id}`}
        ON CONFLICT (alert_id, admin_user_id) DO UPDATE SET read_at = now()`;
    }
    return { unread: await this.unread(admin) };
  }

  /** Only work that does not close by itself: a message that was answered, a prize that will not be sent. */
  async done(admin: { id: bigint; roleName: string }, id: bigint): Promise<{ unread: number }> {
    const w = await this.mine(admin, id);
    if (!ALERTS[w.kind as AlertKind]?.byHand) baseError('This closes by itself when the work is done.');
    await this.prisma.$executeRaw`UPDATE admin_alerts SET done_at = now(), done_by = ${admin.id} WHERE id = ${id} AND done_at IS NULL`;
    return { unread: await this.unread(admin) };
  }

  private async mine(admin: { roleName: string }, id: bigint): Promise<{ kind: string }> {
    const [w] = (await this.notifications.ready()) ? await this.prisma.$queryRaw<{ kind: string }[]>`SELECT kind FROM admin_alerts WHERE id = ${id} AND resource = ANY(${workOf(admin.roleName)}::text[])` : [];
    if (!w) throw new NotFoundException('Notification not found');
    return w;
  }
}

const monthName = (year: number, month: number) => new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
