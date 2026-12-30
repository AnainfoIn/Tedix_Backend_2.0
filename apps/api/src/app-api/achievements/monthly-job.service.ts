import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { APP_TIME_ZONE } from '../../common/time-zone';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { NewNotification, NotificationsService } from '../../notifications/notifications.service';
import { wonEmail, wonOf } from '../../notifications/prize-messages';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { isGift, MetricKey, metricKeyOf, TITLE_NAMES, Ym, ymAt, ymIndex, ymOf } from './monthly-achievements.rules';
import { buildStudents, ConfigForRun, MAX_JOB_ATTEMPTS, selectWinners, SessionRow, StudentMonth, TitleResult, validCriteria } from './monthly-job.rules';

type Db = Prisma.TransactionClient | PrismaService;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const CHECK_INTERVAL_MS = 10 * 60_000;
const ALLOCATION_CLASS = 'BxBlockEducationalGamification::MonthlyRewardAllocation';
const GIFT_CLASS = 'BxBlockEducationalGamification::RewardGift';
/** One instance at a time processes a month (two servers, or the job and an admin's "Process now"). */
const JOB_LOCK = Prisma.sql`hashtext('monthly-reward-job')`;


export interface ConfigRow {
  id: bigint;
  metricType: number;
  priority: number;
  active: boolean | null;
  winnerCount: number | null;
  prizeType: number;
  xpAmount: number | null;
  rewardGiftId: bigint | null;
  rewardGiftName: string | null;
  criteria: unknown;
}

/** The settings of a month as the job used them (monthly_reward_runs.configs): what the app shows for that month. */
export interface ConfigSnapshot {
  configId: number;
  metricKey: MetricKey;
  priority: number;
  active: boolean;
  winnerCount: number;
  prizeType: 'xp' | 'gift';
  xpAmount: number | null;
  rewardGiftId: number | null;
  rewardGiftName: string | null;
  criteria: Record<string, number> | null;
}

export type RunOutcome =
  | { status: 'completed'; runId: bigint; year: number; month: number; winners: number }
  | { status: 'skipped'; year: number; month: number; reason: 'already_processed' | 'gave_up' | 'thresholds_missing' | 'needs_db_change' };

/**
 * The monthly rewards job (docs/XP_AND_MONTHLY_REWARDS.md §3). Every 10 minutes, once db change 025 is applied and every
 * active title has its thresholds (Admin › Monthly Rewards › Job & thresholds; until then nothing is given and the month
 * waits), it processes **last month** (India time) once it has ended and has no completed run:
 * in ONE transaction, the run row (with the settings used), the allocations (each title on its own: a student can win several) (a copy of the prize; XP prizes pending
 * until the student collects them, gifts pending until claimed), the popup flag of the winners, and Rails'
 * last_processed_* on the configs. A failure saves nothing, is recorded on the run (attempts, last_error) and tried again
 * at the next check, up to MAX_JOB_ATTEMPTS; older months are never processed. No XP is credited here.
 */
