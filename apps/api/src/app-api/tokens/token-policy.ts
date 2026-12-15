import { createHash, randomBytes } from 'crypto';

/**
 * Token lifetimes and rules of the app API (one place, documented in Swagger and the README).
 *
 * | Token                | Lifetime                                    | Rules |
 * | -------------------- | ------------------------------------------- | ----- |
 * | access (JWT)         | 15 minutes                                  | sent as Bearer; dies at once on logout, password change or session revocation |
 * | refresh, normal      | 24 hours from sign-in                       | rotates on every use; an old one reused after 30 s ends the session |
 * | refresh, Remember Me | 30 days after last use, at most 90 days     | same rotation and reuse rules |
 * | signup               | 30 minutes                                  | encrypted, holds the email and the password hash between the two sign-up screens |
 * | email verification   | 24 hours                                    | single use; only the newest link works; dies if the password changes |
 * | password reset       | 30 minutes                                  | single use; only the newest link works; resetting ends every session |
 * | email change         | 24 hours                                    | single use; only the newest link works; cancellable; dies if the password changes; confirming ends every session |
 */
export const TOKEN_POLICY = {
  accessSeconds: 15 * 60,
  refreshSessionSeconds: 24 * 60 * 60,
  refreshRememberIdleSeconds: 30 * 24 * 60 * 60,
  refreshRememberAbsoluteSeconds: 90 * 24 * 60 * 60,
  /** Two tabs refreshing at once: the second sees "rotated" instead of ending the session. */
  refreshReuseGraceSeconds: 30,
  signupSeconds: 30 * 60,
  emailVerificationSeconds: 24 * 60 * 60,
  passwordResetSeconds: 30 * 60,
  emailChangeSeconds: 24 * 60 * 60,
  /** Expired token rows are deleted this long after they expire. */
  keepExpiredSeconds: 30 * 24 * 60 * 60,
} as const;

export const JWT_ISSUER = 'tedix-api';
export const JWT_AUDIENCE = 'tedix-app';

export type TokenPurpose = 'refresh' | 'email_verification' | 'password_reset' | 'email_change';
/** Purposes of the one-time links (everything but refresh tokens). */
export type OneTimePurpose = Exclude<TokenPurpose, 'refresh'>;

/** 256 random bits, URL-safe. A prefix tells the token kinds apart in logs and support requests. */
export function randomToken(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Short fingerprint of the password hash: changes whenever the password changes (also when changed in Rails). */
export function passwordVersion(passwordDigest: string): string {
  return createHash('sha256').update(passwordDigest).digest('hex').slice(0, 32);
}

export const secondsFromNow = (seconds: number) => new Date(Date.now() + seconds * 1000);
