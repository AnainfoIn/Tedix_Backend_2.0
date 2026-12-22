import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { APP_TIME_ZONE } from '../../common/time-zone';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { isGift, MetricKey, metricKeyOf, Ym, ymAt, ymIndex, ymOf } from './monthly-achievements.rules';
import { ConfigForRun, MAX_JOB_ATTEMPTS, selectWinners, StudentMonth, TitleResult } from './monthly-job.rules';

type Db = Prisma.TransactionClient | PrismaService;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const CHECK_INTERVAL_MS = 10 * 60_000;
const ALLOCATION_CLASS = 'BxBlockEducationalGamification::MonthlyRewardAllocation';
const GIFT_CLASS = 'BxBlockEducationalGamification::RewardGift';
/** One instance at a time processes a month (two servers, or the job and an admin's "Process now"). */
const JOB_LOCK = Prisma.sql`hashtext('monthly-reward-job')`;

/** `MONTHLY_REWARDS_ENABLED=true` turns the job on (off by default, so Rails' job can be stopped first: docs/DB_CHANGES.md 025). */
export const monthlyJobEnabled = () => (process.env.MONTHLY_REWARDS_ENABLED ?? '').trim().toLowerCase() === 'true';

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
  | { status: 'skipped'; year: number; month: number; reason: 'already_processed' | 'gave_up' | 'disabled' | 'needs_db_change' };