@Injectable()
export class MonthlyJobService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('MonthlyRewardJob');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), CHECK_INTERVAL_MS);
    this.timer.unref();
    setTimeout(() => void this.tick(), 30_000).unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  ready() {
    return hasDbChange(this.prisma, 'monthlyRewardJob');
  }

  /** The month the job processes now: last month, India time. */
  dueMonth(now: Date = new Date()): Ym {
    return ymOf(ymIndex(ymAt(now)) - 1);
  }

  /** One check of the timer (tests call it themselves). */
  async tick(): Promise<RunOutcome | null> {
    if (this.running) return null;
    this.running = true;
    try {
      return await this.process(this.dueMonth(), { manual: false });
    } catch (e) {
      this.logger.error(`Monthly rewards not processed, tried again later: ${(e as Error).message}`);
      return null;
    } finally {
      this.running = false;
    }
  }

  /**
   * Processes a month: only last month (never an older or the current one). `manual`: an admin's "Process now", which
   * also starts again a run that gave up after MAX_JOB_ATTEMPTS.
   */
  async process(m: Ym, opts: { manual: boolean }): Promise<RunOutcome> {
    if (!(await this.ready())) return { status: 'skipped', ...m, reason: 'needs_db_change' };
    // An active title without thresholds would be skipped for good once the month is given: wait until Admin sets them all.
    if ((await this.missingThresholds()).length) return { status: 'skipped', ...m, reason: 'thresholds_missing' };
    const due = this.dueMonth();
    if (ymIndex(m) !== ymIndex(due)) throw new Error(`Only last month (${due.year}-${due.month}) is processed, not ${m.year}-${m.month}`);
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${JOB_LOCK})`;
          const [run] = await tx.$queryRaw<{ id: bigint; status: string; attempts: number }[]>`
            SELECT id, status, attempts FROM monthly_reward_runs WHERE year = ${m.year} AND month = ${m.month} FOR UPDATE`;
          if (run?.status === 'completed') return { status: 'skipped' as const, ...m, reason: 'already_processed' as const };
          if (run && !opts.manual && run.attempts >= MAX_JOB_ATTEMPTS) return { status: 'skipped' as const, ...m, reason: 'gave_up' as const };
          return this.write(tx, m, run ?? null);
        },
        { timeout: 120_000, maxWait: 30_000 },
      );
    } catch (e) {
      const message = (e as Error).message.slice(0, 2000);
      await this.prisma.$executeRaw`
        INSERT INTO monthly_reward_runs (year, month, source, status, attempts, started_at, finished_at, last_error, created_at, updated_at)
        VALUES (${m.year}, ${m.month}, 'node', 'failed', 1, now(), now(), ${message}, now(), now())
        ON CONFLICT (year, month) DO UPDATE SET status = 'failed', attempts = monthly_reward_runs.attempts + 1, finished_at = now(),
          last_error = EXCLUDED.last_error, updated_at = now()
        WHERE monthly_reward_runs.status <> 'completed'`.catch(() => undefined);
      this.logger.error(`Monthly rewards of ${m.year}-${m.month} failed: ${message}`);
      throw e;
    }
  }

  /** The active titles whose thresholds are not set (or not valid): the job waits for them. */
  async missingThresholds(): Promise<MetricKey[]> {
    if (!(await this.ready())) return [];
    const configs = await this.configs(this.prisma);
    return configs.filter((c) => c.active && metricKeyOf(c.metricType) && !validCriteria(metricKeyOf(c.metricType)!, c.criteria)).map((c) => metricKeyOf(c.metricType)!);
  }

  /** The winners a month would get now, without saving anything (Admin › Preview). Any month up to the current one. */
  async preview(m: Ym) {
    const configs = await this.configs(this.prisma);
    const students = await this.students(this.prisma, m);
    const existing = await this.rewardedIn(this.prisma, m);
    const alreadyRewarded = new Set([...existing.values()].flatMap((ids) => [...ids])).size;
    return { configs, students, alreadyRewarded, results: selectWinners(configs.map(forRun), students, existing) };
  }

  // ------------------------------------------------------------------ writing a month

  private async write(tx: Prisma.TransactionClient, m: Ym, run: { id: bigint; attempts: number } | null): Promise<RunOutcome> {
    const configs = await this.configs(tx);
    const students = await this.students(tx, m);
    const existing = await this.rewardedIn(tx, m);
    const results = selectWinners(configs.map(forRun), students, existing);
    const snapshot = configs.map(snapshotOf);
    const stats = statsOf(students, results);

    const [saved] = run
      ? await tx.$queryRaw<{ id: bigint }[]>`
          UPDATE monthly_reward_runs SET status = 'completed', attempts = attempts + 1, started_at = now(), finished_at = now(), last_error = NULL,
                 configs = ${JSON.stringify(snapshot)}::jsonb, stats = ${JSON.stringify(stats)}::jsonb, updated_at = now()
           WHERE id = ${run.id} RETURNING id`
      : await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO monthly_reward_runs (year, month, source, status, attempts, started_at, finished_at, configs, stats, created_at, updated_at)
          VALUES (${m.year}, ${m.month}, 'node', 'completed', 1, now(), now(), ${JSON.stringify(snapshot)}::jsonb, ${JSON.stringify(stats)}::jsonb, now(), now())
          RETURNING id`;

    const byId = new Map(configs.map((c) => [c.id.toString(), c]));
    const giftBlobs = await this.giftBlobs(tx, configs.filter((c) => isGift(c.prizeType) && c.rewardGiftId != null).map((c) => c.rewardGiftId as bigint));
    let winners = 0;
    for (const r of results) {
      const c = byId.get(r.configId.toString())!;
      for (const w of r.winners) {
        const gift = isGift(c.prizeType);
        const [a] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO monthly_reward_allocations (monthly_reward_config_id, month, year, metric_type, prize_type, xp_amount, account_id, rank, metric_value,
                 status, reward_gift_id, reward_gift_name, run_id, created_at, updated_at)
          VALUES (${c.id}, ${m.month}, ${m.year}, ${c.metricType}, ${c.prizeType}, ${gift ? null : c.xpAmount}, ${w.accountId}, ${w.rank}, ${w.value},
                 0, ${gift ? c.rewardGiftId : null}, ${gift ? c.rewardGiftName : null}, ${saved.id}, ${NOW}, ${NOW})
          RETURNING id`;
        // The gift's image as it is today, kept with the reward (as Rails' snapshot): a later change of the gift keeps this one.
        const blob = gift && c.rewardGiftId != null ? giftBlobs.get(c.rewardGiftId.toString()) : undefined;
        if (blob) await this.storage.attachBlob(tx, ALLOCATION_CLASS, a.id, 'reward_gift_image', blob);
        winners++;
      }
    }
    const ids = results.flatMap((r) => r.winners.map((w) => w.accountId));
    await this.tellWinners(tx, m, saved.id);
    if (ids.length) await tx.$executeRaw`UPDATE accounts SET show_monthly_reward_popup = true WHERE id IN (${Prisma.join(ids)})`;
    // Rails' "last processed" on each active config (shown in Admin), and Rails never processes this month again.
    await tx.$executeRaw`UPDATE monthly_reward_configs SET last_processed_month = ${m.month}, last_processed_year = ${m.year}, processing = false, updated_at = ${NOW} WHERE active IS TRUE`;
    this.logger.log(`Monthly rewards of ${m.year}-${m.month}: ${winners} winner(s), run ${saved.id}`);
    return { status: 'completed', runId: saved.id, ...m, winners };
  }

  /** One notification per student for all their titles of the month, with what they won. The popup of the app stays as it is. */
  private async tellWinners(tx: Prisma.TransactionClient, m: Ym, runId: bigint) {
    const rows = await tx.$queryRaw<Array<{ id: bigint; account_id: bigint; metric_type: number; prize_type: number; gift: string | null; xp: number | null }>>`
      SELECT id, account_id, metric_type, prize_type, reward_gift_name AS gift, xp_amount AS xp FROM monthly_reward_allocations WHERE run_id = ${runId} ORDER BY account_id, metric_type, id`;
    const byAccount = new Map<bigint, typeof rows>();
    for (const r of rows) byAccount.set(r.account_id, [...(byAccount.get(r.account_id) ?? []), r]);
    await this.notifications.add(tx, [...byAccount].map(([accountId, mine]): NewNotification => {
      const titles = mine.map((r) => TITLE_NAMES[metricKeyOf(r.metric_type)!] ?? 'Monthly title');
      const won = wonOf(mine.filter((r) => isGift(r.prize_type) || r.xp).map((r) => ({ key: `monthly-${Number(r.id)}` as const, gift: isGift(r.prize_type) ? (r.gift ?? '') : null, xp: r.xp })));
      return {
        accountId, kind: 'monthly_titles', key: `monthly_titles:${m.year}-${m.month}:${accountId}`, data: { month: m.month, year: m.year, titles, ...won },
        email: wonEmail(won, titles.length === 1 ? `You won a title: ${titles[0]}` : `You won ${titles.length} titles`, this.env.app.webUrl),
      };
    }));
  }

  // ------------------------------------------------------------------ reading

  async configs(db: Db): Promise<ConfigRow[]> {
    return db.$queryRaw<ConfigRow[]>`
      SELECT c.id, c.metric_type AS "metricType", c.priority, c.active, c.winner_count AS "winnerCount", c.prize_type AS "prizeType", c.xp_amount AS "xpAmount",
             c.reward_gift_id AS "rewardGiftId", g.name AS "rewardGiftName", c.criteria
        FROM monthly_reward_configs c LEFT JOIN reward_gifts g ON g.id = c.reward_gift_id
       WHERE c.metric_type BETWEEN 0 AND 8
       ORDER BY c.priority, c.id`;
  }

  /** The titles already given in the month (Rails, or given another way): the same student never gets the same title twice. */
  private async rewardedIn(db: Db, m: Ym): Promise<Map<MetricKey, Set<string>>> {
    const rows = await db.$queryRaw<{ id: bigint; metricType: number }[]>`
      SELECT DISTINCT account_id AS id, metric_type AS "metricType" FROM monthly_reward_allocations WHERE year = ${m.year} AND month = ${m.month}`;
    const out = new Map<MetricKey, Set<string>>();
    for (const r of rows) {
      const key = metricKeyOf(r.metricType);
      if (!key) continue;
      if (!out.has(key)) out.set(key, new Set());
      out.get(key)!.add(r.id.toString());
    }
    return out;
  }

  /**
   * What each eligible student did in the month (monthly-job.rules.ts buildStudents): the sessions of the month and the
   * month before that ended by finishing or by the time limit (Lessons: finished; Puzzle Mix, Training Arena without a
   * campaign, Weekly Challenge: finished or timed out), with their answers; the Weekly Challenges of the month (by the
   * challenge's week); the Shadows unlocked. Periodic and Special Arena (campaigns) are never read. Eligible: student role,
   * verified, regular status, not blacklisted, not suspended today, not a guest.
   */
  async students(db: Db, m: Ym): Promise<StudentMonth[]> {
    const tz = Prisma.raw(`'${APP_TIME_ZONE}'`);
    const bounds = Prisma.sql`
      b AS (
        SELECT (make_timestamp(${m.year}::int, ${m.month}::int, 1, 0, 0, 0) AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS from_utc,
               ((make_timestamp(${m.year}::int, ${m.month}::int, 1, 0, 0, 0) + interval '1 month') AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS to_utc,
               ((make_timestamp(${m.year}::int, ${m.month}::int, 1, 0, 0, 0) - interval '1 month') AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS prev_utc
      ), eligible AS (
        SELECT a.id FROM accounts a JOIN roles r ON r.id = a.role_id
         WHERE LOWER(TRIM(r.name)) = 'student' AND a.activated IS TRUE AND COALESCE(a.status, 0) = 0 AND a.is_blacklisted IS NOT TRUE
           AND (a.suspend_until IS NULL OR a.suspend_until < (now() AT TIME ZONE ${tz})::date)
           AND a.email NOT LIKE 'guest-%@guest.invalid'
      )`;
    // Rails attempt status: 0 correct without hint, 1 correct with hint, 2 Solution, 3 Skip.
    const answers = (t: string) =>
      Prisma.raw(`COUNT(${t}.id)::int AS answers,
        COUNT(${t}.id) FILTER (WHERE ${t}.status = 0 AND COALESCE(${t}.retry_count, 0) = 0 AND ${t}.is_retry IS NOT TRUE)::int AS first_try,
        COUNT(${t}.id) FILTER (WHERE ${t}.status IN (0, 1))::int AS correct,
        COALESCE(SUM(${t}.xp_earned), 0)::int AS xp, COALESCE(SUM(${t}.time_taken_in_seconds), 0)::int AS seconds`);
    const sessions = await db.$queryRaw<Record<string, unknown>[]>`
      WITH ${bounds}
      SELECT x.*, (x.completed_at >= b.from_utc) AS current,
             EXTRACT(DAY FROM ((x.completed_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz}))::int AS day
        FROM b, (
          SELECT 'lesson' AS kind, s.account_id, s.completed_at, s.lesson_id, ${answers('t')}
            FROM b JOIN lesson_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
            LEFT JOIN lesson_attempts t ON t.lesson_session_id = s.id
           WHERE s.status = 1 AND s.account_id IN (SELECT id FROM eligible) GROUP BY s.id
          UNION ALL
          SELECT 'puzzle_mix', s.account_id, s.completed_at, NULL, ${answers('t')}
            FROM b JOIN puzzle_mix_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
            LEFT JOIN puzzle_mix_attempts t ON t.puzzle_mix_session_id = s.id
           WHERE s.status IN (1, 2) AND s.account_id IN (SELECT id FROM eligible) GROUP BY s.id
          UNION ALL
          SELECT 'training', s.account_id, s.completed_at, NULL, ${answers('t')}
            FROM b JOIN arena_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
            LEFT JOIN arena_attempts t ON t.arena_session_id = s.id
           WHERE s.status IN (1, 2) AND s.arena_type = 0 AND s.campaign_id IS NULL AND s.account_id IN (SELECT id FROM eligible) GROUP BY s.id
          UNION ALL
          SELECT 'weekly', s.account_id, s.completed_at, NULL, ${answers('t')}
            FROM b JOIN weekly_challenge_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
            LEFT JOIN weekly_challenge_attempts t ON t.weekly_challenge_session_id = s.id
           WHERE s.status IN (1, 2) AND s.account_id IN (SELECT id FROM eligible) GROUP BY s.id
        ) x`;
    // Weekly Challenges of the month (their week starts in it, India time). Offered to a student: published for the
    // student's country and grade, or played by them. Solved: every exercise ends correct (a right answer after a retry
    // counts, as the Weekly Shadow); at the first try: every one without a mistake or hint.
    const exerciseCount = (await hasDbChange(this.prisma, 'weeklyExercises')) ? Prisma.sql`cardinality(w.exercise_ids)` : Prisma.sql`0`;
    const weekly = await db.$queryRaw<Record<string, unknown>[]>`
      WITH ${bounds}, ch AS (
        SELECT w.id, w.category_id, w.country_id, w.status, GREATEST(${exerciseCount}, 1) AS exercises FROM weekly_challenges w, b
         WHERE w.week_start_date >= b.from_utc AND w.week_start_date < b.to_utc AND w.status IN (1, 2)
      ), played AS (
        SELECT s.account_id, s.weekly_challenge_id AS challenge_id, s.completed_at, s.status,
               COUNT(t.id) AS answers, COUNT(t.id) FILTER (WHERE t.status IN (0, 1)) AS correct,
               COUNT(t.id) FILTER (WHERE t.status = 0 AND COALESCE(t.retry_count, 0) = 0 AND t.is_retry IS NOT TRUE) AS first_try,
               COALESCE(SUM(t.time_taken_in_seconds), 0) AS seconds
          FROM weekly_challenge_sessions s LEFT JOIN weekly_challenge_attempts t ON t.weekly_challenge_session_id = s.id
         WHERE s.weekly_challenge_id IN (SELECT id FROM ch) AND s.account_id IN (SELECT id FROM eligible)
         GROUP BY s.id
      ), offered AS (
        SELECT p.account_id, ch.id AS challenge_id FROM bx_block_profile_profiles p JOIN ch ON ch.category_id = p.category_id AND ch.country_id = p.country_id
         WHERE ch.status = 1 AND p.account_id IN (SELECT id FROM eligible)
        UNION SELECT account_id, challenge_id FROM played
      )
      SELECT o.account_id AS "accountId", COUNT(*)::int AS offered,
             COUNT(*) FILTER (WHERE p.status IN (1, 2) AND p.correct >= ch.exercises AND p.correct = p.answers)::int AS solved,
             COUNT(*) FILTER (WHERE p.status IN (1, 2) AND p.first_try >= ch.exercises AND p.first_try = p.answers)::int AS "solvedFirstTry",
             COALESCE(SUM(p.seconds) FILTER (WHERE p.status IN (1, 2)), 0)::int AS seconds,
             MAX(p.completed_at) FILTER (WHERE p.status IN (1, 2) AND p.correct >= ch.exercises AND p.correct = p.answers) AS "lastSolvedAt"
        FROM offered o JOIN ch ON ch.id = o.challenge_id LEFT JOIN played p ON p.account_id = o.account_id AND p.challenge_id = o.challenge_id
       GROUP BY o.account_id`;
    const shadows = await db.$queryRaw<{ accountId: bigint; count: number; lastAt: Date | null }[]>`
      WITH ${bounds}
      SELECT s.account_id AS "accountId", COUNT(DISTINCT s.shadow_id)::int AS count, MAX(COALESCE(s.unlocked_at, s.created_at)) AS "lastAt"
        FROM account_shadows s, b
       WHERE COALESCE(s.unlocked_at, s.created_at) >= b.from_utc AND COALESCE(s.unlocked_at, s.created_at) < b.to_utc
         AND s.account_id IN (SELECT id FROM eligible)
       GROUP BY s.account_id`;
    const n = (v: unknown) => Number(v ?? 0);
    const t = (v: unknown) => (v instanceof Date ? v.getTime() : v == null ? 0 : new Date(String(v)).getTime());
    return buildStudents(
      sessions.map((r) => ({
        accountId: BigInt(String(r.account_id)),
        kind: r.kind as SessionRow['kind'],
        month: r.current ? 'current' : 'previous',
        endedAt: t(r.completed_at),
        day: n(r.day),
        lessonId: r.lesson_id == null ? null : BigInt(String(r.lesson_id)),
        answers: n(r.answers),
        firstTry: n(r.first_try),
        correct: n(r.correct),
        xp: n(r.xp),
        seconds: n(r.seconds),
      })),
      weekly.map((r) => ({
        accountId: BigInt(String(r.accountId)),
        offered: n(r.offered),
        solved: n(r.solved),
        solvedFirstTry: n(r.solvedFirstTry),
        seconds: n(r.seconds),
        lastSolvedAt: r.lastSolvedAt == null ? null : t(r.lastSolvedAt),
      })),
      shadows.map((r) => ({ accountId: BigInt(String(r.accountId)), count: n(r.count), lastAt: r.lastAt == null ? null : t(r.lastAt) })),
    );
  }

  /** The image blob of each gift today (Active Storage), to keep a copy with each gift reward. */
  private async giftBlobs(db: Db, giftIds: bigint[]): Promise<Map<string, bigint>> {
    if (!giftIds.length) return new Map();
    const rows = await db.$queryRaw<{ id: bigint; blob: bigint }[]>`
      SELECT DISTINCT ON (record_id) record_id AS id, blob_id AS blob FROM active_storage_attachments
       WHERE record_type = ${GIFT_CLASS} AND name = 'image' AND record_id IN (${Prisma.join(giftIds)}) ORDER BY record_id, id DESC`;
    return new Map(rows.map((r) => [r.id.toString(), r.blob]));
  }
}

export const forRun = (c: ConfigRow): ConfigForRun => ({
  id: c.id,
  metricKey: metricKeyOf(c.metricType)!,
  priority: Number(c.priority),
  active: !!c.active,
  winnerCount: Number(c.winnerCount ?? 0),
  criteria: c.criteria,
});

export function snapshotOf(c: ConfigRow): ConfigSnapshot {
  const criteria = c.criteria && typeof c.criteria === 'object' && Object.keys(c.criteria).length ? (c.criteria as Record<string, number>) : null;
  return {
    configId: Number(c.id),
    metricKey: metricKeyOf(c.metricType)!,
    priority: Number(c.priority),
    active: !!c.active,
    winnerCount: Number(c.winnerCount ?? 0),
    prizeType: isGift(c.prizeType) ? 'gift' : 'xp',
    xpAmount: isGift(c.prizeType) ? null : c.xpAmount,
    rewardGiftId: isGift(c.prizeType) && c.rewardGiftId != null ? Number(c.rewardGiftId) : null,
    rewardGiftName: isGift(c.prizeType) ? c.rewardGiftName : null,
    criteria,
  };
}

export function statsOf(students: StudentMonth[], results: TitleResult[]) {
  return {
    studentsWithActivity: students.length,
    winners: results.reduce((n, r) => n + r.winners.length, 0),
    titles: results.map((r) => ({ metricKey: r.metricKey, skipped: r.skipped, eligible: r.eligible, alreadyRewarded: r.alreadyRewarded, winners: r.winners.length })),
  };
}
