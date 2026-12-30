import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConsentStatus, shipBlockedByConsent } from '../../app-api/parent-consent/parent-consent.rules';
import { ParentConsentService } from '../../app-api/parent-consent/parent-consent.service';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { NotificationsService } from '../../notifications/notifications.service';
import { deliveredMessage, shippedMessage } from '../../notifications/prize-messages';
import { baseError, throwIfErrors } from '../../common/validation-error';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import {
  CAMPAIGN_STATUS, ClaimRow, ClaimState, ClaimStep, MONTHLY_STATUS, PRIZE, campaignClaimState, claimStepBlockedReason, monthlyClaimState,
  parsePeriod, parseTracking,
} from './reward-claims.rules';

const CAMPAIGN_CLASS = 'BxBlockEducationalGamification::CampaignRewardAllocation';
const MONTHLY_CLASS = 'BxBlockEducationalGamification::MonthlyRewardAllocation';
const GIFT_CLASS = 'BxBlockEducationalGamification::RewardGift';

interface AllocationRow extends ClaimRow {
  id: bigint;
  accountId: bigint;
  email: string | null;
  userName: string | null;
  group: number;
  rank: number | null;
  metricValue: string | null;
  rewardGiftId: bigint | null;
  rewardGiftName: string | null;
  xpAmount: number | null;
  createdAt: Date;
  fullName: string | null;
  claimEmail: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  country: string | null;
  postalCode: string | null;
  trackingNumber: string | null;
}

/** Columns shared by both allocation tables; `group` is the reward type (campaign) or metric (monthly). */
const ALLOCATION_COLUMNS = (group: string) => `t.id, t.account_id AS "accountId", acc.email, p.user_name AS "userName", t.${group} AS "group",
  t.rank, t.metric_value::text AS "metricValue", t.prize_type AS "prizeType", t.reward_gift_id AS "rewardGiftId",
  t.reward_gift_name AS "rewardGiftName", t.xp_amount AS "xpAmount", t.status, t.created_at AS "createdAt",
  t.full_name AS "fullName", t.email AS "claimEmail", t.phone, t.address_line1 AS "addressLine1", t.address_line2 AS "addressLine2",
  t.city, t.country, t.postal_code AS "postalCode", t.tracking_number AS "trackingNumber",
  t.claimed_at AS "claimedAt", t.shipped_at AS "shippedAt", t.delivered_at AS "deliveredAt"`;
const ACCOUNT_JOINS = `LEFT JOIN accounts acc ON acc.id = t.account_id
  LEFT JOIN bx_block_profile_profiles p ON p.account_id = t.account_id`;

type Kind = 'campaign' | 'monthly';
const KIND = {
  campaign: { table: 'campaign_reward_allocations', railsClass: CAMPAIGN_CLASS, state: campaignClaimState },
  monthly: { table: 'monthly_reward_allocations', railsClass: MONTHLY_CLASS, state: monthlyClaimState },
} as const;

/**
 * Winners and gift claims of campaigns and monthly rewards, shown inside the Campaign and the
 * Monthly Reward Config pages. Winners are chosen and XP credited by Rails; here the admin reviews
 * them and moves claimed gifts to Shipped, then Delivered.
 */
