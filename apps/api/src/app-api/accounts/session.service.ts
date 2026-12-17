import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { ClientInfo } from '../common/client-info';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { passwordVersion } from '../tokens/token-policy';
import { GuestAccountsRepository } from '../guest/guest-accounts.repository';
import { AccountRow, AccountsRepository } from './accounts.repository';

type Db = Prisma.TransactionClient | PrismaService;

/** Builds the session answer of login, email verification and refresh. */
@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly access: AccessTokenService,
    private readonly guests: GuestAccountsRepository,
  ) {}

  /** A new session (refresh token family) for the account. */
  async start(db: Db, account: AccountRow, rememberMe: boolean, client: ClientInfo) {
    const session = await this.tokens.createSession(db, account.id, account.password_digest, rememberMe, client);
    return this.answer(db, account, session.familyId, session.refreshToken, session.refreshTokenExpiresAt, rememberMe);
  }

  async answer(db: Db, account: AccountRow, familyId: string, refreshToken: string, refreshTokenExpiresAt: Date, rememberMe: boolean) {
    const access = this.access.issue(account.id, familyId, passwordVersion(account.password_digest));
    const user = await this.accounts.userSummary(db, account.id);
    if (!user) throw new AppError(401, 'SESSION_REVOKED');
    return {
      tokenType: 'Bearer' as const,
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshToken,
      refreshTokenExpiresAt: refreshTokenExpiresAt.toISOString(),
      rememberMe,
      user,
    };
  }

  /**
   * POST /auth/refresh: rotates the refresh token and issues a new access token. A guest's session works while the guest is
   * live (app-api/guest); once it was registered, given up or deleted, its tokens no longer work.
   */
  async refresh(refreshToken: unknown, client: ClientInfo) {
    this.access.secret();
    await this.tokens.ensureReady();
    const rotated = await this.tokens.rotate(
      refreshToken,
      async (accountId) => {
        const account = await this.accounts.findById(this.prisma, accountId);
        if (!account || this.accounts.isDisabled(account)) return null;
        if (account.activated) return account.password_digest;
        return (await this.guests.live(this.prisma, account.id)) ? account.password_digest : null;
      },
      client,
    );
    const account = await this.accounts.findById(this.prisma, rotated.accountId);
    if (!account) throw new AppError(401, 'SESSION_REVOKED');
    return this.answer(this.prisma, account, rotated.familyId, rotated.refreshToken, rotated.refreshTokenExpiresAt, rotated.rememberMe);
  }
}