/**
 * The monthly rewards job (docs/XP_AND_MONTHLY_REWARDS.md §3). Every 10 minutes, when `MONTHLY_REWARDS_ENABLED=true`
 * and db change 025 is applied, it processes **last month** (India time) once it has ended and has no completed run:
 * in ONE transaction, the run row (with the settings used), the allocations (a copy of the prize; XP prizes pending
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
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    if (!monthlyJobEnabled()) {
      this.logger.log('Monthly rewards job is off (MONTHLY_REWARDS_ENABLED is not true)');
      return;
    }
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
    if (!monthlyJobEnabled()) return { status: 'skipped', ...m, reason: 'disabled' };
    if (!(await this.ready())) return { status: 'skipped', ...m, reason: 'needs_db_change' };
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

  /** The winners a month would get now, without saving anything (Admin › Preview). Any month up to the current one. */
  async preview(m: Ym) {
    const configs = await this.configs(this.prisma);
    const students = await this.students(this.prisma, m);
    const existing = await this.rewardedIn(this.prisma, m);
    return { configs, students, existing, results: selectWinners(configs.map(forRun), students, existing) };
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
    if (ids.length) await tx.$executeRaw`UPDATE accounts SET show_monthly_reward_popup = true WHERE id IN (${Prisma.join(ids)})`;
    // Rails' "last processed" on each active config (shown in Admin), and Rails never processes this month again.
    await tx.$executeRaw`UPDATE monthly_reward_configs SET last_processed_month = ${m.month}, last_processed_year = ${m.year}, processing = false, updated_at = ${NOW} WHERE active IS TRUE`;
    this.logger.log(`Monthly rewards of ${m.year}-${m.month}: ${winners} winner(s), run ${saved.id}`);
    return { status: 'completed', runId: saved.id, ...m, winners };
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

  /** Accounts that already have a reward in the month (Rails, or given another way): never a second one. */
  private async rewardedIn(db: Db, m: Ym): Promise<bigint[]> {
    const rows = await db.$queryRaw<{ id: bigint }[]>`SELECT DISTINCT account_id AS id FROM monthly_reward_allocations WHERE year = ${m.year} AND month = ${m.month}`;
    return rows.map((r) => r.id);
  }

  /**
   * What each eligible student did in the month, from completed sessions (status 1, by completed_at in India time) of
   * Lessons, Puzzle Mix, Training Arena (arena_type 0 without a campaign) and Weekly Challenge; Periodic and Special Arena
   * attempts are not counted. XP = the answers' xp_earned (before any Shield). "First try" (provisional, §2b): an answer
   * that earned XP and is not a retry. Eligible: student role, verified, status regular, not blacklisted, not suspended
   * today, not a guest.
   */
  async students(db: Db, m: Ym): Promise<StudentMonth[]> {
    const tz = Prisma.raw(`'${APP_TIME_ZONE}'`);
    const rows = await db.$queryRaw<Record<string, unknown>[]>`
      WITH b AS (
        SELECT (make_timestamp(${m.year}::int, ${m.month}::int, 1, 0, 0, 0) AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS from_utc,
               ((make_timestamp(${m.year}::int, ${m.month}::int, 1, 0, 0, 0) + interval '1 month') AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS to_utc,
               ((make_timestamp(${m.year}::int, ${m.month}::int, 1, 0, 0, 0) - interval '1 month') AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS prev_utc
      ), eligible AS (
        SELECT a.id FROM accounts a JOIN roles r ON r.id = a.role_id
         WHERE LOWER(TRIM(r.name)) = 'student' AND a.activated IS TRUE AND COALESCE(a.status, 0) = 0 AND a.is_blacklisted IS NOT TRUE
           AND (a.suspend_until IS NULL OR a.suspend_until < (now() AT TIME ZONE ${tz})::date)
           AND a.email NOT LIKE 'guest-%@guest.invalid'
      ), sess AS (
        SELECT 'lesson' AS kind, s.account_id, s.completed_at, s.lesson_id, COALESCE(SUM(t.xp_earned), 0) AS xp, COUNT(t.id) AS answers,
               COUNT(t.id) FILTER (WHERE t.xp_earned > 0 AND t.is_retry IS NOT TRUE) AS first_try, COALESCE(SUM(t.time_taken_in_seconds), 0) AS seconds
          FROM b JOIN lesson_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
          LEFT JOIN lesson_attempts t ON t.lesson_session_id = s.id
         WHERE s.status = 1 GROUP BY s.id
        UNION ALL
        SELECT 'puzzle_mix', s.account_id, s.completed_at, NULL, COALESCE(SUM(t.xp_earned), 0), COUNT(t.id),
               COUNT(t.id) FILTER (WHERE t.xp_earned > 0 AND t.is_retry IS NOT TRUE), COALESCE(SUM(t.time_taken_in_seconds), 0)
          FROM b JOIN puzzle_mix_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
          LEFT JOIN puzzle_mix_attempts t ON t.puzzle_mix_session_id = s.id
         WHERE s.status = 1 GROUP BY s.id
        UNION ALL
        SELECT 'training', s.account_id, s.completed_at, NULL, COALESCE(SUM(t.xp_earned), 0), COUNT(t.id),
               COUNT(t.id) FILTER (WHERE t.xp_earned > 0 AND t.is_retry IS NOT TRUE), COALESCE(SUM(t.time_taken_in_seconds), 0)
          FROM b JOIN arena_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
          LEFT JOIN arena_attempts t ON t.arena_session_id = s.id
         WHERE s.status = 1 AND s.arena_type = 0 AND s.campaign_id IS NULL GROUP BY s.id
        UNION ALL
        SELECT 'weekly', s.account_id, s.completed_at, NULL, COALESCE(SUM(t.xp_earned), 0), COUNT(t.id),
               COUNT(t.id) FILTER (WHERE t.xp_earned > 0 AND t.is_retry IS NOT TRUE), COALESCE(SUM(t.time_taken_in_seconds), 0)
          FROM b JOIN weekly_challenge_sessions s ON s.completed_at >= b.prev_utc AND s.completed_at < b.to_utc
          LEFT JOIN weekly_challenge_attempts t ON t.weekly_challenge_session_id = s.id
         WHERE s.status = 1 GROUP BY s.id
      ), cur AS (
        SELECT x.* FROM sess x, b WHERE x.completed_at >= b.from_utc AND x.account_id IN (SELECT id FROM eligible)
      ), prev AS (
        SELECT x.account_id, SUM(x.xp) AS xp FROM sess x, b WHERE x.completed_at < b.from_utc GROUP BY 1
      ), sh AS (
        SELECT s.account_id, COUNT(*) AS n, MAX(COALESCE(s.unlocked_at, s.created_at)) AS last_at FROM account_shadows s, b
         WHERE COALESCE(s.unlocked_at, s.created_at) >= b.from_utc AND COALESCE(s.unlocked_at, s.created_at) < b.to_utc
           AND s.account_id IN (SELECT id FROM eligible) GROUP BY 1
      ), who AS (SELECT account_id FROM cur UNION SELECT account_id FROM sh)
      SELECT w.account_id AS "accountId",
             COALESCE(SUM(c.xp), 0)::int AS xp,
             COUNT(DISTINCT ((c.completed_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz})::date)::int AS "activeDays",
             COALESCE(SUM(c.seconds), 0)::int AS seconds,
             MAX(c.completed_at) AS "lastAt",
             COALESCE(SUM(c.answers), 0)::int AS answers,
             COALESCE(SUM(c.first_try), 0)::int AS "firstTry",
             COUNT(c.kind) FILTER (WHERE c.kind = 'training')::int AS "trainingRuns",
             COALESCE(SUM(c.xp) FILTER (WHERE c.kind = 'training'), 0)::int AS "trainingXp",
             COALESCE(SUM(c.seconds) FILTER (WHERE c.kind = 'training'), 0)::int AS "trainingSeconds",
             COUNT(c.kind) FILTER (WHERE c.kind = 'weekly')::int AS "weeklyDone",
             COALESCE(SUM(c.xp) FILTER (WHERE c.kind = 'weekly'), 0)::int AS "weeklyXp",
             COALESCE(SUM(c.seconds) FILTER (WHERE c.kind = 'weekly'), 0)::int AS "weeklySeconds",
             COUNT(c.kind) FILTER (WHERE c.kind = 'puzzle_mix')::int AS "puzzleRuns",
             COALESCE(SUM(c.xp) FILTER (WHERE c.kind = 'puzzle_mix'), 0)::int AS "puzzleXp",
             COALESCE(SUM(c.seconds) FILTER (WHERE c.kind = 'puzzle_mix'), 0)::int AS "puzzleSeconds",
             COUNT(DISTINCT c.lesson_id) FILTER (WHERE c.kind = 'lesson')::int AS "lessonsDistinct",
             COALESCE(SUM(c.xp) FILTER (WHERE c.kind = 'lesson'), 0)::int AS "lessonXp",
             COALESCE(SUM(c.seconds) FILTER (WHERE c.kind = 'lesson'), 0)::int AS "lessonSeconds",
             COALESCE(SUM(c.answers) FILTER (WHERE c.kind = 'lesson'), 0)::int AS "lessonAnswers",
             COALESCE(SUM(c.first_try) FILTER (WHERE c.kind = 'lesson'), 0)::int AS "lessonFirstTry",
             COALESCE(MAX(p.xp), 0)::int AS "previousXp",
             COALESCE(MAX(h.n), 0)::int AS shadows,
             MAX(h.last_at) AS "lastShadowAt"
        FROM who w
        LEFT JOIN cur c ON c.account_id = w.account_id
        LEFT JOIN prev p ON p.account_id = w.account_id
        LEFT JOIN sh h ON h.account_id = w.account_id
       GROUP BY w.account_id
       ORDER BY w.account_id`;
    const n = (v: unknown) => Number(v ?? 0);
    const t = (v: unknown) => (v instanceof Date ? v.getTime() : v == null ? 0 : new Date(String(v)).getTime());
    return rows.map((r) => ({
      accountId: BigInt(String(r.accountId)),
      xp: n(r.xp),
      activeDays: n(r.activeDays),
      seconds: n(r.seconds),
      lastAt: t(r.lastAt),
      answers: n(r.answers),
      firstTry: n(r.firstTry),
      trainingRuns: n(r.trainingRuns),
      trainingXp: n(r.trainingXp),
      trainingSeconds: n(r.trainingSeconds),
      weeklyDone: n(r.weeklyDone),
      weeklyXp: n(r.weeklyXp),
      weeklySeconds: n(r.weeklySeconds),
      puzzleRuns: n(r.puzzleRuns),
      puzzleXp: n(r.puzzleXp),
      puzzleSeconds: n(r.puzzleSeconds),
      lessonsDistinct: n(r.lessonsDistinct),
      lessonXp: n(r.lessonXp),
      lessonSeconds: n(r.lessonSeconds),
      lessonAnswers: n(r.lessonAnswers),
      lessonFirstTry: n(r.lessonFirstTry),
      previousXp: n(r.previousXp),
      shadows: n(r.shadows),
      lastShadowAt: r.lastShadowAt == null ? null : t(r.lastShadowAt),
    }));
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
