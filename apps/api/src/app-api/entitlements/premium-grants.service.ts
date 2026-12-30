import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditActor, recordAudit } from './billing-audit';
import { GrantSource, LEARNING_PREMIUM_XP } from './entitlements.rules';
import { GRANT_COUNTS, OLD_SUBSCRIPTION } from './entitlements.service';

type Tx = Prisma.TransactionClient;

const SWEEP_MS = 60_000;
const SWEEP_BATCH = 200;

export interface GivePremium {
  accountId: bigint;
  source: Exclude<GrantSource, 'legacy'>;
  /** What it comes from (the subscription, the prize allocation): giving the same one again changes nothing. */
  sourceRef?: string;
  startsAt?: Date;
  /** null: no end. */
  endsAt: Date | null;
  reason?: string;
  actor: AuditActor;
}

export interface Grant {
  id: bigint;
  accountId: bigint;
  source: GrantSource;
  startsAt: Date;
  endsAt: Date | null;
  endedAt: Date | null;
}
interface GrantRow {
  id: bigint;
  account_id: bigint;
  source: GrantSource;
  starts_at: Date;
  ends_at: Date | null;
  ended_at: Date | null;
}
const COLUMNS = Prisma.sql`g.id, g.account_id, g.source, g.starts_at, g.ends_at, g.ended_at`;
const grantOf = (r: GrantRow): Grant => ({ id: r.id, accountId: r.account_id, source: r.source, startsAt: r.starts_at, endsAt: r.ends_at, endedAt: r.ended_at });
const auditOf = (g: Grant) => ({ source: g.source, startsAt: g.startsAt, endsAt: g.endsAt, endedAt: g.endedAt });

/**
 * The only writer of premium_grants and of accounts.payment_premium (db change 030). Every method runs in the caller's
 * transaction, takes the account's row first (two changes for one student go one after the other) and leaves an audit row.
 *
 * What the account had stays: the first grant of an account with payment_premium and no grant first records that Paid Premium as
 * a `legacy` grant without an end, so the end of a later subscription cannot take it away. payment_premium is only ever
 * written for accounts with a grant.
 */
