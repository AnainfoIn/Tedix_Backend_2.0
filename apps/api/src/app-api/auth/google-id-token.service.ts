import { Inject, Injectable, Logger } from '@nestjs/common';
import { createPublicKey, KeyObject } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { AppError } from '../common/app-error';

/** What a checked Google ID token tells about the user. */
export interface GoogleIdentity {
  /** Google's stable user id (`sub`): what an account is linked by, never the email. */
  googleId: string;
  /** Lower-case email; Google has verified it (`email_verified`). */
  email: string;
  /**
   * Google is authoritative for the email: a Gmail address, or a Google Workspace account (`hd`).
   * Only then may the sign-in be linked to an existing account by email (Google's guidance).
   */
  emailAuthoritative: boolean;
  givenName: string | null;
  familyName: string | null;
}

/** Google's signing keys (JWKS), cached as long as Google's Cache-Control allows. */
@Injectable()
export class GoogleKeysService {
  static readonly CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
  private readonly logger = new Logger('GoogleKeys');
  private keys = new Map<string, KeyObject>();
  private expiresAt = 0;
  private lastFetch = 0;
  private pending: Promise<void> | null = null;

  /** The key for `kid`, or null when Google has no such key. Throws 503 GOOGLE_UNAVAILABLE when Google can't be reached. */
  async key(kid: string): Promise<KeyObject | null> {
    const now = Date.now();
    // Refresh when the cache expired, or for an unknown key id (Google rotates keys), at most once a minute.
    if (now >= this.expiresAt || (!this.keys.has(kid) && now - this.lastFetch > 60_000)) await this.refresh();
    return this.keys.get(kid) ?? null;
  }

  private async refresh(): Promise<void> {
    this.pending ??= this.fetchKeys().finally(() => (this.pending = null));
    await this.pending;
  }

  private async fetchKeys(): Promise<void> {
    this.lastFetch = Date.now();
    let body: { keys?: Array<Record<string, unknown>> };
    let cacheControl: string | null;
    try {
      const res = await fetch(GoogleKeysService.CERTS_URL, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      cacheControl = res.headers.get('cache-control');
      body = (await res.json()) as typeof body;
    } catch (e) {
      this.logger.warn(`Google keys could not be fetched: ${(e as Error).message}`);
      // Keep using the keys we have (if any) for a little longer.
      if (this.keys.size) return;
      throw new AppError(503, 'GOOGLE_UNAVAILABLE', 'Google sign-in is not available right now. Please try again.');
    }
    const keys = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) {
      if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      try {
        keys.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
      } catch {
        // skip a malformed key
      }
    }
    if (!keys.size) {
      if (this.keys.size) return;
      throw new AppError(503, 'GOOGLE_UNAVAILABLE', 'Google sign-in is not available right now. Please try again.');
    }
    const maxAge = Number(/max-age=(\d+)/.exec(cacheControl ?? '')?.[1] ?? 3600);
    this.keys = keys;
    this.expiresAt = Date.now() + Math.min(Math.max(maxAge, 60), 24 * 3600) * 1000;
  }
}

const ISSUERS: [string, ...string[]] = ['accounts.google.com', 'https://accounts.google.com'];
const invalid = () => new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Google sign-in failed. Please try again.');

/**
 * Checks a Google ID token (the `credential` of Google Identity Services on the web) without any
 * Google library: RS256 signature with Google's published keys, issuer, audience = our Web client ID
 * (GOOGLE_CLIENT_ID), expiry, and a verified email. Nothing else in the token is trusted.
 */
@Injectable()
export class GoogleIdTokenService {
  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly keys: GoogleKeysService,
  ) {}

  /** 503 when GOOGLE_CLIENT_ID is not set. */
  clientId(): string {
    const id = this.env.app.googleClientId;
    if (!id) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Google sign-in is not configured on the server (GOOGLE_CLIENT_ID).');
    return id;
  }

  async verify(idToken: string): Promise<GoogleIdentity> {
    const audience = this.clientId();
    if (typeof idToken !== 'string' || idToken.length > 4096) throw invalid();
    const decoded = jwt.decode(idToken, { complete: true });
    const kid = decoded?.header?.kid;
    if (!decoded || decoded.header.alg !== 'RS256' || typeof kid !== 'string') throw invalid();
    const key = await this.keys.key(kid);
    if (!key) throw invalid();

    let claims: jwt.JwtPayload;
    try {
      claims = jwt.verify(idToken, key, { algorithms: ['RS256'], audience, issuer: ISSUERS, clockTolerance: 60 }) as jwt.JwtPayload;
    } catch {
      throw invalid();
    }
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    if (typeof claims.sub !== 'string' || !claims.sub || !email || email.length > 254) throw invalid();
    if (claims.email_verified !== true && claims.email_verified !== 'true') {
      throw new AppError(403, 'GOOGLE_EMAIL_NOT_VERIFIED', 'This Google account has no verified email address. Verify it with Google, or sign up with email.');
    }
    const domain = email.split('@')[1] ?? '';
    const hostedDomain = typeof claims.hd === 'string' ? claims.hd.toLowerCase() : null;
    return {
      googleId: claims.sub,
      email,
      emailAuthoritative: domain === 'gmail.com' || domain === 'googlemail.com' || (hostedDomain !== null && hostedDomain === domain),
      givenName: name(claims.given_name),
      familyName: name(claims.family_name),
    };
  }
}

/** A name from Google, trimmed to what the profile accepts (or null). */
function name(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().slice(0, 50);
  return v || null;
}
