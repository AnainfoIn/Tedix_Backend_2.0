import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { ParentConsentService } from '../parent-consent/parent-consent.service';
import { REWARD_XP_KEYS, XpService } from '../xp/xp.service';
import {
  allowedRange,
  canClaim,
  canCollect,
  isGift,
  METRIC_KEYS,
  MetricKey,
  metricKeyOf,
  monthStatus,
  MonthStatus,
  PeriodOutOfRange,
  PeriodQuery,
  resolvePeriod,
  rewardStatus,
  Ym,
  ymAt,
  ymIndex,
  ymLabel,
} from './monthly-achievements.rules';
import { claimSchema } from './monthly-achievements.schemas';

type Db = Prisma.TransactionClient | PrismaService;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const ALLOCATION_CLASS = 'BxBlockEducationalGamification::MonthlyRewardAllocation';
const GIFT_CLASS = 'BxBlockEducationalGamification::RewardGift';

interface AllocationRow {
  id: bigint;
  metricType: number;
  prizeType: number;
  xpAmount: number | null;
  rewardGiftId: bigint | null;
  rewardGiftName: string | null;
  rank: number | null;
  metricValue: Prisma.Decimal | number | null;
  status: number | null;
  month: number;
  year: number;
  trackingNumber: string | null;
  claimedAt: Date | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
  collectedAt: Date | null;
}

interface ConfigRow {
  metricType: number;
  prizeType: number;
  xpAmount: number | null;
  rewardGiftId: bigint | null;
  giftName: string | null;
  criteria: unknown;
}

/** A title's settings in one month: today's for the current month, the run's copy for a month the 2.0 job processed. */
interface Setting {
  offered: boolean;
  prize: { type: 'xp' | 'gift'; xp: number | null; gift: Gift | null } | null;
  criteria: Record<string, number> | null;
}
type MonthSettings = Map<MetricKey, Setting>;

type Gift = { id: number | null; name: string | null; imageUrl: string | null };

/** The student's reward, as the app gets it (rewardSchema). */
interface Reward {
  allocationId: number;
  metricKey: MetricKey;
  year: number;
  month: number;
  rank: number | null;
  metricValue: number | null;
  type: 'xp' | 'gift';
  xp: number | null;
  gift: Gift | null;
  status: ReturnType<typeof rewardStatus>;
  canCollect: boolean;
  canClaim: boolean;
  awardedAt: string;
  collectedAt: string | null;
  trackingNumber: string | null;
  parentConsent: string | null;
}
type Range = { from: Ym; to: Ym };

/**
 * Monthly titles of Profile › Achievements (docs/XP_AND_MONTHLY_REWARDS.md §3). Only the student's own rewards; all 9
 * titles every time; never a month before the account was created. Past months show what was really won (the copy kept
 * with each allocation), never today's settings; the current month shows today's active settings. XP prizes are
 * collected through XpService.awardReward (an XP history row, never multiplied by a Shield) — db changes 023 and 024.
 */
