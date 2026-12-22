import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { claimSchema } from '../tip-competitions/tip-competitions.schemas';
import { REWARD_XP_KEYS, XpService } from '../xp/xp.service';
import { competitionXpClaimEnabled } from './prizes.rules';

type Tx = Prisma.TransactionClient;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
export const GIFT_CLASS = 'BxBlockEducationalGamification::RewardGift';

/**
 * The three prize tables. Each keeps its own rows: the claim columns (credited_at: db change 026; collected_at: 024),
 * the status written when the XP is credited, the Rails class of its gift picture and its XP event.
 */
export const PRIZE_TABLES = {
  campaign: {
    table: 'campaign_reward_allocations',
    creditedColumn: 'credited_at',
    creditedStatus: 4,
    sourceType: 'CampaignRewardAllocation',
    railsClass: 'BxBlockEducationalGamification::CampaignRewardAllocation',
    xpKey: REWARD_XP_KEYS.campaignPrize,
  },
  tip: {
    table: 'tip_competition_reward_allocations',
    creditedColumn: 'credited_at',
    creditedStatus: 4,
    sourceType: 'TipCompetitionRewardAllocation',
    railsClass: 'BxBlockEducationalGamification::TipCompetitionRewardAllocation',
    xpKey: REWARD_XP_KEYS.tipPrize,
  },
  monthly: {
    table: 'monthly_reward_allocations',
    creditedColumn: 'collected_at',
    creditedStatus: 2,
    sourceType: 'MonthlyRewardAllocation',
    railsClass: 'BxBlockEducationalGamification::MonthlyRewardAllocation',
    xpKey: REWARD_XP_KEYS.monthlyPrize,
  },
} as const;
export type PrizeTable = keyof typeof PRIZE_TABLES;

/**
 * db change 026 is applied and COMPETITION_XP_CLAIM=true: a new Periodic / Special Arena or TIP XP prize is allocated
 * pending (no XP, no history row) and credited when the student claims it. Otherwise it is credited at once, as before.
 */
export async function competitionXpPending(prisma: Pick<PrismaService, '$queryRawUnsafe'>) {
  return competitionXpClaimEnabled() && (await hasDbChange(prisma, 'competitionPrizeClaim'));
}

/**
 * The claim steps shared by Competition Prizes, Monthly Prizes and the older claim endpoints (arena prize/claim, TIP
 * reward/claim, monthly collect/claim), so every prize follows the same rules. The caller locks the allocation row
 * (SELECT ... FOR UPDATE) in its transaction and checks that the prize can be claimed.
 */
@Injectable()
export class PrizeClaimService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly xp: XpService,
  ) {}

  /** db change 026 (competition claim columns). */
  competitionClaimReady() {
    return hasDbChange(this.prisma, 'competitionPrizeClaim');
  }

  /** db change 024 (monthly claim columns). */
  monthlyClaimReady() {
    return hasDbChange(this.prisma, 'monthlyRewardCollect');
  }

  /**
   * Credits a pending XP prize once: the account's XP and one XP history row (XpService.awardReward, never multiplied),
   * then the allocation is marked credited with the time and the history row. If a history row of this allocation
   * already exists (it was credited before), nothing is credited: ALREADY_CLAIMED.
   */
  async creditXp(
    tx: Tx,
    kind: PrizeTable,
    p: { id: bigint; accountId: bigint; amount: number; metadata: Record<string, unknown> },
  ): Promise<{ xp: number; totalXp: number; accountsEventPointId: bigint | null }> {
    const t = PRIZE_TABLES[kind];
    if (await this.xp.hasAward(tx, p.accountId, t.xpKey, { source_type: t.sourceType, source_id: Number(p.id) })) {
      throw new AppError(409, 'ALREADY_CLAIMED', 'This XP prize was already credited.');
    }
    const award = await this.xp.awardReward(tx, p.accountId, t.xpKey, { source: { type: t.sourceType, id: p.id }, amount: p.amount, metadata: p.metadata });
    await tx.$executeRawUnsafe(
      `UPDATE ${t.table} SET status = ${t.creditedStatus}, ${t.creditedColumn} = now(), accounts_event_point_id = $1, updated_at = (now() AT TIME ZONE 'UTC') WHERE id = $2`,
      award.accountsEventPointId,
      p.id,
    );
    const [acc] = await tx.$queryRaw<{ total_xp: number | null }[]>`SELECT total_xp FROM accounts WHERE id = ${p.accountId}`;
    return { xp: award.creditedXp, totalXp: Number(acc?.total_xp ?? 0), accountsEventPointId: award.accountsEventPointId };
  }

  /** The delivery details of a physical prize: it becomes claimed (Rails claim! also sets it approved). */
  async saveAddress(tx: Tx, kind: PrizeTable, id: bigint, body: z.output<typeof claimSchema>) {
    const t = PRIZE_TABLES[kind].table;
    await tx.$executeRaw`
      UPDATE ${Prisma.raw(t)}
         SET status = 1, full_name = ${body.fullName}, email = ${body.email}, phone = ${body.phone}, address_line1 = ${body.addressLine1},
             address_line2 = ${body.addressLine2 ?? null}, city = ${body.city}, country = ${body.country}, postal_code = ${body.postalCode},
             claimed_at = ${NOW}, approved_at = ${NOW}, updated_at = ${NOW}
       WHERE id = ${id}`;
  }

  /** Gift pictures: the copy kept with each prize, else the gift's own picture. By allocation id. */
  async giftImages(kind: PrizeTable, rows: Array<{ id: bigint; giftId: bigint | null }>): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (!rows.length) return out;
    const own = await this.storage.filesForMany(PRIZE_TABLES[kind].railsClass, rows.map((r) => r.id), ['reward_gift_image']).catch(() => new Map());
    const missing = [...new Set(rows.filter((r) => r.giftId != null && !own.get(r.id.toString())?.reward_gift_image).map((r) => r.giftId as bigint))];
    const gifts = missing.length ? await this.storage.filesForMany(GIFT_CLASS, missing, ['image']).catch(() => new Map()) : new Map();
    for (const r of rows) {
      out.set(r.id.toString(), own.get(r.id.toString())?.reward_gift_image?.url ?? (r.giftId != null ? (gifts.get(r.giftId.toString())?.image?.url ?? null) : null));
    }
    return out;
  }
}
