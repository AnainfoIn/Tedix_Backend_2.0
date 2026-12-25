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
 * What a student has now (entitlements.rules.ts). Every flow that depends on Premium asks here, with its own transaction as
 * `db` when it acts on the answer. Read from the grants and the XP each time, so Premium ends on time even when no job runs.
 * Before db change 030: accounts.payment_premium and the XP, as before.
 */
@Injectable()
export class EntitlementsService {
  constructor(private readonly prisma: PrismaService) {}

  async of(accountId: bigint, db: Db = this.prisma): Promise<Entitlement> {
    const grants = (await hasDbChange(this.prisma, 'premiumGrants'))
      ? Prisma.sql`EXISTS (SELECT 1 FROM premium_grants g WHERE g.account_id = a.id) AS has_grants,
          (SELECT json_agg(json_build_object('source', g.source, 'endsAt', EXTRACT(EPOCH FROM g.ends_at) * 1000)) FROM premium_grants g
            WHERE g.account_id = a.id AND ${GRANT_COUNTS}) AS grants`
      : Prisma.sql`false AS has_grants, NULL::json AS grants`;
    const [a] = await db.$queryRaw<{ total_xp: number; paid: boolean; has_grants: boolean; grants: Array<{ source: GrantSource; endsAt: number | null }> | null }[]>`
      SELECT COALESCE(a.total_xp, 0)::int AS total_xp, COALESCE(a.payment_premium, false) AS paid, ${grants} FROM accounts a WHERE a.id = ${accountId}`;
    if (!a) throw new AppError(401, 'SESSION_REVOKED');
    return entitlementOf({
      totalXp: a.total_xp,
      paymentPremium: a.paid,
      hasGrants: a.has_grants,
      grants: (a.grants ?? []).map((g) => ({ source: g.source, endsAt: g.endsAt == null ? null : new Date(Number(g.endsAt)) })),
    });
  }
}
