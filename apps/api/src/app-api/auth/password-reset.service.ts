import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../../admin/auth/password';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountRow, AccountsRepository } from '../accounts/accounts.repository';
import { appLink, requireWebUrl } from '../common/app-links';
import { AppError } from '../common/app-error';
import { ClientInfo } from '../common/client-info';
import { passwordProblems } from '../common/fields';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { passwordVersion, TOKEN_POLICY } from '../tokens/token-policy';
import { forgotPasswordSchema, resetPasswordSchema } from './auth.schemas';

const SENT_MESSAGE = "If an account uses this email, we've sent a link to reset the password. Check your inbox and spam folder.";

/** Partly hidden email for the reset screen: maria@example.com → m***a@example.com. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const shown = local.length <= 2 ? `${local[0]}***` : `${local[0]}***${local[local.length - 1]}`;
  return `${shown}@${domain}`;
}

/**
 * Forgot password: a single-use link valid 30 minutes (only the newest one works). Asking again sends a
 * new link (the "resend" of the check-your-email screen). Resetting ends every session and every
 * other link. The answers never reveal whether an email has an account.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger('AppPasswordReset');

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly access: AccessTokenService,
    private readonly mail: MailService,
    private readonly rate: RateLimiterService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async request(input: z.output<typeof forgotPasswordSchema>, client: ClientInfo) {
    this.access.secret();
    requireWebUrl(this.env);
    await this.tokens.ensureReady();
    this.rate.hit(
      [
        [RATE_RULES.emailPerIp, client.ip],
        [RATE_RULES.emailCooldown, `reset:${input.email}`],
        [RATE_RULES.emailPerAddress, `reset:${input.email}`],
      ],
      'Please wait before asking for another email.',
    );
    const account = await this.accounts.findByEmail(this.prisma, input.email);
    // Verified, enabled accounts only (Google accounts too: this is how they set a password).
    if (account?.activated && !this.accounts.isDisabled(account)) await this.sendLink(account, client);
    return { message: SENT_MESSAGE, resendAvailableInSeconds: RATE_RULES.emailCooldown.windowSeconds };
  }

  /**
   * A new reset link by email (the older ones stop working). The caller checks that the account may use it: verified and
   * enabled. Also used by the admin panel (App Users › Send password reset). False when the email could not be sent.
   */
  async sendLink(account: AccountRow, client: ClientInfo): Promise<boolean> {
    this.access.secret();
    requireWebUrl(this.env);
    await this.tokens.ensureReady();
    const link = await this.tokens.issueOneTime(this.prisma, account.id, 'password_reset', account.password_digest, client);
    const [profile] = await this.prisma.$queryRaw<{ user_name: string | null }[]>`SELECT user_name FROM bx_block_profile_profiles WHERE account_id = ${account.id} ORDER BY id LIMIT 1`;
    const sent = await this.mail.sendTemplate(account.email, 'reset-password', {
      name: profile?.user_name?.trim() || 'there',
      url: appLink(this.env, this.env.app.resetPasswordPath, link.token),
      validFor: `${TOKEN_POLICY.passwordResetSeconds / 60} minutes`,
    });
    if (!sent) this.logger.warn(`Reset email to ${account.email} not sent`);
    return sent;
  }

  /** Checks the link before the app shows the new-password form (does not use it up). */
  async check(token: string, client: ClientInfo) {
    this.access.secret();
    await this.tokens.ensureReady();
    this.rate.hit([[RATE_RULES.tokenCheckPerIp, client.ip]]);
    const { row, account } = await this.usable(this.prisma, token, false);
    return { valid: true as const, email: maskEmail(account.email), expiresAt: row.expires_at.toISOString() };
  }

  async reset(input: z.output<typeof resetPasswordSchema>, client: ClientInfo) {
    this.access.secret();
    await this.tokens.ensureReady();
    this.rate.hit([[RATE_RULES.tokenCheckPerIp, client.ip]]);
    await this.prisma.$transaction(async (tx) => {
      const { row, account } = await this.usable(tx, input.token, true);
      const problems = passwordProblems(input.password, account.email);
      if (problems.length) throw new AppError(422, 'VALIDATION_FAILED', problems[0], { password: problems });
      if (await verifyPassword(input.password, account.password_digest)) {
        throw new AppError(422, 'SAME_PASSWORD', 'Choose a password different from your current one.', { password: ['Choose a password different from your current one'] });
      }
      const digest = await hashPassword(input.password);
      await tx.$executeRaw`UPDATE accounts SET password_digest = ${digest}, password_source = 'user_set', updated_at = now() WHERE id = ${account.id}`;
      await this.tokens.markUsed(tx, row.id);
      await this.tokens.revokeOpen(tx, account.id, 'password_reset', 'password_changed');
      await this.tokens.revokeAllSessions(tx, account.id, 'password_reset');
    });
    return { message: 'Your password was changed. Sign in with your new password.' };
  }

  private async usable(db: Parameters<AuthTokensService['checkOneTime']>[0], token: string, lock: boolean) {
    const check = await this.tokens.checkOneTime(db, token, 'password_reset', lock);
    if (!check.row) throw invalid();
    if (check.problem === 'expired') throw new AppError(400, 'TOKEN_EXPIRED', 'This reset link has expired. Ask for a new one.');
    if (check.problem === 'used') throw new AppError(400, 'TOKEN_ALREADY_USED', 'This reset link was already used. Ask for a new one if needed.');
    if (check.problem) throw invalid();
    const account: AccountRow | null = await this.accounts.findById(db, check.row.account_id, lock);
    if (!account || !account.activated || passwordVersion(account.password_digest) !== check.row.password_version) throw invalid();
    if (this.accounts.isDisabled(account)) throw new AppError(403, 'ACCOUNT_DISABLED');
    return { row: check.row, account };
  }
}

const invalid = () => new AppError(400, 'TOKEN_INVALID', 'This reset link is no longer valid. Use the link in the latest email, or ask for a new one.');
