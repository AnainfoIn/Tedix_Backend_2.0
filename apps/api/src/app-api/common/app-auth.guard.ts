import { CanActivate, createParamDecorator, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { passwordVersion } from '../tokens/token-policy';
import { clockOf, GuestAccountsRepository } from '../guest/guest-accounts.repository';
import { guestCallOutcome, remainingOf } from '../guest/guest.rules';
import { GUEST_ACCESS, GuestAccessOptions } from './guest-access';
import { AppError } from './app-error';

export interface AppPrincipal {
  accountId: bigint;
  sessionId: string;
  /** A guest (3 minutes without an account, app-api/guest). */
  guest?: boolean;
}

/**
 * App routes that need a signed-in user: `Authorization: Bearer <accessToken>`.
 * Besides the token signature and expiry, it checks on every request that the account still exists,
 * is verified and not suspended, that the password hasn't changed and that the session wasn't ended,
 * so logout and password resets take effect at once.
 * Guests (app-api/guest: an account that is not verified, with a live guest row) only reach routes marked @GuestAccess
 * (else 403 ACCOUNT_REQUIRED); there, reads always, writes while their 3 minutes run (a write before they started starts
 * them), pause always, then 403 GUEST_WINDOW_ENDED. Every guest answer carries X-Guest-Remaining-Seconds.
 */
@Injectable()
export class AppAuthGuard implements CanActivate {
  constructor(
    private readonly access: AccessTokenService,
    private readonly tokens: AuthTokensService,
    private readonly accounts: AccountsRepository,
    private readonly prisma: PrismaService,
    private readonly guests: GuestAccountsRepository,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { appPrincipal?: AppPrincipal }>();
    const header = String(req.headers.authorization ?? '');
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    const claims = this.access.verify(token);
    if (!claims) throw new AppError(401, 'ACCESS_TOKEN_INVALID');
    const account = await this.accounts.findById(this.prisma, BigInt(claims.sub));
    if (!account || passwordVersion(account.password_digest) !== claims.pv) throw new AppError(401, 'SESSION_REVOKED');
    const guest = account.activated ? null : await this.guests.live(this.prisma, account.id);
    if (!account.activated && !guest) throw new AppError(401, 'SESSION_REVOKED');
    if (this.accounts.isDisabled(account)) throw new AppError(403, 'ACCOUNT_DISABLED');
    if (!(await this.tokens.sessionActive(claims.sid))) throw new AppError(401, 'SESSION_REVOKED');
    if (guest) {
      const access = this.reflector.getAllAndOverride<GuestAccessOptions | undefined>(GUEST_ACCESS, [context.getHandler(), context.getClass()]);
      if (!access) throw new AppError(403, 'ACCOUNT_REQUIRED', 'Create a free account or log in to use this.');
      let clock = clockOf(guest);
      const outcome = guestCallOutcome(clock, req.method, access);
      if (outcome === 'start-window') {
        await this.guests.startWindow(this.prisma, account.id);
        clock = clockOf((await this.guests.live(this.prisma, account.id)) ?? guest);
      } else if (outcome === 'ended') {
        throw new AppError(403, 'GUEST_WINDOW_ENDED', 'The 3 minutes are over: create a free account or log in to continue. Your progress is kept.');
      }
      context.switchToHttp().getResponse<Response>().setHeader('X-Guest-Remaining-Seconds', String(remainingOf(clock)));
    }
    req.appPrincipal = { accountId: account.id, sessionId: claims.sid, guest: !!guest };
    return true;
  }
}

export const CurrentPrincipal = createParamDecorator((_data: unknown, ctx: ExecutionContext): AppPrincipal => {
  const principal = ctx.switchToHttp().getRequest<{ appPrincipal?: AppPrincipal }>().appPrincipal;
  if (!principal) throw new AppError(401, 'UNAUTHORIZED');
  return principal;
});
