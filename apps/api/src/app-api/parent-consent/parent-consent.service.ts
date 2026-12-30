import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { MailService } from '../../mail/mail.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { appLink, requireWebUrl } from '../common/app-links';
import { AppError } from '../common/app-error';
import { ClientInfo } from '../common/client-info';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { hashToken, randomToken } from '../tokens/token-policy';
import { consentRequestSchema } from './parent-consent.schemas';
import { CONSENT_LINK_DAYS, ConsentStatus, consentStatusOf, decideBlockedReason } from './parent-consent.rules';

type Db = Prisma.TransactionClient | PrismaService;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

interface Row {
  id: bigint;
  accountId: bigint;
  parentEmail: string;
  parentPhone: string | null;
  status: string;
  tokenExpiresAt: Date | null;
  requestedAt: Date;
  decidedAt: Date | null;
}
const COLUMNS = Prisma.sql`id, account_id AS "accountId", parent_email AS "parentEmail", parent_phone AS "parentPhone", status,
  token_expires_at AS "tokenExpiresAt", requested_at AS "requestedAt", decided_at AS "decidedAt"`;

/** What the parent's page lists (the prototype's "Ce date avem" / "La ce le folosim"). */
const DATA_KEPT = ['first and last name, city, school, grade', 'the parent\'s email and phone'];
const DATA_USE = ['to send the physical prizes', 'to tell the parent about important results'];

/**
 * Parent consent for physical prizes (parent-consent.rules.ts; db change 022). The student asks with a parent's email
 * and phone (saved on the profile too, as Rails keeps them); the parent opens the emailed link (no sign-in) and accepts
 * or declines. Gifts are shipped only after an acceptance (admin/tip-rewards, admin/reward-claims).
 */
