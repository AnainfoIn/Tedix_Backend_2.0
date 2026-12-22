import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { metricKeyOf } from '../achievements/monthly-achievements.rules';
import { AppError } from '../common/app-error';
import { parseOrThrow } from '../common/validation';
import { ParentConsentService } from '../parent-consent/parent-consent.service';
import { PrizeClaimService } from './prize-claims.service';
import { matchesFilter, monthlyPrizeStatus, PRIZE_KIND, PrizeStatus } from './prizes.rules';
import { claimSchema, monthlyQuery } from './prizes.schemas';

type Db = Prisma.TransactionClient | PrismaService;

interface Row {
  id: bigint;
  metricType: number;
  prizeType: number;
  xpAmount: number | null;
  rewardGiftId: bigint | null;
  rewardGiftName: string | null;
  rank: number | null;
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

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * Monthly Prizes of Profile › Achievements: the prizes of the student's monthly titles (monthly_reward_allocations),
 * a list separate from Competition Prizes, with the same claim rules (prizes.rules.ts). XP is credited only when the
 * student claims it (event monthly_reward_xp, one history row, never multiplied). The Monthly Titles list
 * (GET /me/achievements/monthly) is not affected: a title stays earned whether its prize is claimed or not.
 */
@Injectable()
export class MonthlyPrizesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly claims: PrizeClaimService,
    private readonly consent: ParentConsentService,
  ) {}

  async list(accountId: bigint, query: z.output<typeof monthlyQuery>) {
    const [rows, ready] = await Promise.all([this.rows(this.prisma, accountId), this.claims.monthlyClaimReady()]);
    const all = rows.map((r) => ({ r, status: monthlyPrizeStatus(r) }));
    const waiting = all.filter((x) => x.status === 'to_claim');
    const matching = all
      .filter((x) => (!query.type || (query.type === 'xp') === isXp(x.r)) && matchesFilter(x.status, query.status))
      .sort((a, b) => Number(b.status === 'to_claim') - Number(a.status === 'to_claim'));
    const start = (query.page - 1) * query.perPage;
    const page = matching.slice(start, start + query.perPage);
    return {
      summary: {
        toClaim: waiting.length,
        xpToClaim: waiting.filter((x) => isXp(x.r)).reduce((s, x) => s + Number(x.r.xpAmount ?? 0), 0),
        giftsToClaim: waiting.filter((x) => !isXp(x.r)).length,
      },
      prizes: await this.items(this.prisma, accountId, page, ready),
      page: query.page,
      perPage: query.perPage,
      total: matching.length,
      hasMore: start + page.length < matching.length,
    };
  }

  async get(accountId: bigint, prizeId: number) {
    const [row] = await this.rows(this.prisma, accountId, BigInt(prizeId));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'You have no such monthly prize.');
    const [item] = await this.items(this.prisma, accountId, [{ r: row, status: monthlyPrizeStatus(row) }], await this.claims.monthlyClaimReady());
    return item;
  }

  /** Claims a prize: XP credited once (needs db change 024), a physical prize with the delivery details. Allocation locked. */
  async claim(accountId: bigint, prizeId: number, body: unknown) {
    const ready = await this.claims.monthlyClaimReady();
    const credited = await this.prisma.$transaction(async (tx) => {
      const [row] = await this.rows(tx, accountId, BigInt(prizeId), true);
      if (!row) throw new AppError(404, 'NOT_FOUND', 'You have no such monthly prize.');
      const status = monthlyPrizeStatus(row);
      if (!isXp(row)) {
        if (status !== 'to_claim') throw new AppError(409, 'ALREADY_CLAIMED', 'This prize was already claimed.');
        await this.claims.saveAddress(tx, 'monthly', row.id, parseOrThrow(claimSchema, body ?? {}));
        return null;
      }
      if (status === 'credited') throw new AppError(409, 'ALREADY_CLAIMED', 'This XP prize was already credited.');
      if (status !== 'to_claim') throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This XP prize was given by the previous app: there is nothing to claim.');
      if (!ready) throw new AppError(503, 'NEEDS_DB_CHANGE', 'Claiming monthly XP needs database change 024.');
      const c = await this.claims.creditXp(tx, 'monthly', {
        id: row.id,
        accountId,
        amount: Number(row.xpAmount),
        metadata: { metric_type: metricKeyOf(row.metricType), year: Number(row.year), month: Number(row.month) },
      });
      return { xp: c.xp, totalXp: c.totalXp };
    });
    return { prize: await this.get(accountId, prizeId), credited };
  }

  // ------------------------------------------------------------------ helpers

  /** The student's monthly prizes (or one, locked for a claim), newest month first. Unknown titles are left out. */
  private async rows(db: Db, accountId: bigint, id?: bigint, lock = false): Promise<Row[]> {
    const collected = (await this.claims.monthlyClaimReady()) ? Prisma.sql`collected_at` : Prisma.sql`NULL::timestamptz`;
    const rows = await db.$queryRaw<Row[]>`
      SELECT id, metric_type AS "metricType", prize_type AS "prizeType", xp_amount AS "xpAmount", reward_gift_id AS "rewardGiftId",
             reward_gift_name AS "rewardGiftName", rank, status, month, year, tracking_number AS "trackingNumber", claimed_at AS "claimedAt",
             shipped_at AS "shippedAt", delivered_at AS "deliveredAt", created_at AS "createdAt", ${collected} AS "collectedAt"
        FROM monthly_reward_allocations
       WHERE account_id = ${accountId} ${id != null ? Prisma.sql`AND id = ${id}` : Prisma.empty}
       ORDER BY year DESC, month DESC, id DESC
       ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
    return rows.filter((r) => metricKeyOf(r.metricType));
  }

  private async items(db: Db, accountId: bigint, list: Array<{ r: Row; status: PrizeStatus }>, ready: boolean) {
    const gifts = list.filter((x) => !isXp(x.r));
    const [images, consent] = await Promise.all([
      this.claims.giftImages('monthly', gifts.map((x) => ({ id: x.r.id, giftId: x.r.rewardGiftId }))),
      gifts.length ? this.consent.statusOf(db, accountId) : Promise.resolve(null),
    ]);
    return list.map(({ r, status }) => {
      const xp = isXp(r);
      return {
        prizeId: Number(r.id),
        metricKey: metricKeyOf(r.metricType)!,
        year: Number(r.year),
        month: Number(r.month),
        rank: r.rank == null ? null : Number(r.rank),
        type: xp ? ('xp' as const) : ('gift' as const),
        xp: xp ? (r.xpAmount == null ? null : Number(r.xpAmount)) : null,
        gift: xp ? null : { id: r.rewardGiftId == null ? null : Number(r.rewardGiftId), name: r.rewardGiftName, imageUrl: images.get(r.id.toString()) ?? null },
        status,
        canClaim: status === 'to_claim' && (!xp || ready),
        awardedAt: iso(r.createdAt)!,
        creditedAt: xp ? iso(r.collectedAt) : null,
        claimedAt: xp ? null : iso(r.claimedAt),
        shippedAt: xp ? null : iso(r.shippedAt),
        deliveredAt: xp ? null : iso(r.deliveredAt),
        trackingNumber: xp ? null : r.trackingNumber,
        parentConsent: xp ? null : (consent ?? 'not_requested'),
      };
    });
  }
}

const isXp = (r: { prizeType: number }) => Number(r.prizeType) === PRIZE_KIND.xp;
