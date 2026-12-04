import { Inject, Injectable } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { AppError } from '../common/app-error';
import { JWT_AUDIENCE, JWT_ISSUER, TOKEN_POLICY } from './token-policy';

export interface AccessClaims {
  sub: string;
  typ: 'app_access';
  /** The session (refresh token family) this access token belongs to. */
  sid: string;
  /** Password fingerprint when issued. */
  pv: string;
}

/** Short-lived access tokens (JWT, HS256), signed with APP_JWT_SECRET (never the admin secret). */
@Injectable()
export class AccessTokenService {
  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  /** 503 when APP_JWT_SECRET is not set: sign-in features stay off until it is. */
  secret(): string {
    const secret = this.env.app.jwtSecret;
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'App sign-in is not configured on the server (APP_JWT_SECRET).');
    return secret;
  }

  issue(accountId: bigint, sessionId: string, pv: string): { token: string; expiresAt: Date } {
    const claims: AccessClaims = { sub: accountId.toString(), typ: 'app_access', sid: sessionId, pv };
    const token = jwt.sign(claims, this.secret(), {
      algorithm: 'HS256',
      expiresIn: TOKEN_POLICY.accessSeconds,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    return { token, expiresAt: new Date(Date.now() + TOKEN_POLICY.accessSeconds * 1000) };
  }

  /** The claims, or null if the token is invalid, expired or not an access token. */
  verify(token: string | undefined): AccessClaims | null {
    if (!token) return null;
    try {
      const claims = jwt.verify(token, this.secret(), { algorithms: ['HS256'], issuer: JWT_ISSUER, audience: JWT_AUDIENCE }) as Partial<AccessClaims>;
      if (claims.typ !== 'app_access' || !claims.sub || !claims.sid || !claims.pv || !/^\d+$/.test(claims.sub)) return null;
      return claims as AccessClaims;
    } catch (e) {
      if (e instanceof AppError) throw e;
      return null;
    }
  }
}
