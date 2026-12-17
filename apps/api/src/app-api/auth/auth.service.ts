import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { verifyPassword } from '../../admin/auth/password';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { LoginEffectsService } from '../accounts/login-effects.service';
import { SessionService } from '../accounts/session.service';
import { AppError } from '../common/app-error';
import { AppPrincipal } from '../common/app-auth.guard';
import { ClientInfo } from '../common/client-info';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { GuestService } from '../guest/guest.service';
import { loginSchema } from './auth.schemas';

/** bcrypt hash of a random string: compared when the email is unknown, so both cases take the same time. */
const DUMMY_HASH = '$2b$12$GPBgaJ6/RtJnK4UvU3UW/.pOIv/K6V2H4bkYyvB8jq9tevfmgGLhq';

/** Sign-in, refresh, logout and the current user. */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly access: AccessTokenService,
    private readonly sessions: SessionService,
    private readonly loginEffects: LoginEffectsService,
    private readonly rate: RateLimiterService,
    private readonly guest: GuestService,
  ) {}

  /**
   * Email + password. Wrong email and wrong password give the same answer. "Not verified" and
   * "disabled" are only told after the right password, so they don't reveal which emails exist.
   */
  async login(input: z.output<typeof loginSchema>, client: ClientInfo) {
    this.access.secret();
    await this.tokens.ensureReady();
    const pairKey = `${client.ip}|${input.email}`;
    this.rate.hit(
      [
        [RATE_RULES.loginPerIpEmail, pairKey],
        [RATE_RULES.loginPerIp, client.ip],
      ],
      'Too many sign-in attempts. Please wait and try again.',
    );
    const account = await this.accounts.findByEmail(this.prisma, input.email);
    if (!account) {
      await verifyPassword(input.password, DUMMY_HASH);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    if (account.password_source === 'social_auto') {
      await verifyPassword(input.password, DUMMY_HASH);
      throw new AppError(403, 'PASSWORD_LOGIN_NOT_AVAILABLE', 'This account signs in with Google. Use Google sign-in, or "Forgot password" to set a password.');
    }
    if (!(await verifyPassword(input.password, account.password_digest))) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    this.rate.reset(RATE_RULES.loginPerIpEmail, pairKey);
    if (!account.activated) throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email first: open the link we emailed you, or ask for a new one.');
    if (this.accounts.isDisabled(account)) throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is suspended. Contact support.');

    const session = await this.prisma.$transaction(async (tx) => {
      const locked = (await this.accounts.findById(tx, account.id, true))!;
      await this.loginEffects.apply(tx, locked);
      const fresh = (await this.accounts.findById(tx, account.id))!;
      return this.sessions.start(tx, fresh, input.rememberMe, client);
    });
    // Guest Flow: logging in to an existing account gives the guest up (after the login, never part of it; nothing moves).
    await this.guest.discardAfterLogin(input.guestToken, account.id);
    return session;
  }

  async refresh(refreshToken: string, client: ClientInfo) {
    this.rate.hit([[RATE_RULES.refreshPerIp, client.ip]]);
    return this.sessions.refresh(refreshToken, client);
  }

  /** Ends the session of this refresh token. Answers the same for unknown tokens (nothing to end). */
  async logout(refreshToken: string) {
    await this.tokens.ensureReady();
    await this.tokens.revokeByToken(refreshToken, 'logout');
  }

  /** Ends every session of the signed-in user (all devices). */
  async logoutAll(principal: AppPrincipal) {
    await this.tokens.revokeAllSessions(this.prisma, principal.accountId, 'logout_all');
  }

  async me(principal: AppPrincipal) {
    const user = await this.accounts.userSummary(this.prisma, principal.accountId);
    if (!user) throw new AppError(401, 'SESSION_REVOKED');
    return user;
  }
}