@Injectable()
export class MonthlyAchievementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly consent: ParentConsentService,
    private readonly xp: XpService,
  ) {}

  /** db change 024: allocations.collected_at / accounts_event_point_id (collecting XP). Reading works without it. */
  private collectable() {
    return hasDbChange(this.prisma, 'monthlyRewardCollect');
  }

  async list(accountId: bigint, query: PeriodQuery) {
    const { range, showPopup } = await this.accountRange(accountId);
    const period = this.period(query, range);
    const months = period.type === 'month' ? [{ year: period.year, month: period.month }] : period.months;
    const now = ymAt(new Date());
    const [rows, processed] = await Promise.all([this.allocations(this.prisma, accountId, months), this.processedMonths(months)]);
    const rewards = await this.rewards(accountId, rows);
    const status = (m: Ym) => monthStatus(m, now, processed.has(ymIndex(m)));

    const titles =
      period.type === 'month'
        ? await this.monthTitles(this.prisma, period, now, rewards)
        : METRIC_KEYS.map((key) => this.yearTitle(key, rewards));
    const earnedIn = (m: Ym) => rewards.filter((r) => r.year === m.year && r.month === m.month).length;
    return {
      period: {
        type: period.type,
        year: period.year,
        month: period.type === 'month' ? period.month : null,
        status: period.type === 'month' ? status(period) : null,
        months: months.map((m) => ({ ...m, status: status(m), earned: earnedIn(m) })),
      },
      availableRange: range,
      summary: { earned: titles.filter((t) => t.earned).length, rewards: rewards.length, titles: METRIC_KEYS.length },
      showPopup,
      titles,
    };
  }

  /** One title in one month: the month's prize (as won, or today's for the current month) and the student's result. */
  async title(accountId: bigint, year: number, month: number, key: MetricKey) {
    const { range } = await this.accountRange(accountId);
    const p = this.period({ year, month }, range) as { year: number; month: number };
    return this.detail(this.prisma, accountId, { year: p.year, month: p.month }, key, range);
  }

  /** Collects an XP prize: one transaction, the allocation locked; XpService writes the history row and the balance. */
  async collect(accountId: bigint, allocationId: bigint) {
    if (!(await this.collectable())) throw new AppError(503, 'NEEDS_DB_CHANGE', 'Collecting monthly XP needs database change 024.');
    const { range } = await this.accountRange(accountId);
    return this.prisma.$transaction(async (tx) => {
      const a = await this.ownAllocation(tx, accountId, allocationId);
      if (isGift(a.prizeType)) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This reward is a gift: claim it with the delivery address.');
      if (a.collectedAt) throw new AppError(409, 'ALREADY_COLLECTED');
      if (!canCollect(a)) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This XP prize was given by the previous app: there is nothing to collect.');
      const key = metricKeyOf(a.metricType);
      const award = await this.xp.awardReward(tx, accountId, REWARD_XP_KEYS.monthlyPrize, {
        source: { type: 'MonthlyRewardAllocation', id: a.id },
        amount: Number(a.xpAmount),
        metadata: { metric_type: key, year: a.year, month: a.month },
      });
      await tx.$executeRaw`
        UPDATE monthly_reward_allocations
           SET status = 2, collected_at = now(), accounts_event_point_id = ${award.accountsEventPointId}, updated_at = ${NOW}
         WHERE id = ${a.id}`;
      const [acc] = await tx.$queryRaw<{ total_xp: number | null }[]>`SELECT total_xp FROM accounts WHERE id = ${accountId}`;
      const detail = await this.detail(tx, accountId, { year: a.year, month: a.month }, key!, range);
      return { ...detail, collected: { xp: award.creditedXp, totalXp: Number(acc?.total_xp ?? 0) } };
    });
  }

  /** The delivery address of a gift (as TIP and the arenas): only a gift still waiting for it. Shipping waits for a parent's consent. */
  async claim(accountId: bigint, allocationId: bigint, body: z.output<typeof claimSchema>) {
    const { range } = await this.accountRange(accountId);
    const a = await this.prisma.$transaction(async (tx) => {
      const a = await this.ownAllocation(tx, accountId, allocationId);
      if (!isGift(a.prizeType)) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'XP prizes are collected, not claimed: POST .../collect.');
      if (!canClaim(a)) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This gift was already claimed.');
      await tx.$executeRaw`
        UPDATE monthly_reward_allocations
           SET status = 1, full_name = ${body.fullName}, email = ${body.email}, phone = ${body.phone}, address_line1 = ${body.addressLine1},
               address_line2 = ${body.addressLine2 ?? null}, city = ${body.city}, country = ${body.country}, postal_code = ${body.postalCode},
               claimed_at = ${NOW}, approved_at = ${NOW}, updated_at = ${NOW}
         WHERE id = ${a.id}`;
      return a;
    });
    return this.detail(this.prisma, accountId, { year: a.year, month: a.month }, metricKeyOf(a.metricType)!, range);
  }

  /** Hides the popup: only accounts.show_monthly_reward_popup changes (titles, highlights and rewards stay as they are). */
  async popupSeen(accountId: bigint) {
    await this.prisma.$executeRaw`UPDATE accounts SET show_monthly_reward_popup = false WHERE id = ${accountId}`;
    return { showPopup: false };
  }

  // ------------------------------------------------------------------ helpers

  private period(query: PeriodQuery, range: Range) {
    try {
      return resolvePeriod(query, range);
    } catch (e) {
      if (!(e instanceof PeriodOutOfRange)) throw e;
      throw new AppError(422, 'PERIOD_OUT_OF_RANGE', e.message, {
        [e.field]: [e.message],
        allowedFrom: [ymLabel(e.range.from)],
        allowedTo: [ymLabel(e.range.to)],
      });
    }
  }

  private async accountRange(accountId: bigint): Promise<{ range: Range; showPopup: boolean }> {
    const [a] = await this.prisma.$queryRaw<{ createdAt: Date; showPopup: boolean | null }[]>`
      SELECT created_at AS "createdAt", show_monthly_reward_popup AS "showPopup" FROM accounts WHERE id = ${accountId}`;
    if (!a) throw new AppError(404, 'NOT_FOUND', 'Account not found.');
    return { range: allowedRange(a.createdAt), showPopup: !!a.showPopup };
  }

  private async detail(db: Db, accountId: bigint, m: Ym, key: MetricKey, range: Range) {
    const now = ymAt(new Date());
    const [rows, processed] = await Promise.all([this.allocations(db, accountId, [m]), this.processedMonths([m], db)]);
    const rewards = await this.rewards(accountId, rows, db);
    const titles = await this.monthTitles(db, m, now, rewards);
    return {
      period: { ...m, status: monthStatus(m, now, processed.has(ymIndex(m))) as MonthStatus },
      availableRange: range,
      title: titles.find((t) => t.metricKey === key)!,
    };
  }

  private async monthTitles(db: Db, m: Ym, now: Ym, rewards: Reward[]) {
    const settings = ymIndex(m) === ymIndex(now) ? await this.activeConfigs(db) : await this.runSettings(db, m);
    return METRIC_KEYS.map((key) => this.monthTitle(key, m, rewards, settings));
  }

  /**
   * One title in one month. `settings`: today's (current month) or the copy the 2.0 job kept when it processed the month;
   * null for a month Rails processed (no copy of its settings): then only what was really won is shown.
   */
  private monthTitle(key: MetricKey, m: Ym, rewards: Reward[], settings: MonthSettings | null) {
    const wins = rewards.filter((r) => r.metricKey === key && r.year === m.year && r.month === m.month);
    const reward = wins[0] ?? null;
    const setting = settings?.get(key) ?? null;
    return {
      metricKey: key,
      earned: !!reward,
      highlight: !!reward,
      earnedCount: wins.length,
      offered: settings ? !!setting?.offered : null,
      prize: reward ? { type: reward.type, xp: reward.xp, gift: reward.gift } : setting?.offered ? setting.prize : null,
      criteria: setting?.offered ? setting.criteria : null,
      reward,
      wins,
    };
  }

  private yearTitle(key: MetricKey, rewards: Reward[]) {
    const wins = rewards.filter((r) => r.metricKey === key);
    return { metricKey: key, earned: wins.length > 0, highlight: wins.length > 0, earnedCount: wins.length, offered: null, prize: null, criteria: null, reward: wins[0] ?? null, wins };
  }

  /** The student's allocations in these months (newest first). */
  private async allocations(db: Db, accountId: bigint, months: Ym[]): Promise<AllocationRow[]> {
    if (!months.length) return [];
    const from = Math.min(...months.map(ymIndex));
    const to = Math.max(...months.map(ymIndex));
    const collected = (await this.collectable()) ? Prisma.sql`collected_at AS "collectedAt"` : Prisma.sql`NULL::timestamptz AS "collectedAt"`;
    return db.$queryRaw<AllocationRow[]>`
      SELECT id, metric_type AS "metricType", prize_type AS "prizeType", xp_amount AS "xpAmount", reward_gift_id AS "rewardGiftId",
             reward_gift_name AS "rewardGiftName", rank, metric_value AS "metricValue", status, month, year, tracking_number AS "trackingNumber",
             claimed_at AS "claimedAt", shipped_at AS "shippedAt", delivered_at AS "deliveredAt", created_at AS "createdAt", ${collected}
        FROM monthly_reward_allocations
       WHERE account_id = ${accountId} AND (year * 12 + month - 1) BETWEEN ${from} AND ${to}
       ORDER BY year DESC, month DESC, id DESC`;
  }

  private async ownAllocation(tx: Prisma.TransactionClient, accountId: bigint, allocationId: bigint): Promise<AllocationRow> {
    const collected = (await this.collectable()) ? Prisma.sql`collected_at AS "collectedAt"` : Prisma.sql`NULL::timestamptz AS "collectedAt"`;
    const [a] = await tx.$queryRaw<AllocationRow[]>`
      SELECT id, metric_type AS "metricType", prize_type AS "prizeType", xp_amount AS "xpAmount", reward_gift_id AS "rewardGiftId",
             reward_gift_name AS "rewardGiftName", rank, metric_value AS "metricValue", status, month, year, tracking_number AS "trackingNumber",
             claimed_at AS "claimedAt", shipped_at AS "shippedAt", delivered_at AS "deliveredAt", created_at AS "createdAt", ${collected}
        FROM monthly_reward_allocations WHERE id = ${allocationId} AND account_id = ${accountId} FOR UPDATE`;
    if (!a || !metricKeyOf(a.metricType)) throw new AppError(404, 'NOT_FOUND', 'You have no such monthly reward.');
    return a;
  }

  /** Months whose titles were given: an allocation exists (anyone's), or Rails marked the month processed on a config. */
  private async processedMonths(months: Ym[], db: Db = this.prisma): Promise<Set<number>> {
    if (!months.length) return new Set();
    const from = Math.min(...months.map(ymIndex));
    const to = Math.max(...months.map(ymIndex));
    const rows = await db.$queryRaw<{ i: number }[]>`
      SELECT DISTINCT (year * 12 + month - 1)::int AS i FROM monthly_reward_allocations WHERE (year * 12 + month - 1) BETWEEN ${from} AND ${to}
      UNION
      SELECT DISTINCT (last_processed_year * 12 + last_processed_month - 1)::int FROM monthly_reward_configs
       WHERE last_processed_year IS NOT NULL AND last_processed_month IS NOT NULL
         AND (last_processed_year * 12 + last_processed_month - 1) BETWEEN ${from} AND ${to}`;
    const out = new Set(rows.map((r) => Number(r.i)));
    if (await this.jobReady()) {
      const runs = await db.$queryRaw<{ i: number }[]>`
        SELECT (year * 12 + month - 1)::int AS i FROM monthly_reward_runs WHERE status = 'completed' AND (year * 12 + month - 1) BETWEEN ${from} AND ${to}`;
      for (const r of runs) out.add(Number(r.i));
    }
    return out;
  }

  /** db change 025: the monthly job (runs with a copy of each month's settings, thresholds). */
  private jobReady() {
    return hasDbChange(this.prisma, 'monthlyRewardJob');
  }

  /** Today's active setting per title (the current month). If two exist for one title, the newest. */
  private async activeConfigs(db: Db = this.prisma): Promise<MonthSettings> {
    const criteria = (await this.jobReady()) ? Prisma.sql`c.criteria` : Prisma.sql`NULL::jsonb`;
    const rows = await db.$queryRaw<ConfigRow[]>`
      SELECT DISTINCT ON (c.metric_type) c.metric_type AS "metricType", c.prize_type AS "prizeType", c.xp_amount AS "xpAmount",
             c.reward_gift_id AS "rewardGiftId", g.name AS "giftName", ${criteria} AS criteria
        FROM monthly_reward_configs c LEFT JOIN reward_gifts g ON g.id = c.reward_gift_id
       WHERE c.active IS TRUE
       ORDER BY c.metric_type, c.id DESC`;
    return this.settingsOf(
      rows.map((r) => ({ key: metricKeyOf(r.metricType), active: true, gift: isGift(r.prizeType), xp: r.xpAmount, giftId: r.rewardGiftId, giftName: r.giftName, criteria: r.criteria })),
    );
  }

  /** The settings the 2.0 job kept for a month it processed (monthly_reward_runs.configs); null for Rails months and without 025. */
  private async runSettings(db: Db, m: Ym): Promise<MonthSettings | null> {
    if (!(await this.jobReady())) return null;
    const [run] = await db.$queryRaw<{ configs: unknown }[]>`
      SELECT configs FROM monthly_reward_runs WHERE year = ${m.year} AND month = ${m.month} AND source = 'node' AND status = 'completed'`;
    if (!run || !Array.isArray(run.configs)) return null;
    return this.settingsOf(
      (run.configs as Array<Record<string, any>>).map((c) => ({
        key: METRIC_KEYS.includes(c.metricKey) ? (c.metricKey as MetricKey) : null,
        active: !!c.active,
        gift: c.prizeType === 'gift',
        xp: c.xpAmount ?? null,
        giftId: c.rewardGiftId == null ? null : BigInt(c.rewardGiftId),
        giftName: c.rewardGiftName ?? null,
        criteria: c.criteria,
      })),
    );
  }

  private async settingsOf(list: Array<{ key: MetricKey | null; active: boolean; gift: boolean; xp: number | null; giftId: bigint | null; giftName: string | null; criteria: unknown }>) {
    const giftIds = [...new Set(list.filter((r) => r.gift && r.giftId != null).map((r) => r.giftId as bigint))];
    const images = giftIds.length ? await this.storage.filesForMany(GIFT_CLASS, giftIds, ['image']).catch(() => new Map()) : new Map();
    const out: MonthSettings = new Map();
    for (const r of list) {
      if (!r.key) continue;
      const criteria = r.criteria && typeof r.criteria === 'object' && !Array.isArray(r.criteria) && Object.keys(r.criteria).length ? (r.criteria as Record<string, number>) : null;
      out.set(r.key, {
        offered: r.active,
        prize: r.gift
          ? { type: 'gift', xp: null, gift: { id: r.giftId == null ? null : Number(r.giftId), name: r.giftName, imageUrl: r.giftId == null ? null : (images.get(r.giftId.toString())?.image?.url ?? null) } }
          : { type: 'xp', xp: r.xp, gift: null },
        criteria,
      });
    }
    return out;
  }

  private async rewards(accountId: bigint, rows: AllocationRow[], db: Db = this.prisma): Promise<Reward[]> {
    const valid = rows.filter((r) => metricKeyOf(r.metricType));
    if (!valid.length) return [];
    const gifts = valid.filter((r) => isGift(r.prizeType));
    const [collectable, own, consent] = await Promise.all([
      this.collectable(),
      gifts.length ? this.storage.filesForMany(ALLOCATION_CLASS, gifts.map((r) => r.id), ['reward_gift_image']).catch(() => new Map()) : Promise.resolve(new Map()),
      gifts.length ? this.consent.statusOf(db, accountId) : Promise.resolve(null),
    ]);
    // Older allocations may have no copy of the gift image: the gift's own image (as Admin › claims).
    const fallbackIds = [...new Set(gifts.filter((r) => r.rewardGiftId != null && !own.get(r.id.toString())?.reward_gift_image).map((r) => r.rewardGiftId as bigint))];
    const giftImages = fallbackIds.length ? await this.storage.filesForMany(GIFT_CLASS, fallbackIds, ['image']).catch(() => new Map()) : new Map();
    return valid.map((r) => {
      const gift = isGift(r.prizeType);
      const imageUrl = gift
        ? (own.get(r.id.toString())?.reward_gift_image?.url ?? (r.rewardGiftId != null ? (giftImages.get(r.rewardGiftId.toString())?.image?.url ?? null) : null))
        : null;
      return {
        allocationId: Number(r.id),
        metricKey: metricKeyOf(r.metricType)!,
        year: Number(r.year),
        month: Number(r.month),
        rank: r.rank == null ? null : Number(r.rank),
        metricValue: r.metricValue == null ? null : Number(r.metricValue),
        type: gift ? ('gift' as const) : ('xp' as const),
        xp: gift ? null : r.xpAmount == null ? null : Number(r.xpAmount),
        gift: gift ? { id: r.rewardGiftId == null ? null : Number(r.rewardGiftId), name: r.rewardGiftName, imageUrl } : null,
        status: rewardStatus(r),
        canCollect: !gift && collectable && canCollect(r),
        canClaim: gift && canClaim(r),
        awardedAt: r.createdAt.toISOString(),
        collectedAt: r.collectedAt ? new Date(r.collectedAt).toISOString() : null,
        trackingNumber: gift ? r.trackingNumber : null,
        parentConsent: gift ? (consent ?? 'not_requested') : null,
      };
    });
  }
}
