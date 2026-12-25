import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { Entitlement, entitlementOf, GrantSource } from './entitlements.rules';

type Db = Prisma.TransactionClient | PrismaService;

/** A grant `g` that counts now. */
export const GRANT_COUNTS = Prisma.sql`(g.ended_at IS NULL AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now()))`;

/**
 * A subscription sold by the previous app (its own table) that is running, for the account `a`. The previous app can still write
 * payment_premium for it, so it counts next to the grants: neither system takes away what the other one gave.
 */
export const OLD_SUBSCRIPTION = Prisma.sql`EXISTS (SELECT 1 FROM bx_block_stripe_integration_subscriptions s
  WHERE s.account_id = a.id AND s.status = 'active' AND (s.end_date IS NULL OR s.end_date >= CURRENT_DATE))`;

/**
 * What a student has now (entitlements.rules.ts). Every flow that depends on Premium asks here, with its own transaction as
 * `db` when it acts on the answer. Read from the grants and the XP each time, so Premium ends on time even when no job runs.
 * Before db change 030: accounts.payment_premium and the XP, as before.
 */
@Injectable()
export class EntitlementsService {
  constructor(private readonly prisma: PrismaService) {}

  async of(accountId: bigint, db: Db = this.prisma): Promise<Entitlement> {
    const columns = (await hasDbChange(this.prisma, 'premiumGrants'))
      ? Prisma.sql`EXISTS (SELECT 1 FROM premium_grants g WHERE g.account_id = a.id) AS has_grants,
          (SELECT json_agg(json_build_object('source', g.source, 'endsAt', EXTRACT(EPOCH FROM g.ends_at) * 1000)) FROM premium_grants g
            WHERE g.account_id = a.id AND ${GRANT_COUNTS}) AS grants, ${OLD_SUBSCRIPTION} AS old_subscription`
      : Prisma.sql`false AS has_grants, NULL::json AS grants, false AS old_subscription`;
    const [a] = await db.$queryRaw<{ total_xp: number; paid: boolean; has_grants: boolean; old_subscription: boolean; grants: Array<{ source: GrantSource; endsAt: number | null }> | null }[]>`
      SELECT COALESCE(a.total_xp, 0)::int AS total_xp, COALESCE(a.payment_premium, false) AS paid, ${columns} FROM accounts a WHERE a.id = ${accountId}`;
    if (!a) throw new AppError(401, 'SESSION_REVOKED');
    const grants = (a.grants ?? []).map((g) => ({ source: g.source, endsAt: g.endsAt == null ? null : new Date(Number(g.endsAt)) }));
    // It renews in the previous app: no end date is known here.
    if (a.has_grants && a.old_subscription) grants.push({ source: 'subscription', endsAt: null });
    return entitlementOf({
      totalXp: a.total_xp,
      paymentPremium: a.paid,
      hasGrants: a.has_grants,
      grants,
    });
  }
}
