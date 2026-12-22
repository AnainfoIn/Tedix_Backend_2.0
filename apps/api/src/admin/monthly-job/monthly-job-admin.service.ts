import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { throwIfErrors } from '../../common/validation-error';
import { PrismaService } from '../../prisma/prisma.service';
import { isGift, METRIC_KEYS, metricKeyOf, Ym, ymAt, ymIndex } from '../../app-api/achievements/monthly-achievements.rules';
import { CRITERIA, criteriaErrors, MAX_JOB_ATTEMPTS, PROPOSED_ORDER, PROPOSED_WINNERS, proposedCriteria, validCriteria } from '../../app-api/achievements/monthly-job.rules';
import { MonthlyJobService } from '../../app-api/achievements/monthly-job.service';

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * Admin › Monthly Rewards › Job & thresholds: the job's state, each title's thresholds and order, a Preview of any month
 * (nothing saved), the runs, and "Process last month now". Needs db change 025 (503 before it).
 */
@Injectable()
export class MonthlyJobAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly job: MonthlyJobService,
  ) {}

  private async ready() {
    if (!(await this.job.ready())) throw new ServiceUnavailableException('The monthly rewards job needs database change 025 (docs/DB_CHANGES.md).');
  }

  async overview() {
    const ready = await this.job.ready();
    const due = this.job.dueMonth();
    if (!ready) return { ready, dueMonth: due, dueRun: null, maxAttempts: MAX_JOB_ATTEMPTS, missingThresholds: [], titles: [], runs: [] };
    const [configs, missingThresholds, runs] = await Promise.all([
      this.job.configs(this.prisma),
      this.job.missingThresholds(),
      this.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT id, year, month, source, status, attempts, started_at AS "startedAt", finished_at AS "finishedAt", last_error AS "lastError", stats
          FROM monthly_reward_runs ORDER BY year DESC, month DESC LIMIT 36`,
    ]);
    const runList = runs.map((r) => ({ ...r, id: Number(r.id), year: Number(r.year), month: Number(r.month), attempts: Number(r.attempts) }));
    return {
      ready,
      dueMonth: due,
      dueRun: runList.find((r) => r.year === due.year && r.month === due.month) ?? null,
      maxAttempts: MAX_JOB_ATTEMPTS,
      // Active titles without thresholds: the job gives nothing until they are set.
      missingThresholds,
      titles: configs.map((c) => {
        const key = metricKeyOf(c.metricType)!;
        return {
          configId: Number(c.id),
          metricKey: key,
          metricType: Number(c.metricType),
          priority: Number(c.priority),
          active: !!c.active,
          winnerCount: Number(c.winnerCount ?? 0),
          prize: isGift(c.prizeType) ? { type: 'gift', giftName: c.rewardGiftName, xp: null } : { type: 'xp', giftName: null, xp: c.xpAmount },
          criteria: c.criteria && typeof c.criteria === 'object' && Object.keys(c.criteria).length ? c.criteria : null,
          criteriaReady: !!validCriteria(key, c.criteria),
          criteriaFields: CRITERIA[key],
          proposedWinners: PROPOSED_WINNERS[key],
        };
      }),
      runs: runList,
    };
  }

  /** Saves a title's thresholds: every threshold of the title, whole numbers within their limits. Applies to the months processed after. */
  async saveCriteria(configId: bigint, body: Record<string, unknown>) {
    await this.ready();
    const [c] = await this.prisma.$queryRaw<{ metricType: number }[]>`SELECT metric_type AS "metricType" FROM monthly_reward_configs WHERE id = ${configId}`;
    const key = c ? metricKeyOf(c.metricType) : null;
    if (!key) throw new NotFoundException('Monthly reward config not found');
    const input = body?.criteria;
    const errors = criteriaErrors(key, input);
    throwIfErrors(Object.fromEntries(Object.entries(errors).map(([k, v]) => [k === 'criteria' ? 'criteria' : `criteria.${k}`, [v]])));
    const clean = Object.fromEntries(CRITERIA[key].map((d) => [d.key, (input as Record<string, number>)[d.key]]));
    await this.prisma.$executeRaw`UPDATE monthly_reward_configs SET criteria = ${JSON.stringify(clean)}::jsonb, updated_at = ${NOW} WHERE id = ${configId}`;
    return this.overview();
  }

  /** The order titles are processed and shown in: every config once (1 = first). Each title is decided on its own. */
  async saveOrder(body: Record<string, unknown>) {
    await this.ready();
    const ids = Array.isArray(body?.configIds) ? body.configIds.map((v) => Number(v)) : null;
    const existing = (await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM monthly_reward_configs`).map((r) => Number(r.id));
    const valid = !!ids && ids.length === existing.length && new Set(ids).size === ids.length && ids.every((id) => existing.includes(id));
    if (!valid) throwIfErrors({ configIds: ['Send every monthly reward config once, in the new order'] });
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET CONSTRAINTS monthly_reward_configs_priority DEFERRED`;
      for (const [i, id] of ids!.entries()) await tx.$executeRaw`UPDATE monthly_reward_configs SET priority = ${i + 1}, updated_at = ${NOW} WHERE id = ${BigInt(id)}`;
    });
    return this.overview();
  }

  /**
   * "Apply proposed settings": the agreed thresholds, winner counts and order (monthly-job.rules.ts) on every configured
   * title. Prizes and the Active flag are not changed; titles without a config are listed (create them in Configuration).
   */
  async applyProposed() {
    await this.ready();
    const rows = await this.prisma.$queryRaw<{ id: bigint; metricType: number }[]>`SELECT id, metric_type AS "metricType" FROM monthly_reward_configs`;
    const byKey = new Map(rows.map((r) => [metricKeyOf(r.metricType), r.id]));
    const others = rows.filter((r) => !PROPOSED_ORDER.includes(metricKeyOf(r.metricType)!));
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET CONSTRAINTS monthly_reward_configs_priority DEFERRED`;
      let priority = 0;
      for (const key of PROPOSED_ORDER) {
        const id = byKey.get(key);
        if (id == null) continue;
        priority++;
        await tx.$executeRaw`
          UPDATE monthly_reward_configs SET priority = ${priority}, winner_count = ${PROPOSED_WINNERS[key]},
                 criteria = ${JSON.stringify(proposedCriteria(key))}::jsonb, updated_at = ${NOW}
           WHERE id = ${id}`;
      }
      for (const r of others) await tx.$executeRaw`UPDATE monthly_reward_configs SET priority = ${++priority}, updated_at = ${NOW} WHERE id = ${r.id}`;
    });
    return { missing: PROPOSED_ORDER.filter((k) => !byKey.has(k)), overview: await this.overview() };
  }

  /** The winners a month would get with today's settings, nothing saved. Any month from 2020 to the current one. */
  async preview(query: { year?: string; month?: string }) {
    await this.ready();
    const now = ymAt(new Date());
    const m: Ym = query.year && query.month ? { year: Number(query.year), month: Number(query.month) } : this.job.dueMonth();
    const errors: Record<string, string[]> = {};
    if (!Number.isInteger(m.year) || m.year < 2020 || m.year > 2100) errors.year = ['Year must be between 2020 and 2100'];
    if (!Number.isInteger(m.month) || m.month < 1 || m.month > 12) errors.month = ['Month must be 1 to 12'];
    if (!errors.year && !errors.month && ymIndex(m) > ymIndex(now)) errors.month = ['A future month has nothing to preview'];
    throwIfErrors(errors);
    const p = await this.job.preview(m);
    const winnerIds = p.results.flatMap((r) => r.winners.map((w) => w.accountId));
    const names = winnerIds.length
      ? await this.prisma.$queryRaw<{ id: bigint; name: string | null; email: string | null }[]>`
          SELECT a.id, p.user_name AS name, a.email FROM accounts a LEFT JOIN bx_block_profile_profiles p ON p.account_id = a.id WHERE a.id IN (${Prisma.join(winnerIds)})`
      : [];
    const nameOf = new Map(names.map((n) => [n.id.toString(), n.name || n.email || `Student #${n.id}`]));
    return {
      year: m.year,
      month: m.month,
      inProgress: ymIndex(m) === ymIndex(now),
      studentsWithActivity: p.students.length,
      alreadyRewarded: p.alreadyRewarded,
      titles: p.results.map((r) => ({
        configId: Number(r.configId),
        metricKey: r.metricKey,
        skipped: r.skipped,
        eligible: r.eligible,
        alreadyRewarded: r.alreadyRewarded,
        winners: r.winners.map((w) => ({ accountId: Number(w.accountId), student: nameOf.get(w.accountId.toString()) ?? `Student #${w.accountId}`, rank: w.rank, value: w.value })),
      })),
      metricKeys: METRIC_KEYS,
    };
  }

  /** "Process last month now": the job's run for last month (also one that gave up). Refused while an active title has no thresholds. */
  async processNow() {
    await this.ready();
    const missing = await this.job.missingThresholds();
    if (missing.length) throw new ConflictException(`Set the thresholds of every active title first (missing: ${missing.join(', ')}).`);
    const outcome = await this.job.process(this.job.dueMonth(), { manual: true }).catch((e: Error) => {
      throw new ConflictException(`Last month could not be processed: ${e.message}`);
    });
    return { outcome: { ...outcome, ...('runId' in outcome ? { runId: Number(outcome.runId) } : {}) }, overview: await this.overview() };
  }
}