@Injectable()
export class PremiumGrantsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('PremiumGrants');
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.syncDue().catch((e) => this.logger.warn(`Premium summary: ${(e as Error).message}`)), SWEEP_MS);
    this.sweeper.unref?.();
  }

  onModuleDestroy() {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  /** Gives Paid Premium. `created` false: this source already gave it (nothing changed, whatever the dates asked now). */
  async give(tx: Tx, p: GivePremium): Promise<{ grant: Grant; created: boolean }> {
    const flag = await this.lock(tx, p.accountId);
    if (p.sourceRef !== undefined) {
      const [same] = await tx.$queryRaw<GrantRow[]>`SELECT ${COLUMNS} FROM premium_grants g WHERE g.source = ${p.source} AND g.source_ref = ${p.sourceRef}`;
      if (same) {
        if (same.account_id !== p.accountId) throw new Error(`${p.source} ${p.sourceRef} already gave Premium to another account`);
        return { grant: grantOf(same), created: false };
      }
    }
    if (flag) await this.keepLegacy(tx, p.accountId);
    const [row] = await tx.$queryRaw<GrantRow[]>`
      INSERT INTO premium_grants AS g (account_id, source, source_ref, starts_at, ends_at, reason)
      VALUES (${p.accountId}, ${p.source}, ${p.sourceRef ?? null}, COALESCE(${p.startsAt ?? null}::timestamptz, now()), ${p.endsAt}::timestamptz, ${p.reason ?? null})
      RETURNING ${COLUMNS}`;
    const grant = grantOf(row);
    await recordAudit(tx, { actor: p.actor, action: 'premium_grant.given', accountId: p.accountId, target: { type: 'premium_grant', id: grant.id }, after: auditOf(grant), reason: p.reason });
    await this.sync(tx, p.accountId);
    return { grant, created: true };
  }

  /** Ends a grant now. The student keeps Premium when another one counts. `ended` false: it was already over. */
  async end(tx: Tx, p: { grantId: bigint; reason: string; actor: AuditActor }): Promise<{ grant: Grant; ended: boolean }> {
    const [found] = await tx.$queryRaw<{ account_id: bigint }[]>`SELECT account_id FROM premium_grants WHERE id = ${p.grantId}`;
    if (!found) throw new Error(`Premium grant ${p.grantId} not found`);
    await this.lock(tx, found.account_id);
    const [current] = await tx.$queryRaw<(GrantRow & { over: boolean })[]>`
      SELECT ${COLUMNS}, (g.ended_at IS NOT NULL OR (g.ends_at IS NOT NULL AND g.ends_at <= now())) AS over FROM premium_grants g WHERE g.id = ${p.grantId}`;
    if (current.over) return { grant: grantOf(current), ended: false };
    const [row] = await tx.$queryRaw<GrantRow[]>`
      UPDATE premium_grants g SET ended_at = now(), end_reason = ${p.reason}, updated_at = now() WHERE g.id = ${p.grantId} RETURNING ${COLUMNS}`;
    const grant = grantOf(row);
    await recordAudit(tx, {
      actor: p.actor, action: 'premium_grant.ended', accountId: grant.accountId, target: { type: 'premium_grant', id: grant.id }, before: auditOf(grantOf(current)), after: auditOf(grant), reason: p.reason,
    });
    await this.sync(tx, grant.accountId);
    return { grant, ended: true };
  }

  /**
   * Paid Premium of a subscription: until `until` (moved with every renewal, opened again when a late payment arrives), or ended now
   * with `endReason`. The same state again changes nothing.
   */
  async setSubscription(tx: Tx, p: { accountId: bigint; ref: string; actor: AuditActor } & ({ until: Date; endReason?: undefined } | { until: null; endReason: string })): Promise<'changed' | 'same'> {
    await this.lock(tx, p.accountId);
    const [current] = await tx.$queryRaw<GrantRow[]>`SELECT ${COLUMNS} FROM premium_grants g WHERE g.source = 'subscription' AND g.source_ref = ${p.ref}`;
    if (current && current.account_id !== p.accountId) throw new Error(`Subscription ${p.ref} already gave Premium to another account`);
    if (!p.until) return current && (await this.end(tx, { grantId: current.id, reason: p.endReason, actor: p.actor })).ended ? 'changed' : 'same';
    if (!current) {
      if (p.until <= new Date()) return 'same';
      return (await this.give(tx, { accountId: p.accountId, source: 'subscription', sourceRef: p.ref, endsAt: p.until, actor: p.actor })).created ? 'changed' : 'same';
    }
    if (!current.ended_at && current.ends_at?.getTime() === p.until.getTime()) return 'same';
    const [row] = await tx.$queryRaw<GrantRow[]>`
      UPDATE premium_grants g SET ends_at = ${p.until}::timestamptz, ended_at = NULL, end_reason = NULL, updated_at = now() WHERE g.id = ${current.id} RETURNING ${COLUMNS}`;
    await recordAudit(tx, { actor: p.actor, action: 'premium_grant.period_changed', accountId: p.accountId, target: { type: 'premium_grant', id: current.id }, before: auditOf(grantOf(current)), after: auditOf(grantOf(row)) });
    await this.sync(tx, p.accountId);
    return 'changed';
  }

  /**
   * Brings payment_premium up to date for grants that started or ran out by the clock (every minute). Only the summary: what a
   * student may do is read from the grants (EntitlementsService). Accounts without a grant are never touched.
   */
  async syncDue(): Promise<number> {
    if (!(await hasDbChange(this.prisma, 'premiumGrants'))) return 0;
    const due = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT a.id FROM accounts a
      JOIN (SELECT g.account_id, bool_or(${GRANT_COUNTS}) AS counts FROM premium_grants g GROUP BY g.account_id) c ON c.account_id = a.id
      WHERE a.payment_premium IS DISTINCT FROM (c.counts OR ${OLD_SUBSCRIPTION}) ORDER BY a.id LIMIT ${SWEEP_BATCH}`;
    let changed = 0;
    for (const { id } of due) {
      changed += await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, id);
        return this.sync(tx, id);
      });
    }
    return changed;
  }

  /** payment_premium = a grant counts now, or a subscription of the previous app runs. The caller holds the account's row. */
  private async sync(tx: Tx, accountId: bigint): Promise<number> {
    const [changed] = await tx.$queryRaw<{ premium: boolean; xp: number }[]>`
      UPDATE accounts a SET payment_premium = (c.counts OR ${OLD_SUBSCRIPTION}), updated_at = (now() AT TIME ZONE 'UTC')
      FROM (SELECT bool_or(${GRANT_COUNTS}) AS counts FROM premium_grants g WHERE g.account_id = ${accountId}) c
      WHERE a.id = ${accountId} AND c.counts IS NOT NULL AND a.payment_premium IS DISTINCT FROM (c.counts OR ${OLD_SUBSCRIPTION})
      RETURNING a.payment_premium AS premium, COALESCE(a.total_xp, 0)::int AS xp`;
    if (changed && !changed.premium) await this.tellEnded(tx, accountId, changed.xp);
    return changed ? 1 : 0;
  }

  /** The last thing that gave Paid Premium is over. Why (a refused or returned payment) has its own email. */
  private async tellEnded(tx: Tx, accountId: bigint, xp: number): Promise<void> {
    if (!(await this.notifications.ready())) return;
    const [last] = await tx.$queryRaw<{ at: string }[]>`SELECT EXTRACT(EPOCH FROM MAX(COALESCE(ended_at, ends_at)))::bigint::text AS at FROM premium_grants WHERE account_id = ${accountId}`;
    await this.notifications.add(tx, [{ accountId, kind: 'premium_ended', key: `premium_ended:${accountId}:${last.at}`, data: { learning: xp >= LEARNING_PREMIUM_XP } }]);
  }

  /** The account's row, locked until the transaction ends; answers payment_premium. */
  private async lock(tx: Tx, accountId: bigint): Promise<boolean> {
    const [a] = await tx.$queryRaw<{ paid: boolean }[]>`SELECT COALESCE(payment_premium, false) AS paid FROM accounts WHERE id = ${accountId} FOR UPDATE`;
    if (!a) throw new Error(`Account ${accountId} not found`);
    return a.paid;
  }

  private async keepLegacy(tx: Tx, accountId: bigint): Promise<void> {
    const reason = 'Paid Premium from before the grants were recorded';
    const [row] = await tx.$queryRaw<GrantRow[]>`
      INSERT INTO premium_grants AS g (account_id, source, reason)
      SELECT a.id, 'legacy', ${reason} FROM accounts a
      WHERE a.id = ${accountId} AND NOT EXISTS (SELECT 1 FROM premium_grants o WHERE o.account_id = a.id)
        -- Premium of a subscription that runs in the previous app: it counts by itself, and ends with that subscription.
        AND NOT ${OLD_SUBSCRIPTION}
      RETURNING ${COLUMNS}`;
    if (!row) return;
    const grant = grantOf(row);
    await recordAudit(tx, { actor: { type: 'system' }, action: 'premium_grant.legacy_recorded', accountId, target: { type: 'premium_grant', id: grant.id }, after: auditOf(grant), reason });
  }
}
