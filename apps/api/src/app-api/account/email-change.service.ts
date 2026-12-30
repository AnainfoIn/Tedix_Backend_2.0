import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { verifyPassword } from '../../admin/auth/password';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { MailService } from '../../mail/mail.service';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountRow, AccountsRepository } from '../accounts/accounts.repository';
import { maskEmail } from '../auth/password-reset.service';
import { appLink, requireWebUrl } from '../common/app-links';
import { AppError } from '../common/app-error';
import { ClientInfo } from '../common/client-info';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { passwordVersion, TOKEN_POLICY } from '../tokens/token-policy';
import { emailChangeSchema } from './account.schemas';
import { StripeCustomerService } from './stripe-customer.service';

type Db = Prisma.TransactionClient | PrismaService;

/**
 * Login email change. The student asks with the new address and the current password; a link goes to the NEW address
 * and the account keeps its current email until the link is opened. Opening it switches the email, ends every session
 * (sign in again with the new email) and tells the old address. Only the newest link works; it can be cancelled, lasts
 * 24 hours, works once and dies if the password changes. Accounts created with Google that never set a password must
 * set one with "Forgot password" first. Needs db/changes/015.
 */
@Injectable()
export class EmailChangeService {
  private readonly logger = new Logger('AppEmailChange');

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly mail: MailService,
    private readonly emails: NotificationEmailsService,
    private readonly rate: RateLimiterService,
    private readonly stripe: StripeCustomerService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async request(accountId: bigint, input: z.output<typeof emailChangeSchema>, client: ClientInfo) {
    requireWebUrl(this.env);
    await this.ensureReady();
    const account = await this.accounts.findById(this.prisma, accountId);
    if (!account) throw new AppError(401, 'SESSION_REVOKED');
    await checkCurrentPassword(this.rate, account, input.currentPassword, 'currentPassword');
    const newEmail = input.newEmail;
    if (newEmail === account.email.trim().toLowerCase()) {
      throw new AppError(422, 'SAME_EMAIL', 'This is already your email address.', { newEmail: ['This is already your email address'] });
    }
    if (await emailInUse(this.prisma, newEmail, accountId)) throw emailInUseError();
    this.rate.hit(
      [
        [RATE_RULES.emailChangeCooldown, String(accountId)],
        [RATE_RULES.emailChangePerAccount, String(accountId)],
        [RATE_RULES.emailPerAddress, `change:${newEmail}`],
      ],
      'Please wait before asking for another email.',
    );
    const link = await this.tokens.issueOneTime(this.prisma, accountId, 'email_change', account.password_digest, client, newEmail);
    const name = await this.userName(accountId);
    const emailSent = await this.mail.sendTemplate(newEmail, 'confirm-email-change', {
      name,
      url: appLink(this.env, this.env.app.emailChangePath, link.token),
      validFor: `${TOKEN_POLICY.emailChangeSeconds / 3600} hours`,
    });
    if (!emailSent) this.logger.warn(`Email change link for account ${accountId} not sent; the student can ask again`);
    const response = {
      pendingEmail: newEmail,
      expiresAt: link.expiresAt.toISOString(),
      emailSent,
      resendAvailableInSeconds: RATE_RULES.emailChangeCooldown.windowSeconds,
    };
    // DEV ONLY, as for sign-up (APP_EXPOSE_VERIFICATION_TOKEN): the FE can confirm without the email.
    return this.env.app.exposeVerificationToken ? { ...response, confirmationToken: link.token } : response;
  }

  /** Cancels the pending change: its link stops working. */
  async cancel(accountId: bigint) {
    await this.ensureReady();
    const n = await this.prisma.$executeRaw`
      UPDATE app_auth_tokens SET revoked_at = now(), revoked_reason = 'cancelled'
      WHERE account_id = ${accountId} AND purpose = 'email_change' AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()`;
    if (!n) throw new AppError(404, 'EMAIL_CHANGE_NOT_PENDING', 'There is no email change to cancel.');
    return { cancelled: true as const };
  }

  /** The pending change shown in GET /me (null without 015, or when none is usable). */
  async pending(accountId: bigint): Promise<{ email: string; expiresAt: string } | null> {
    if (!(await hasDbChange(this.prisma, 'accountEdit'))) return null;
    const [row] = await this.prisma.$queryRaw<{ new_email: string; expires_at: Date; password_version: string; password_digest: string }[]>`
      SELECT t.new_email, t.expires_at, t.password_version, a.password_digest
      FROM app_auth_tokens t JOIN accounts a ON a.id = t.account_id
      WHERE t.account_id = ${accountId} AND t.purpose = 'email_change' AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > now()
      ORDER BY t.id DESC LIMIT 1`;
    if (!row || passwordVersion(row.password_digest) !== row.password_version) return null;
    return { email: row.new_email, expiresAt: row.expires_at.toISOString() };
  }

  /** The confirmation page checks the link first (does not use it). */
  async check(token: string, client: ClientInfo) {
    await this.ensureReady();
    this.rate.hit([[RATE_RULES.tokenCheckPerIp, client.ip]]);
    const { row } = await this.usable(this.prisma, token, false);
    return { valid: true as const, newEmail: maskEmail(row.new_email!), expiresAt: row.expires_at.toISOString() };
  }