@Injectable()
export class ParentConsentService {
  private readonly logger = new Logger('AppParentConsent');

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly rate: RateLimiterService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly notifications: NotificationsService,
  ) {}

  private async ensureReady() {
    if (!(await hasDbChange(this.prisma, 'tipVoting'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Parent consent needs database change 022 (parent_consents).');
    }
  }

  /** The student's consent (not_requested before change 022). */
  async statusOf(db: Db, accountId: bigint): Promise<ConsentStatus> {
    if (!(await hasDbChange(this.prisma, 'tipVoting'))) return 'not_requested';
    const [row] = await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM parent_consents WHERE account_id = ${accountId}`;
    return consentStatusOf(row);
  }

  /** The consent of several students (admin lists), by account id. */
  async statusesOf(db: Db, accountIds: bigint[]): Promise<Map<string, ConsentStatus>> {
    const out = new Map<string, ConsentStatus>();
    if (!accountIds.length || !(await hasDbChange(this.prisma, 'tipVoting'))) return out;
    const rows = await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM parent_consents WHERE account_id IN (${Prisma.join([...new Set(accountIds.map(String))].map((x) => BigInt(x)))})`;
    for (const r of rows) out.set(r.accountId.toString(), consentStatusOf(r));
    return out;
  }

  async mine(accountId: bigint) {
    await this.ensureReady();
    const [row] = await this.prisma.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM parent_consents WHERE account_id = ${accountId}`;
    return view(row);
  }

  /**
   * Asks a parent: saves the email and phone (also on the profile), then emails a new link (an earlier one stops
   * working). An accepted consent for the same email is kept as it is (no email). Another email, or after a decline:
   * a new request, pending until the parent answers.
   */
  async request(accountId: bigint, body: z.output<typeof consentRequestSchema>) {
    await this.ensureReady();
    requireWebUrl(this.env);
    const [account] = await this.prisma.$queryRaw<{ email: string | null; first_name: string | null; user_name: string | null }[]>`
      SELECT a.email, COALESCE(NULLIF(btrim(p.first_name), ''), NULLIF(btrim(a.first_name), '')) AS first_name, p.user_name
      FROM accounts a LEFT JOIN LATERAL (SELECT first_name, user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${accountId}`;
    if (!account) throw new AppError(401, 'SESSION_REVOKED');
    if (account.email && account.email.trim().toLowerCase() === body.parentEmail) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Enter a parent\'s email address, not your own.', { parentEmail: ['Enter a parent\'s email address, not your own'] });
    }
    const [current] = await this.prisma.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM parent_consents WHERE account_id = ${accountId}`;
    if (current?.status === 'accepted' && current.parentEmail === body.parentEmail) {
      return { ...view(current), emailSent: false, resendAvailableInSeconds: 0 };
    }
    this.rate.hit(
      [
        [RATE_RULES.parentConsentCooldown, String(accountId)],
        [RATE_RULES.parentConsentPerAccount, String(accountId)],
        [RATE_RULES.emailPerAddress, `parent:${body.parentEmail}`],
      ],
      'Please wait before sending another email to a parent.',
    );
    const token = randomToken('pc');
    const row = await this.prisma.$transaction(async (tx) => {
      const [saved] = await tx.$queryRaw<Row[]>`
        INSERT INTO parent_consents (account_id, parent_email, parent_phone, status, token_hash, token_expires_at, requested_at, decided_at, created_at, updated_at)
        VALUES (${accountId}, ${body.parentEmail}, ${body.parentPhone}, 'pending', ${hashToken(token)},
                ${NOW} + ${Prisma.raw(`interval '${CONSENT_LINK_DAYS} days'`)}, ${NOW}, NULL, ${NOW}, ${NOW})
        ON CONFLICT (account_id) DO UPDATE SET parent_email = EXCLUDED.parent_email, parent_phone = EXCLUDED.parent_phone, status = 'pending',
          token_hash = EXCLUDED.token_hash, token_expires_at = EXCLUDED.token_expires_at, requested_at = EXCLUDED.requested_at, decided_at = NULL,
          updated_at = EXCLUDED.updated_at
        RETURNING ${COLUMNS}`;
      // Rails keeps the parent's contacts on the profile; a new request is not a confirmation yet.
      await tx.$executeRaw`
        UPDATE bx_block_profile_profiles SET parent_email = ${body.parentEmail}, parent_phone = ${body.parentPhone}, parent_verified = false, updated_at = now()
        WHERE account_id = ${accountId}`;
      return saved;
    });
    const name = account.first_name || account.user_name || 'Your child';
    const emailSent = await this.mail.sendTemplate(body.parentEmail, 'parent-consent', {
      name,
      url: appLink(this.env, this.env.app.parentConsentPath, token),
      validFor: `${CONSENT_LINK_DAYS} days`,
    });
    if (!emailSent) this.logger.warn(`Parent consent email for account ${accountId} not sent; the student can ask again`);
    const response = { ...view(row), emailSent, resendAvailableInSeconds: RATE_RULES.parentConsentCooldown.windowSeconds };
    // DEV ONLY, as for sign-up (APP_EXPOSE_VERIFICATION_TOKEN): the FE can open the parent page without the email.
    return this.env.app.exposeVerificationToken ? { ...response, consentToken: token } : response;
  }

  /** The parent's page, when it opens (does not answer). */
  async link(token: string, client: ClientInfo) {
    await this.ensureReady();
    this.rate.hit([[RATE_RULES.tokenCheckPerIp, client.ip]]);
    const row = await this.byToken(this.prisma, token, false);
    return this.linkView(this.prisma, row);
  }

  /** The parent accepts or declines. Accepting sets the profile's parent_verified (Rails). Answers once. */
  async decide(token: string, decision: 'accept' | 'decline', client: ClientInfo) {
    await this.ensureReady();
    this.rate.hit([[RATE_RULES.tokenCheckPerIp, client.ip]]);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.byToken(tx, token, true);
      const reason = decideBlockedReason(row);
      if (reason === 'decided') {
        // The same answer again (a double tap): the same result; another answer: refused.
        if ((decision === 'accept') === (row.status === 'accepted')) return this.linkView(tx, row);
        throw new AppError(409, 'PARENT_CONSENT_DECIDED', `You have already ${row.status} this request.`);
      }
      if (reason === 'expired') throw new AppError(400, 'TOKEN_EXPIRED', 'This link has expired: ask your child to send a new one from the app.');
      const status = decision === 'accept' ? 'accepted' : 'declined';
      const [saved] = await tx.$queryRaw<Row[]>`
        UPDATE parent_consents SET status = ${status}, decided_at = ${NOW}, updated_at = ${NOW} WHERE id = ${row.id} RETURNING ${COLUMNS}`;
      await tx.$executeRaw`
        UPDATE bx_block_profile_profiles SET parent_verified = ${decision === 'accept'}, updated_at = now() WHERE account_id = ${row.accountId}`;
      await this.notifications.add(tx, [{ accountId: row.accountId, kind: 'parent_answered', key: `parent_answered:${row.id}:${saved.decidedAt!.getTime()}`, data: { accepted: decision === 'accept' } }]);
      return this.linkView(tx, saved);
    });
  }

  private async byToken(db: Db, token: string, lock: boolean): Promise<Row> {
    const rows = lock
      ? await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM parent_consents WHERE token_hash = ${hashToken(token)} FOR UPDATE`
      : await db.$queryRaw<Row[]>`SELECT ${COLUMNS} FROM parent_consents WHERE token_hash = ${hashToken(token)}`;
    if (!rows[0]) throw new AppError(400, 'TOKEN_INVALID', 'This link is not valid (a newer one may have been sent).');
    return rows[0];
  }

  private async linkView(db: Db, row: Row) {
    const [child] = await db.$queryRaw<{ first_name: string | null; user_name: string | null }[]>`
      SELECT COALESCE(NULLIF(btrim(p.first_name), ''), NULLIF(btrim(a.first_name), '')) AS first_name, p.user_name
      FROM accounts a LEFT JOIN LATERAL (SELECT first_name, user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${row.accountId}`;
    return {
      childFirstName: child?.first_name || child?.user_name || null,
      status: consentStatusOf(row),
      expiresAt: row.tokenExpiresAt?.toISOString() ?? null,
      canDecide: decideBlockedReason(row) === null,
      dataKept: DATA_KEPT,
      dataUse: DATA_USE,
    };
  }
}

function view(row: Row | undefined) {
  return {
    status: consentStatusOf(row),
    parentEmail: row?.parentEmail ?? null,
    parentPhone: row?.parentPhone ?? null,
    requestedAt: row?.requestedAt.toISOString() ?? null,
    decidedAt: row?.decidedAt?.toISOString() ?? null,
  };
}