@Injectable()
export class RewardClaimsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly consent: ParentConsentService,
    private readonly notifications: NotificationsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ------------------------------------------------------------------ campaigns

  async campaign(campaignId: bigint) {
    const [campaign] = await this.prisma.$queryRawUnsafe<Array<{ id: bigint; name: string; status: number; fromDate: Date | null; toDate: Date | null }>>(
      'SELECT id, name, status, from_date AS "fromDate", to_date AS "toDate" FROM campaigns WHERE id = $1',
      campaignId,
    );
    if (!campaign) throw new NotFoundException('Campaign not found');
    const slots = await this.prisma.$queryRawUnsafe<Array<{ id: bigint; rewardType: number; prizeType: number; rewardGiftId: bigint | null; rewardGiftName: string | null; xpAmount: number | null; winnerCount: number }>>(
      `SELECT r.id, r.reward_type AS "rewardType", r.prize_type AS "prizeType", r.reward_gift_id AS "rewardGiftId", g.name AS "rewardGiftName",
              r.xp_amount AS "xpAmount", r.winner_count AS "winnerCount"
         FROM campaign_rewards r LEFT JOIN reward_gifts g ON g.id = r.reward_gift_id
        WHERE r.campaign_id = $1 ORDER BY r.reward_type, r.id`,
      campaignId,
    );
    const rows = await this.prisma.$queryRawUnsafe<AllocationRow[]>(
      `SELECT ${ALLOCATION_COLUMNS('reward_type')} FROM campaign_reward_allocations t ${ACCOUNT_JOINS}
        WHERE t.campaign_id = $1 ORDER BY t.reward_type, t.rank ASC NULLS LAST, t.id`,
      campaignId,
    );
    const now = new Date();
    const status = Number(campaign.status);
    const stage = status === 2 ? 'closed' : status === 1 ? (campaign.toDate && campaign.toDate <= now ? 'ended' : 'open') : 'draft';
    return {
      data: {
        campaign: { id: Number(campaign.id), name: campaign.name, status, stage, fromDate: campaign.fromDate, toDate: campaign.toDate },
        slots: slots.map((s) => ({
          id: Number(s.id), group: s.rewardType, prizeType: s.prizeType === PRIZE.gift ? 'gift' : 'xp',
          rewardGiftId: s.rewardGiftId == null ? null : Number(s.rewardGiftId), rewardGiftName: s.rewardGiftName, xpAmount: s.xpAmount, winnerCount: s.winnerCount,
        })),
        ...(await this.winners('campaign', rows, () => status === 2)),
      },
    };
  }

  // ------------------------------------------------------------------ monthly rewards

  /** Months that have winners, newest first, with what is left to do in each. */
  async monthlyPeriods(configId?: bigint) {
    const where = configId ? 'WHERE monthly_reward_config_id = $1' : '';
    const rows = await this.prisma.$queryRawUnsafe<Array<{ month: number; year: number; winners: number; gifts: number; toShip: number; onTheWay: number; notClaimed: number }>>(
      `SELECT month, year, COUNT(*)::int AS winners,
              COUNT(*) FILTER (WHERE prize_type = ${PRIZE.gift})::int AS gifts,
              COUNT(*) FILTER (WHERE prize_type = ${PRIZE.gift} AND shipped_at IS NULL AND delivered_at IS NULL
                                 AND (status = ${MONTHLY_STATUS.claimed} OR claimed_at IS NOT NULL))::int AS "toShip",
              COUNT(*) FILTER (WHERE prize_type = ${PRIZE.gift} AND shipped_at IS NOT NULL AND delivered_at IS NULL)::int AS "onTheWay",
              COUNT(*) FILTER (WHERE prize_type = ${PRIZE.gift} AND status = ${MONTHLY_STATUS.pending} AND claimed_at IS NULL)::int AS "notClaimed"
         FROM monthly_reward_allocations ${where}
        GROUP BY year, month ORDER BY year DESC, month DESC`,
      ...(configId ? [configId] : []),
    );
    return { data: rows };
  }

  /** Winners of one month (the newest month with winners when none is asked), optionally for one config. */
  async monthly(query: { month?: unknown; year?: unknown; configId?: unknown }) {
    const { period, error } = parsePeriod(query.month, query.year);
    if (error) throwIfErrors({ month: [error] });
    const configId = query.configId !== undefined && query.configId !== '' ? BigInt(String(query.configId)) : undefined;
    const periods = (await this.monthlyPeriods(configId)).data;
    const last = new Date();
    last.setDate(1);
    last.setMonth(last.getMonth() - 1);
    const chosen = period ?? (periods[0] ? { month: periods[0].month, year: periods[0].year } : { month: last.getMonth() + 1, year: last.getFullYear() });

    const configs = await this.prisma.$queryRawUnsafe<Array<{ id: bigint; metricType: number; prizeType: number; rewardGiftName: string | null; xpAmount: number | null; winnerCount: number; active: boolean; lastProcessedMonth: number | null; lastProcessedYear: number | null }>>(
      `SELECT c.id, c.metric_type AS "metricType", c.prize_type AS "prizeType", g.name AS "rewardGiftName", c.xp_amount AS "xpAmount",
              c.winner_count AS "winnerCount", c.active, c.last_processed_month AS "lastProcessedMonth", c.last_processed_year AS "lastProcessedYear"
         FROM monthly_reward_configs c LEFT JOIN reward_gifts g ON g.id = c.reward_gift_id
        ${configId ? 'WHERE c.id = $1' : ''} ORDER BY c.metric_type`,
      ...(configId ? [configId] : []),
    );
    if (configId && !configs.length) throw new NotFoundException('Monthly reward config not found');
    const args: unknown[] = [chosen.month, chosen.year];
    if (configId) args.push(configId);
    const rows = await this.prisma.$queryRawUnsafe<AllocationRow[]>(
      `SELECT ${ALLOCATION_COLUMNS('metric_type')} FROM monthly_reward_allocations t ${ACCOUNT_JOINS}
        WHERE t.month = $1 AND t.year = $2 ${configId ? 'AND t.monthly_reward_config_id = $3' : ''}
        ORDER BY t.metric_type, t.rank ASC NULLS LAST, t.id`,
      ...args,
    );
    return {
      data: {
        period: chosen,
        periods,
        configs: configs.map((c) => ({
          id: Number(c.id), group: c.metricType, prizeType: c.prizeType === PRIZE.gift ? 'gift' : 'xp', rewardGiftName: c.rewardGiftName,
          xpAmount: c.xpAmount, winnerCount: c.winnerCount, active: c.active,
          processedThisMonth: c.lastProcessedMonth === chosen.month && c.lastProcessedYear === chosen.year,
        })),
        ...(await this.winners('monthly', rows, () => true)),
      },
    };
  }

  // ------------------------------------------------------------------ claim steps

  /** Claimed gift → Shipped (optional tracking number), or Shipped → Delivered. */
  async claimStep(kind: Kind, allocationId: bigint, step: ClaimStep, body: Record<string, unknown>, scope: { campaignId?: bigint } = {}) {
    const { tracking, error } = parseTracking(body);
    if (error) throwIfErrors({ trackingNumber: [error] });
    const { table, state } = KIND[kind];
    await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRawUnsafe<Array<ClaimRow & { campaignId?: bigint; trackingNumber: string | null; campaignStatus?: number; accountId: bigint; gift: string | null; email: string | null; arenaType?: string }>>(
        kind === 'campaign'
          ? `SELECT t.prize_type AS "prizeType", t.status, t.claimed_at AS "claimedAt", t.shipped_at AS "shippedAt", t.delivered_at AS "deliveredAt",
                    t.tracking_number AS "trackingNumber", t.campaign_id AS "campaignId", c.status AS "campaignStatus",
                    t.account_id AS "accountId", t.reward_gift_name AS gift, t.email, c.arena_type AS "arenaType"
               FROM campaign_reward_allocations t JOIN campaigns c ON c.id = t.campaign_id WHERE t.id = $1 FOR UPDATE OF t`
          : `SELECT prize_type AS "prizeType", status, claimed_at AS "claimedAt", shipped_at AS "shippedAt", delivered_at AS "deliveredAt",
                    tracking_number AS "trackingNumber", account_id AS "accountId", reward_gift_name AS gift, email
               FROM monthly_reward_allocations WHERE id = $1 FOR UPDATE`,
        allocationId,
      );
      if (!row || (scope.campaignId !== undefined && row.campaignId !== scope.campaignId)) throw new NotFoundException('Reward not found');
      if (kind === 'campaign' && Number(row.campaignStatus) !== 2) baseError('Rewards can only be handled once the campaign is closed.');
      const reason = claimStepBlockedReason(step, row.prizeType, state(row));
      if (reason) baseError(reason);
      const key = kind === 'monthly' ? (`monthly-${Number(allocationId)}` as const) : (`${row.arenaType === 'special' ? 'special' : 'periodic'}-${Number(allocationId)}` as const);

      if (step === 'ship') {
        // A physical prize is sent only after a parent agreed (since db change 022: before it, no parent can be asked).
        const consent = (await hasDbChange(this.prisma, 'tipVoting')) ? shipBlockedByConsent(await this.consent.statusOf(tx, row.accountId)) : null;
        if (consent) baseError(consent);
        const status = kind === 'campaign' ? String(CAMPAIGN_STATUS.shipped) : `COALESCE(status, ${MONTHLY_STATUS.claimed})`;
        await tx.$executeRawUnsafe(
          `UPDATE ${table} SET status = ${status}, tracking_number = $1, shipped_at = now(), updated_at = now() WHERE id = $2`,
          tracking || row.trackingNumber || null,
          allocationId,
        );
        await this.notifications.add(tx, [shippedMessage({ key, accountId: row.accountId, gift: row.gift, tracking: tracking || row.trackingNumber || null, email: row.email }, this.env.app.webUrl)]);
      } else {
        const status = kind === 'campaign' ? String(CAMPAIGN_STATUS.delivered) : `COALESCE(status, ${MONTHLY_STATUS.claimed})`;
        await tx.$executeRawUnsafe(`UPDATE ${table} SET status = ${status}, delivered_at = now(), updated_at = now() WHERE id = $1`, allocationId);
        await this.notifications.add(tx, [deliveredMessage({ key, accountId: row.accountId, gift: row.gift })]);
      }
    });
  }

  /** Which month a monthly allocation belongs to, so the page can be reloaded on it. */
  async monthlyPeriodOf(allocationId: bigint) {
    const [row] = await this.prisma.$queryRawUnsafe<Array<{ month: number; year: number }>>('SELECT month, year FROM monthly_reward_allocations WHERE id = $1', allocationId);
    if (!row) throw new NotFoundException('Reward not found');
    return row;
  }

  // ------------------------------------------------------------------ helpers

  private async winners(kind: Kind, rows: AllocationRow[], handled: () => boolean) {
    const { railsClass, state } = KIND[kind];
    const images = await this.storage.filesForMany(railsClass, rows.map((r) => r.id), ['reward_gift_image']).catch(() => new Map<string, Record<string, unknown>>());
    // Older allocations may not have their own copy of the gift image: fall back to the gift's.
    const giftIds = [...new Set(rows.filter((r) => r.rewardGiftId != null && !images.get(r.id.toString())?.reward_gift_image).map((r) => r.rewardGiftId as bigint))];
    const giftImages = giftIds.length ? await this.storage.filesForMany(GIFT_CLASS, giftIds, ['image']).catch(() => new Map<string, Record<string, unknown>>()) : new Map();
    const open = handled();
    const consents = (await hasDbChange(this.prisma, 'tipVoting')) ? await this.consent.statusesOf(this.prisma, rows.filter((r) => r.prizeType === PRIZE.gift).map((r) => r.accountId)) : null;
    const consentOf = (r: AllocationRow): ConsentStatus | null => consents && (consents.get(r.accountId.toString()) ?? 'not_requested');
    const winners = rows.map((r) => {
      const s: ClaimState = state(r);
      const gift = r.prizeType === PRIZE.gift;
      return {
        id: Number(r.id),
        accountId: Number(r.accountId),
        student: r.userName || r.email || `Student #${r.accountId}`,
        studentEmail: r.email,
        group: r.group,
        rank: r.rank,
        metricValue: r.metricValue == null ? null : Number(r.metricValue),
        prizeType: gift ? 'gift' : 'xp',
        rewardGiftName: r.rewardGiftName,
        rewardGiftImage: images.get(r.id.toString())?.reward_gift_image ?? (r.rewardGiftId != null ? giftImages.get(r.rewardGiftId.toString())?.image ?? null : null),
        xpAmount: r.xpAmount,
        status: s,
        awardedAt: r.createdAt,
        claim: gift
          ? {
            fullName: r.fullName, email: r.claimEmail, phone: r.phone, addressLine1: r.addressLine1, addressLine2: r.addressLine2,
            city: r.city, country: r.country, postalCode: r.postalCode, trackingNumber: r.trackingNumber,
            claimedAt: r.claimedAt ?? null, shippedAt: r.shippedAt ?? null, deliveredAt: r.deliveredAt ?? null,
            parentConsent: consentOf(r),
            shipBlockedReason: open ? (claimStepBlockedReason('ship', r.prizeType, s) ?? (consents ? shipBlockedByConsent(consentOf(r)!) : null)) : 'Rewards can only be handled once the campaign is closed.',
            deliverBlockedReason: open ? claimStepBlockedReason('deliver', r.prizeType, s) : 'Rewards can only be handled once the campaign is closed.',
          }
          : null,
      };
    });
    const gifts = winners.filter((w) => w.prizeType === 'gift');
    return {
      winners,
      summary: {
        winners: winners.length,
        gifts: gifts.length,
        notClaimed: gifts.filter((g) => g.status === 'pending').length,
        toShip: gifts.filter((g) => g.status === 'claimed').length,
        onTheWay: gifts.filter((g) => g.status === 'shipped').length,
        delivered: gifts.filter((g) => g.status === 'delivered').length,
        xpRewards: winners.length - gifts.length,
        xpCredited: winners.filter((w) => w.prizeType === 'xp' && w.status === 'credited').reduce((sum, w) => sum + (w.xpAmount ?? 0), 0),
      },
    };
  }
}
