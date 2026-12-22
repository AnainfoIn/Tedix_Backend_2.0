import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { REWARD_TYPE_NAME } from '../campaign-arena/campaign-results.rules';
import { AppError } from '../common/app-error';
import { parseOrThrow } from '../common/validation';
import { ParentConsentService } from '../parent-consent/parent-consent.service';
import { PrizeClaimService } from './prize-claims.service';
import {
  CompetitionSource,
  competitionPrizeStatus,
  formatPrizeId,
  matchesFilter,
  parsePrizeId,
  PRIZE_KIND,
  PrizeStatus,
} from './prizes.rules';
import { claimSchema, competitionQuery } from './prizes.schemas';

type Db = Prisma.TransactionClient | PrismaService;

interface Row {
  source: CompetitionSource;
  id: bigint;
  competitionId: bigint;
  competitionName: string | null;
  rewardType: number | null;
  prizeType: number;
  giftId: bigint | null;
  giftName: string | null;
  xpAmount: number | null;
  rank: number | null;
  status: number | null;
  league: string | null;
  trackingNumber: string | null;
  claimedAt: Date | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
  creditedAt: Date | null;
  openedAt: Date | null;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * Competition Prizes of Profile › Achievements: the student's Periodic Arena, Special Arena and TIP prizes in one list,
 * claimed the same way (prizes.rules.ts). Arena prizes are listed once the campaign's results are built, TIP prizes once
 * the admin finalized the rewards. Campaign and TIP rows stay in their own tables with their own XP events
 * (campaign_reward_xp, tip_reward_xp); monthly prizes are a separate list (MonthlyPrizesService).
 */
@Injectable()
export class CompetitionPrizesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly claims: PrizeClaimService,
    private readonly consent: ParentConsentService,
  ) {}

  async list(accountId: bigint, query: z.output<typeof competitionQuery>) {
    const [rows, ready] = await Promise.all([this.rows(this.prisma, accountId), this.claims.competitionClaimReady()]);
    const all = rows.map((r) => ({ r, status: competitionPrizeStatus(r) }));
    const waiting = all.filter((x) => x.status === 'to_claim');
    const matching = all
      .filter((x) => (!query.source || x.r.source === query.source) && (!query.type || (query.type === 'xp') === isXp(x.r)) && matchesFilter(x.status, query.status))
      .sort(byClaimThenNewest);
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

  async get(accountId: bigint, prizeId: string) {
    const ref = parsePrizeId(prizeId);
    const row = ref ? (await this.rows(this.prisma, accountId, ref)).at(0) : undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', 'You have no such competition prize.');
    const [item] = await this.items(this.prisma, accountId, [{ r: row, status: competitionPrizeStatus(row) }], await this.claims.competitionClaimReady());
    return item;
  }

  /**
   * Claims a prize. XP: credited once (one XP history row, never multiplied; needs db change 026). A physical prize: the
   * delivery details (the claim body). In one transaction with the allocation locked, so two taps never credit twice.
   */
  async claim(accountId: bigint, prizeId: string, body: unknown) {
    const ref = parsePrizeId(prizeId);
    if (!ref) throw new AppError(404, 'NOT_FOUND', 'You have no such competition prize.');
    const ready = await this.claims.competitionClaimReady();
    const credited = await this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, accountId, ref, ready);
      const status = competitionPrizeStatus(row);
      if (!isXp(row)) {
        if (status !== 'to_claim') throw new AppError(409, 'ALREADY_CLAIMED', 'This prize was already claimed.');
        await this.claims.saveAddress(tx, kindOf(ref.source), row.id, parseOrThrow(claimSchema, body ?? {}));
        return null;
      }
      if (status === 'credited') throw new AppError(409, 'ALREADY_CLAIMED', 'This XP prize was already credited.');
      if (status !== 'to_claim') throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This XP prize has nothing to claim.');
      if (!ready) throw new AppError(503, 'NEEDS_DB_CHANGE', 'Claiming competition XP needs database change 026.');
      const c = await this.claims.creditXp(tx, kindOf(ref.source), {
        id: row.id,
        accountId,
        amount: Number(row.xpAmount),
        metadata:
          ref.source === 'tip'
            ? { tip_competition_id: Number(row.competitionId) }
            : { campaign_id: Number(row.competitionId), reward_type: Number(row.rewardType), rank: row.rank == null ? null : Number(row.rank) },
      });
      return { xp: c.xp, totalXp: c.totalXp };
    });
    return { prize: await this.get(accountId, prizeId), credited };
  }

  // ------------------------------------------------------------------ helpers

  /** The student's competition prizes (or one of them), with the competition and the claim state. */
  private async rows(db: Db, accountId: bigint, only?: { source: CompetitionSource; id: bigint }): Promise<Row[]> {
    const [ready, leagues, opened] = await Promise.all([
      this.claims.competitionClaimReady(),
      hasDbChange(this.prisma, 'arenaAttempts'),
      hasDbChange(this.prisma, 'tipVoting'),
    ]);
    const credited = ready ? Prisma.sql`a.credited_at` : Prisma.sql`NULL::timestamptz`;
    const league = leagues
      ? Prisma.sql`(SELECT l.league FROM campaign_leaderboards l WHERE l.campaign_id = a.campaign_id AND l.account_id = a.account_id ORDER BY l.id DESC LIMIT 1)`
      : Prisma.sql`NULL::varchar`;
    const campaigns =
      !only || only.source !== 'tip'
        ? Prisma.sql`
          SELECT c.arena_type::text AS source, a.id, a.campaign_id AS "competitionId",
                 c.name AS "competitionName", a.reward_type AS "rewardType", a.prize_type AS "prizeType", a.reward_gift_id AS "giftId",
                 a.reward_gift_name AS "giftName", a.xp_amount AS "xpAmount", a.rank, a.status, ${league}::varchar AS league,
                 a.tracking_number AS "trackingNumber", a.claimed_at AS "claimedAt", a.shipped_at AS "shippedAt", a.delivered_at AS "deliveredAt",
                 a.created_at AS "createdAt", ${credited} AS "creditedAt", NULL::timestamp AS "openedAt"
            FROM campaign_reward_allocations a JOIN campaigns c ON c.id = a.campaign_id
           WHERE a.account_id = ${accountId} AND c.leaderboard_finalized IS TRUE
             AND c.arena_type IN (${Prisma.join(only ? [only.source] : ['periodic', 'special'])})
             ${only ? Prisma.sql`AND a.id = ${only.id}` : Prisma.empty}`
        : null;
    const tips =
      !only || only.source === 'tip'
        ? Prisma.sql`
          SELECT 'tip'::text AS source, a.id, a.tip_competition_id AS "competitionId", c.title AS "competitionName", NULL::int AS "rewardType",
                 a.prize_type AS "prizeType", a.reward_gift_id AS "giftId", a.reward_gift_name AS "giftName", a.xp_amount AS "xpAmount", a.rank,
                 a.status, NULL::varchar AS league, a.tracking_number AS "trackingNumber", a.claimed_at AS "claimedAt", a.shipped_at AS "shippedAt",
                 a.delivered_at AS "deliveredAt", a.created_at AS "createdAt", ${credited} AS "creditedAt",
                 ${opened ? Prisma.sql`a.opened_at` : Prisma.sql`NULL::timestamp`} AS "openedAt"
            FROM tip_competition_reward_allocations a JOIN tip_competitions c ON c.id = a.tip_competition_id
           WHERE a.account_id = ${accountId} AND c.rewards_finalized IS TRUE AND c.status = 2
             ${only ? Prisma.sql`AND a.id = ${only.id}` : Prisma.empty}`
        : null;
    const parts = [campaigns, tips].filter((p): p is Prisma.Sql => p != null);
    return db.$queryRaw<Row[]>`${Prisma.join(parts, ' UNION ALL ')} ORDER BY "createdAt" DESC, id DESC`;
  }

  /** The prize locked for the claim: the student's own, of a competition whose results are out. */
  private async lock(tx: Prisma.TransactionClient, accountId: bigint, ref: { source: CompetitionSource; id: bigint }, ready: boolean): Promise<Row> {
    const credited = ready ? Prisma.sql`a.credited_at` : Prisma.sql`NULL::timestamptz`;
    const notFound = () => new AppError(404, 'NOT_FOUND', 'You have no such competition prize.');
    type Locked = Row & { final: boolean | null; arenaType: string | null };
    if (ref.source === 'tip') {
      // Only prizes of a finalized TIP competition (results out) exist for the student.
      const [r] = await tx.$queryRaw<Locked[]>`
        SELECT 'tip' AS source, a.id, a.tip_competition_id AS "competitionId", a.prize_type AS "prizeType", a.xp_amount AS "xpAmount", a.rank, a.status,
               ${credited} AS "creditedAt", c.rewards_finalized IS TRUE AND c.status = 2 AS "final", NULL::text AS "arenaType"
          FROM tip_competition_reward_allocations a JOIN tip_competitions c ON c.id = a.tip_competition_id
         WHERE a.id = ${ref.id} AND a.account_id = ${accountId} FOR UPDATE OF a`;
      if (!r?.final) throw notFound();
      return r;
    }
    const [r] = await tx.$queryRaw<Locked[]>`
      SELECT a.id, a.campaign_id AS "competitionId", a.reward_type AS "rewardType", a.prize_type AS "prizeType", a.xp_amount AS "xpAmount", a.rank, a.status,
             ${credited} AS "creditedAt", c.leaderboard_finalized IS TRUE AS "final", c.arena_type AS "arenaType"
        FROM campaign_reward_allocations a JOIN campaigns c ON c.id = a.campaign_id
       WHERE a.id = ${ref.id} AND a.account_id = ${accountId} FOR UPDATE OF a`;
    if (!r?.final || r.arenaType !== ref.source) throw notFound();
    return r;
  }

  private async items(db: Db, accountId: bigint, list: Array<{ r: Row; status: PrizeStatus }>, ready: boolean) {
    const gifts = list.filter((x) => !isXp(x.r));
    const [campaignImages, tipImages, consent] = await Promise.all([
      this.claims.giftImages('campaign', gifts.filter((x) => x.r.source !== 'tip').map((x) => ({ id: x.r.id, giftId: x.r.giftId }))),
      this.claims.giftImages('tip', gifts.filter((x) => x.r.source === 'tip').map((x) => ({ id: x.r.id, giftId: x.r.giftId }))),
      gifts.length ? this.consent.statusOf(db, accountId) : Promise.resolve(null),
    ]);
    return list.map(({ r, status }) => {
      const xp = isXp(r);
      const images = r.source === 'tip' ? tipImages : campaignImages;
      return {
        prizeId: formatPrizeId(r.source, r.id),
        source: r.source,
        competition: { id: Number(r.competitionId), name: r.competitionName },
        rank: r.rank == null ? null : Number(r.rank),
        rewardType: r.source === 'tip' || r.rewardType == null ? null : (REWARD_TYPE_NAME[Number(r.rewardType)] ?? null),
        league: r.league ?? null,
        opened: r.source === 'tip' ? !!r.openedAt : null,
        type: xp ? ('xp' as const) : ('gift' as const),
        xp: xp ? (r.xpAmount == null ? null : Number(r.xpAmount)) : null,
        gift: xp ? null : { id: r.giftId == null ? null : Number(r.giftId), name: r.giftName, imageUrl: images.get(r.id.toString()) ?? null },
        status,
        canClaim: status === 'to_claim' && (!xp || ready),
        awardedAt: iso(r.createdAt)!,
        creditedAt: xp ? iso(r.creditedAt) : null,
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
const kindOf = (source: CompetitionSource) => (source === 'tip' ? 'tip' : 'campaign');

/** Prizes waiting to be claimed first, then the newest. */
function byClaimThenNewest(a: { r: Row; status: PrizeStatus }, b: { r: Row; status: PrizeStatus }) {
  const wait = Number(b.status === 'to_claim') - Number(a.status === 'to_claim');
  if (wait) return wait;
  const t = new Date(b.r.createdAt).getTime() - new Date(a.r.createdAt).getTime();
  return t || (a.r.id < b.r.id ? 1 : a.r.id > b.r.id ? -1 : 0);
}
