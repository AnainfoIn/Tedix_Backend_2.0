import { ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { amountText } from '../../app-api/billing/catalogue.rules';
import { PreviousAppService } from '../../app-api/billing/previous-app.service';
import { StripeReadError } from '../../app-api/billing/stripe-reader';
import { SubscriptionSyncService } from '../../app-api/billing/subscription-sync.service';
import { GrantSource, GRANT_SOURCES } from '../../app-api/entitlements/entitlements.rules';
import { EntitlementsService, GRANT_COUNTS, OLD_SUBSCRIPTION } from '../../app-api/entitlements/entitlements.service';
import { PremiumGrantsService } from '../../app-api/entitlements/premium-grants.service';
import { hasDbChange } from '../../common/db-changes';
import { throwIfErrors } from '../../common/validation-error';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';

const PER_PAGE = 50;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_YEARS = 5;
/** Compared one by one with Stripe at a time. */
const COMPARE_MAX = 200;

/**
 * Admin > Subscriptions > Premium access, History and Previous app. Premium is given and ended only through PremiumGrantsService; nothing here
 * ends a subscription or the Premium of the previous app.
 */
@Injectable()
export class BillingPremiumService {
  private readonly logger = new Logger('AdminPremium');

  constructor(
    private readonly prisma: PrismaService,
    private readonly grants: PremiumGrantsService,
    private readonly entitlements: EntitlementsService,
    private readonly previous: PreviousAppService,
    private readonly sync: SubscriptionSyncService,
    private readonly emails: NotificationEmailsService,
    private readonly notifications: NotificationsService,
  ) {}

  // ------------------------------------------------------------------ Premium access

  async list(q: { page: number; view?: string; source?: string; search?: string }) {
    if (!(await this.ready())) return { ready: false, total: 0, page: q.page, perPage: PER_PAGE, items: [], legacyWithoutRecord: 0 };
    const text = (q.search ?? '').trim().slice(0, 100).replace(/[\\%_]/g, '\\$&');
    const source = GRANT_SOURCES.includes(q.source as GrantSource) ? q.source! : null;
    const where = Prisma.sql`(${q.view === 'all'} OR ${GRANT_COUNTS} OR (g.ended_at IS NULL AND g.starts_at > now())) AND (${source}::text IS NULL OR g.source = ${source})
      AND (${text} = '' OR a.email ILIKE ${`%${text}%`} OR a.id::text = ${text} OR EXISTS (SELECT 1 FROM bx_block_profile_profiles p WHERE p.account_id = a.id AND p.user_name ILIKE ${`%${text}%`}))`;
    const [rows, [count], [legacy]] = await Promise.all([
      this.prisma.$queryRaw<{ id: bigint; account_id: bigint; email: string; user_name: string | null; source: GrantSource; starts_at: Date; ends_at: Date | null; ended_at: Date | null; end_reason: string | null; reason: string | null; counts: boolean }[]>`
        SELECT g.id, g.account_id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name, g.source, g.starts_at, g.ends_at, g.ended_at, g.end_reason, g.reason, ${GRANT_COUNTS} AS counts
        FROM premium_grants g JOIN accounts a ON a.id = g.account_id WHERE ${where} ORDER BY g.id DESC LIMIT ${PER_PAGE} OFFSET ${(q.page - 1) * PER_PAGE}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM premium_grants g JOIN accounts a ON a.id = g.account_id WHERE ${where}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM accounts a WHERE a.payment_premium AND a.status IS DISTINCT FROM 2 AND NOT EXISTS (SELECT 1 FROM premium_grants g WHERE g.account_id = a.id) AND NOT ${OLD_SUBSCRIPTION}`,
    ]);
    return {
      ready: true, total: Number(count.n), page: q.page, perPage: PER_PAGE, legacyWithoutRecord: Number(legacy.n),
      items: rows.map((r) => ({
        id: Number(r.id), accountId: Number(r.account_id), email: r.email, userName: r.user_name, source: r.source, startsAt: r.starts_at, endsAt: r.ends_at, endedAt: r.ended_at, endReason: r.end_reason, reason: r.reason,
        state: r.counts ? 'active' : r.ended_at ? 'ended' : r.starts_at > new Date() ? 'planned' : 'over', canEnd: !r.ended_at && (r.source === 'gift' || r.source === 'prize') && (!r.ends_at || r.ends_at > new Date()),
      })),
    };
  }

  /** A gift until the end of a day (UTC), or without an end. The student gets an email. */
  async give(adminId: bigint, body: Record<string, unknown>) {
    await this.assertReady();
    const who = typeof body.account === 'string' ? body.account.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const until = body.until === null ? null : typeof body.until === 'string' && DAY.test(body.until) ? new Date(`${body.until}T23:59:59.000Z`) : undefined;
    const valid = until === null || (until && !Number.isNaN(until.getTime()) && until.toISOString().startsWith(String(body.until)) && until > new Date() && until.getTime() < Date.now() + MAX_YEARS * 366 * 86_400_000);
    throwIfErrors({
      account: who && who.length <= 255 ? [] : ['Enter the email or user name of an app account'],
      until: valid ? [] : [`Choose a day from today to ${MAX_YEARS} years from now, or no end`],
      reason: reason.length >= 3 && reason.length <= 200 ? [] : ['Say why, in 3 to 200 characters'],
    });
    const found = await this.prisma.$queryRaw<{ id: bigint; email: string; status: number | null; guest: boolean; name: string | null }[]>`
      SELECT DISTINCT a.id, a.email, a.status, a.email ILIKE '%@guest.invalid' AS guest, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS name
      FROM accounts a LEFT JOIN bx_block_profile_profiles p ON p.account_id = a.id WHERE lower(a.email) = lower(${who}) OR lower(p.user_name) = lower(${who}) LIMIT 2`;
    const [account] = found;
    throwIfErrors({ account: !account || account.status === 2 || account.guest ? ['No app account has this email or user name'] : found.length > 1 ? ['Several accounts match: use the email'] : [] });
    const grantId = await this.prisma.$transaction(async (tx) => {
      const [running] = await tx.$queryRaw<{ id: bigint }[]>`SELECT g.id FROM premium_grants g JOIN accounts a ON a.id = g.account_id WHERE g.account_id = ${account.id} AND g.source = 'gift' AND ${GRANT_COUNTS} FOR UPDATE OF a`;
      if (running && body.another !== true) throw new ConflictException('This student already has a gift that runs. End it first, or confirm a second one.');
      const { grant } = await this.grants.give(tx, { accountId: account.id, source: 'gift', endsAt: until ?? null, reason, actor: { type: 'admin', id: adminId } });
      await this.notifications.add(tx, [{ accountId: account.id, kind: 'premium_active', key: `premium_gift:${grant.id}`, data: { gift: true, until: until?.toISOString() ?? null, amount: null } }]);
      return grant.id;
    });
    const detail = `Premium is open for you${until ? ` until ${until.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}` : ''}, a gift from Tedix. You pay nothing and nothing renews.`;
    const sent = await this.emails.deliver({ key: `premium_gift:${grantId}`, template: 'premium-gift', accountId: account.id, to: account.email, values: { name: account.name?.trim() || 'there', detail } }).catch(() => false);
    if (!sent) this.logger.warn(`Gift email for account ${account.id} not sent`);
    return this.list({ page: 1 });
  }

  /** Only a gift or a prize. A subscription ends in "Subscribers"; Premium from before the grants is never taken away here. */
  async end(adminId: bigint, id: bigint, body: Record<string, unknown>) {
    await this.assertReady();
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    throwIfErrors({ reason: reason.length >= 3 && reason.length <= 200 ? [] : ['Say why, in 3 to 200 characters'] });
    const [g] = await this.prisma.$queryRaw<{ source: GrantSource }[]>`SELECT source FROM premium_grants WHERE id = ${id}`;
    if (!g) throw new NotFoundException('Premium access not found');
    if (g.source !== 'gift' && g.source !== 'prize') throw new ConflictException('Only a gift or a prize can be ended here');
    const { ended } = await this.prisma.$transaction((tx) => this.grants.end(tx, { grantId: id, reason, actor: { type: 'admin', id: adminId } }));
    if (!ended) throw new ConflictException('It is already over');
    return this.list({ page: 1 });
  }

  /** Everything that gives one student Premium now, and what was before. */
  async ofAccount(accountId: bigint) {
    const e = await this.entitlements.of(accountId).catch(() => null);
    const rows = (await this.ready())
      ? await this.prisma.$queryRaw<{ id: bigint; source: GrantSource; starts_at: Date; ends_at: Date | null; ended_at: Date | null; reason: string | null; counts: boolean }[]>`
          SELECT g.id, g.source, g.starts_at, g.ends_at, g.ended_at, COALESCE(g.end_reason, g.reason) AS reason, ${GRANT_COUNTS} AS counts FROM premium_grants g WHERE g.account_id = ${accountId} ORDER BY g.id DESC LIMIT 50`
      : [];
    return { tier: e?.tier ?? 'freemium', learning: e?.learning ?? null, sources: rows.map((r) => ({ id: Number(r.id), source: r.source, startsAt: r.starts_at, endsAt: r.ends_at, endedAt: r.ended_at, reason: r.reason, active: r.counts })) };
  }

  // ------------------------------------------------------------------ history

  async history(q: { page: number; accountId?: bigint; search?: string; action?: string }) {
    if (!(await this.ready())) return { ready: false, total: 0, page: q.page, perPage: PER_PAGE, items: [] };
    const text = (q.search ?? '').trim().slice(0, 100).replace(/[\\%_]/g, '\\$&');
    const kind = /^[a-z_]{1,40}$/.test(q.action ?? '') ? q.action! : '';
    const where = Prisma.sql`(${q.accountId ?? null}::bigint IS NULL OR l.account_id = ${q.accountId ?? null}) AND (${kind} = '' OR split_part(l.action, '.', 1) = ${kind})
      AND (${text} = '' OR a.email ILIKE ${`%${text}%`} OR l.account_id::text = ${text} OR u.email ILIKE ${`%${text}%`})`;
    const from = Prisma.sql`FROM billing_audit_log l LEFT JOIN accounts a ON a.id = l.account_id LEFT JOIN admin_users u ON l.actor_type = 'admin' AND u.id = l.actor_id`;
    const [rows, [count]] = await Promise.all([
      this.prisma.$queryRaw<{ id: bigint; created_at: Date; actor_type: string; admin: string | null; action: string; account_id: bigint | null; email: string | null; target_type: string; target_id: string; before: unknown; after: unknown; reason: string | null }[]>`
        SELECT l.id, l.created_at, l.actor_type, u.email AS admin, l.action, l.account_id, a.email, l.target_type, l.target_id, l.before, l.after, l.reason ${from} WHERE ${where} ORDER BY l.id DESC LIMIT ${PER_PAGE} OFFSET ${(q.page - 1) * PER_PAGE}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n ${from} WHERE ${where}`,
    ]);
    return {
      ready: true, total: Number(count.n), page: q.page, perPage: PER_PAGE,
      items: rows.map((r) => ({ id: Number(r.id), at: r.created_at, by: r.actor_type === 'admin' ? (r.admin ?? 'An admin') : r.actor_type, action: r.action, accountId: r.account_id === null ? null : Number(r.account_id), email: r.email, target: `${r.target_type} ${r.target_id}`, before: r.before, after: r.after, reason: r.reason })),
    };
  }

  // ------------------------------------------------------------------ previous app

  /** The subscriptions of the previous app that it still calls running, and whether each student has Premium here. Reads only the database. */
  async previousApp() {
    const rows = await this.prisma.$queryRaw<{ id: bigint; account_id: bigint; email: string; user_name: string | null; plan: string | null; status: string; auto_renewal: boolean | null; end_date: Date | null; stripe_id: string | null; paid: boolean; deleted: boolean }[]>`
      SELECT s.id, s.account_id, a.email, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name, p.name AS plan, s.status, s.auto_renewal, s.end_date, s.stripe_id, COALESCE(a.payment_premium, false) AS paid, a.status IS NOT DISTINCT FROM 2 AS deleted
      FROM bx_block_stripe_integration_subscriptions s JOIN accounts a ON a.id = s.account_id LEFT JOIN bx_block_stripe_integration_plans p ON p.id = s.plan_id WHERE s.status IN ('active', 'pending') ORDER BY s.id DESC LIMIT ${COMPARE_MAX}`;
    const items = await Promise.all(rows.map(async (r) => ({
      id: Number(r.id), accountId: Number(r.account_id), email: r.email, userName: r.user_name, plan: r.plan, status: r.status, renews: r.auto_renewal !== false, endDate: r.end_date, over: !!r.end_date && r.end_date.getTime() + 86_400_000 <= Date.now(),
      stripeId: r.stripe_id, premium: r.deleted ? false : (await this.entitlements.of(r.account_id)).paid.active,
    })));
    // payment_premium is also set for Premium that is bought or given here: those accounts have a grant of another kind.
    const old = (await this.ready())
      ? Prisma.sql`(NOT EXISTS (SELECT 1 FROM premium_grants g WHERE g.account_id = a.id) OR EXISTS (SELECT 1 FROM premium_grants g WHERE g.account_id = a.id AND g.source = 'legacy' AND ${GRANT_COUNTS}))`
      : Prisma.sql`true`;
    const [legacy] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM accounts a WHERE a.payment_premium AND a.status IS DISTINCT FROM 2 AND NOT ${OLD_SUBSCRIPTION} AND ${old}`;
    return { items, legacyPremium: Number(legacy.n) };
  }

  /** Each of them against Stripe, one after the other. It only reads: what is different is shown, never corrected. */
  async compare() {
    const { items, legacyPremium } = await this.previousApp();
    const out = [];
    for (const i of items) {
      const [row] = await this.prisma.$queryRaw<{ stripe_id: string | null; customer: string | null }[]>`SELECT s.stripe_id, a.stripe_id AS customer FROM bx_block_stripe_integration_subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ${BigInt(i.id)}`;
      try {
        const s = await this.previous.read(row);
        if (!s) {
          out.push({ ...i, stripe: null, problems: ['Not found in this Stripe account and mode, or it belongs to another customer'] });
          continue;
        }
        const item = s.items.data[0];
        const end = item ? new Date(item.current_period_end * 1000) : null;
        const renews = !s.cancel_at_period_end && s.cancel_at === null;
        const running = s.status === 'active' || s.status === 'past_due';
        const problems = [
          ...(!running ? [`Stripe says "${s.status}", the previous app says "${i.status}"`] : []),
          ...(running && renews !== i.renews ? [renews ? 'It renews in Stripe, but not in the previous app' : 'It does not renew in Stripe, but it does in the previous app'] : []),
          ...(s.status === 'active' && end && i.endDate && Math.abs(end.getTime() - i.endDate.getTime()) > 2 * 86_400_000 ? ['The end of the paid period is different'] : []),
          ...(running && !i.premium ? ['It is paid in Stripe, but the student has no Paid Premium'] : []),
        ];
        out.push({ ...i, stripe: { status: s.status, renews, periodEnd: end, amount: item ? amountText(item.price.unit_amount, item.price.currency) : null, currency: item?.price.currency.toUpperCase() ?? null }, problems });
      } catch (e) {
        if (!(e instanceof StripeReadError)) throw e;
        out.push({ ...i, stripe: null, problems: [`Could not be read: ${e.message}`] });
      }
    }
    return { items: out, legacyPremium, comparedAt: new Date(), mode: this.sync.livemode() ? 'live' : 'test' };
  }

  private ready(): Promise<boolean> {
    return hasDbChange(this.prisma, 'premiumGrants');
  }

  private async assertReady(): Promise<void> {
    if (!(await this.ready())) throw new ServiceUnavailableException('Database change 030 is not applied yet (docs/DB_CHANGES.md)');
  }
}