  async confirm(token: string, client: ClientInfo) {
    await this.ensureReady();
    this.rate.hit([[RATE_RULES.tokenCheckPerIp, client.ip]]);
    const result = await this.prisma.$transaction(async (tx) => {
      const { row, account } = await this.usable(tx, token, true);
      const newEmail = row.new_email!;
      // The same lock as sign-up: a sign-up with this address waits for us, and we for it.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-signup:${newEmail}`}))`;
      if (await emailInUse(tx, newEmail, account.id)) throw emailInUseError();
      try {
        await tx.$executeRaw`UPDATE accounts SET email = ${newEmail}, updated_at = now() WHERE id = ${account.id}`;
      } catch (e) {
        if (String((e as Error).message).includes('23505') || (e as { meta?: { code?: string } }).meta?.code === '23505') throw emailInUseError();
        throw e;
      }
      // Rails keeps a copy on some profiles.
      await tx.$executeRaw`UPDATE bx_block_profile_profiles SET email = ${newEmail}, updated_at = now() WHERE account_id = ${account.id} AND email IS NOT NULL`;
      await this.tokens.markUsed(tx, row.id);
      // Links mailed to the old address stop working, and every device signs in again with the new email.
      for (const purpose of ['email_change', 'email_verification', 'password_reset'] as const) await this.tokens.revokeOpen(tx, account.id, purpose, 'email_changed');
      await this.tokens.revokeAllSessions(tx, account.id, 'email_changed');
      return { accountId: account.id, oldEmail: account.email, newEmail };
    });

    const name = await this.userName(result.accountId);
    const noticeSent = await this.emails.deliver({ template: 'email-changed', to: result.oldEmail, accountId: result.accountId, values: { name, detail: maskEmail(result.newEmail) } });
    if (!noticeSent) this.logger.warn(`Email change notice to the old address of account ${result.accountId} not sent`);
    this.stripe.syncLater(result.accountId);
    return { email: result.newEmail, message: 'Your email was changed. Sign in again with your new email address.' };
  }

  private async usable(db: Db, token: string, lock: boolean) {
    const check = await this.tokens.checkOneTime(db, token, 'email_change', lock);
    if (!check.row) throw invalid();
    if (check.problem === 'expired') throw new AppError(400, 'TOKEN_EXPIRED', 'This link has expired. Ask for the email change again in the app.');
    if (check.problem === 'used') throw new AppError(400, 'TOKEN_ALREADY_USED', 'This link was already used: your email was changed. Sign in with the new address.');
    if (check.problem) throw invalid();
    const account: AccountRow | null = await this.accounts.findById(db, check.row.account_id, lock);
    if (!account || !account.activated || this.accounts.isDisabled(account) || passwordVersion(account.password_digest) !== check.row.password_version) throw invalid();
    return { row: check.row, account };
  }

  private async userName(accountId: bigint) {
    const [p] = await this.prisma.$queryRaw<{ user_name: string | null }[]>`SELECT user_name FROM bx_block_profile_profiles WHERE account_id = ${accountId} ORDER BY id LIMIT 1`;
    return p?.user_name?.trim() || 'there';
  }

  private async ensureReady() {
    await this.tokens.ensureReady();
    if (!(await hasDbChange(this.prisma, 'accountEdit'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Changing the login email needs database change 015.');
    }
  }
}

/**
 * The current password of a signed-in account (email change, password change, deletion). Wrong attempts are limited
 * to 5 per 15 minutes per account; accounts created with Google that never set a password are told to set one.
 */
export async function checkCurrentPassword(rate: RateLimiterService, account: AccountRow, password: string, field: string) {
  const key = String(account.id);
  const wait = rate.waitFor(RATE_RULES.passwordCheckPerAccount, key);
  if (wait) throw new AppError(429, 'RATE_LIMITED', 'Too many wrong passwords. Please wait and try again.', undefined, wait);
  if (account.password_source === 'social_auto') {
    throw new AppError(403, 'PASSWORD_NOT_SET', 'Your account was created with Google and has no password yet. Set one with "Forgot password" first.');
  }
  if (!(await verifyPassword(password, account.password_digest))) {
    rate.record(RATE_RULES.passwordCheckPerAccount, key);
    throw new AppError(422, 'WRONG_PASSWORD', 'The current password is incorrect.', { [field]: ['The current password is incorrect'] });
  }
  rate.reset(RATE_RULES.passwordCheckPerAccount, key);
}

/** Any other account (verified or not) or any admin with this address (Rails: unique among accounts and admins). */
async function emailInUse(db: Db, email: string, exceptAccountId: bigint): Promise<boolean> {
  const [row] = await db.$queryRaw<{ used: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM accounts WHERE LOWER(email) = ${email} AND id <> ${exceptAccountId})
        OR EXISTS (SELECT 1 FROM admin_users WHERE LOWER(email) = ${email}) AS used`;
  return !!row?.used;
}

const emailInUseError = () =>
  new AppError(409, 'EMAIL_IN_USE', 'This email address is already used by another account.', { newEmail: ['This email address is already used by another account'] });

const invalid = () => new AppError(400, 'TOKEN_INVALID', 'This link is no longer valid. Use the link in the latest email, or ask for the email change again in the app.');
