import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../../admin/auth/password';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { SessionService } from '../accounts/session.service';
import { AppError } from '../common/app-error';
import { AppPrincipal } from '../common/app-auth.guard';
import { ClientInfo } from '../common/client-info';
import { passwordProblems } from '../common/fields';
import { RateLimiterService } from '../common/rate-limiter.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { changePasswordSchema } from './account.schemas';
import { checkCurrentPassword } from './email-change.service';

/**
 * Change password (signed in): the current password, then the sign-up password rules. Every session ends (other
 * devices sign in again) and this device gets a new session at once; links sent before (reset, verification, email
 * change) stop working, and the account's email is told. Accounts created with Google that never set a password use
 * "Forgot password" instead.
 */
@Injectable()
export class PasswordChangeService {
  private readonly logger = new Logger('AppPasswordChange');

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly sessions: SessionService,
    private readonly mail: MailService,
    private readonly rate: RateLimiterService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async change(principal: AppPrincipal, input: z.output<typeof changePasswordSchema>, client: ClientInfo) {
    await this.tokens.ensureReady();
    const account = await this.accounts.findById(this.prisma, principal.accountId);
    if (!account) throw new AppError(401, 'SESSION_REVOKED');
    await checkCurrentPassword(this.rate, account, input.currentPassword, 'currentPassword');
    const problems = passwordProblems(input.password, account.email);
    if (problems.length) throw new AppError(422, 'VALIDATION_FAILED', problems[0], { password: problems });
    if (await verifyPassword(input.password, account.password_digest)) {
      throw new AppError(422, 'SAME_PASSWORD', 'Choose a password different from your current one.', { password: ['Choose a password different from your current one'] });
    }
    const digest = await hashPassword(input.password);
    const withEmailChange = await hasDbChange(this.prisma, 'accountEdit');

    const session = await this.prisma.$transaction(async (tx) => {
      const locked = await this.accounts.findById(tx, account.id, true);
      // Changed meanwhile (another device, a reset): this request was checked against the old password.
      if (!locked || locked.password_digest !== account.password_digest) throw new AppError(409, 'SESSION_REVOKED', 'Your password was just changed elsewhere: sign in again.');
      const [current] = await tx.$queryRaw<{ remember_me: boolean }[]>`
        SELECT remember_me FROM app_auth_tokens WHERE family_id = ${principal.sessionId}::uuid AND purpose = 'refresh' ORDER BY id DESC LIMIT 1`;
      await tx.$executeRaw`UPDATE accounts SET password_digest = ${digest}, password_source = 'user_set', updated_at = now() WHERE id = ${account.id}`;
      const purposes = withEmailChange ? (['password_reset', 'email_verification', 'email_change'] as const) : (['password_reset', 'email_verification'] as const);
      for (const purpose of purposes) await this.tokens.revokeOpen(tx, account.id, purpose, 'password_changed');
      await this.tokens.revokeAllSessions(tx, account.id, 'password_changed');
      const fresh = (await this.accounts.findById(tx, account.id))!;
      return this.sessions.start(tx, fresh, current?.remember_me ?? false, client);
    });

    const [p] = await this.prisma.$queryRaw<{ user_name: string | null }[]>`SELECT user_name FROM bx_block_profile_profiles WHERE account_id = ${account.id} ORDER BY id LIMIT 1`;
    const sent = await this.mail.sendTemplate(account.email, 'password-changed', { name: p?.user_name?.trim() || 'there', url: this.env.app.webUrl, validFor: '' });
    if (!sent) this.logger.warn(`Password change notice for account ${account.id} not sent`);
    return session;
  }
}
