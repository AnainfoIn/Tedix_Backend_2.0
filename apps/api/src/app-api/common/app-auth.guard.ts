import { CanActivate, createParamDecorator, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { passwordVersion } from '../tokens/token-policy';
import { AppError } from './app-error';

export interface AppPrincipal {
  accountId: bigint;
  sessionId: string;
}

/**
 * App routes that need a signed-in user: `Authorization: Bearer <accessToken>`.
 * Besides the token signature and expiry, it checks on every request that the account still exists,
 * is verified and not suspended, that the password hasn't changed and that the session wasn't ended,
 * so logout and password resets take effect at once.
 */
@Injectable()
export class AppAuthGuard implements CanActivate {
  constructor(
    private readonly access: AccessTokenService,
    private readonly tokens: AuthTokensService,
    private readonly accounts: AccountsRepository,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { appPrincipal?: AppPrincipal }>();
    const header = String(req.headers.authorization ?? '');
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    const claims = this.access.verify(token);
    if (!claims) throw new AppError(401, 'ACCESS_TOKEN_INVALID');
    const account = await this.accounts.findById(this.prisma, BigInt(claims.sub));
    if (!account || !account.activated || passwordVersion(account.password_digest) !== claims.pv) throw new AppError(401, 'SESSION_REVOKED');
    if (this.accounts.isDisabled(account)) throw new AppError(403, 'ACCOUNT_DISABLED');
    if (!(await this.tokens.sessionActive(claims.sid))) throw new AppError(401, 'SESSION_REVOKED');
    req.appPrincipal = { accountId: account.id, sessionId: claims.sid };
    return true;
  }
}

export const CurrentPrincipal = createParamDecorator((_data: unknown, ctx: ExecutionContext): AppPrincipal => {
  const principal = ctx.switchToHttp().getRequest<{ appPrincipal?: AppPrincipal }>().appPrincipal;
  if (!principal) throw new AppError(401, 'UNAUTHORIZED');
  return principal;
});
