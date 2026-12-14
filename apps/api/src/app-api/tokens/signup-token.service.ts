import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { AccessTokenService } from './access-token.service';
import { TOKEN_POLICY } from './token-policy';

export interface SignupPayload {
  email: string;
  /** bcrypt hash of the password chosen on screen 1 (the password itself never leaves the server). */
  passwordHash: string;
}

/** Google sign-up: the Google account (already checked) between "Sign in with Google" and the profile screen. */
export interface GoogleSignupPayload {
  email: string;
  googleId: string;
}

const PREFIX = 'st_';
const GOOGLE_PREFIX = 'sg_';

/**
 * Carries the first sign-up screen to the second without creating an account and without the app
 * keeping the password: AES-256-GCM encrypted and authenticated, valid 30 minutes. The key is derived
 * from APP_JWT_SECRET, so the app can't read or change it.
 */
@Injectable()
export class SignupTokenService {
  private key: Buffer | null = null;
  private gKey: Buffer | null = null;

  constructor(private readonly access: AccessTokenService) {}

  issue(payload: SignupPayload): { token: string; expiresAt: Date } {
    return this.seal({ v: 1, e: payload.email, h: payload.passwordHash }, PREFIX, this.cipherKey());
  }

  /** The payload, or null when the token is invalid, changed or expired. */
  read(token: unknown): SignupPayload | null {
    const data = this.open(token, PREFIX, this.cipherKey());
    if (data?.v !== 1 || typeof data.e !== 'string' || typeof data.h !== 'string') return null;
    return { email: data.e, passwordHash: data.h };
  }

  /** A Google sign-up token: same lifetime and encryption, its own key and prefix (never mixed with `st_`). */
  issueGoogle(payload: GoogleSignupPayload): { token: string; expiresAt: Date } {
    return this.seal({ v: 1, e: payload.email, g: payload.googleId }, GOOGLE_PREFIX, this.googleKey());
  }

  readGoogle(token: unknown): GoogleSignupPayload | null {
    const data = this.open(token, GOOGLE_PREFIX, this.googleKey());
    if (data?.v !== 1 || typeof data.e !== 'string' || typeof data.g !== 'string') return null;
    return { email: data.e, googleId: data.g };
  }

  private seal(data: Record<string, unknown>, prefix: string, key: Buffer): { token: string; expiresAt: Date } {
    const expiresAt = new Date(Date.now() + TOKEN_POLICY.signupSeconds * 1000);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify({ ...data, x: expiresAt.getTime() }), 'utf8'), cipher.final()]);
    return { token: prefix + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url'), expiresAt };
  }

  /** The decrypted data, or null when the token is not ours, was changed or has expired. */
  private open(token: unknown, prefix: string, key: Buffer): Record<string, unknown> | null {
    if (typeof token !== 'string' || !token.startsWith(prefix) || token.length > 2000) return null;
    try {
      const raw = Buffer.from(token.slice(prefix.length), 'base64url');
      if (raw.length < 29) return null;
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      const data = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
      if (typeof data?.x !== 'number' || data.x < Date.now()) return null;
      return data;
    } catch {
      return null;
    }
  }

  private cipherKey(): Buffer {
    this.key ??= Buffer.from(hkdfSync('sha256', this.access.secret(), 'tedix-app-api', 'signup-token-v1', 32));
    return this.key;
  }

  private googleKey(): Buffer {
    this.gKey ??= Buffer.from(hkdfSync('sha256', this.access.secret(), 'tedix-app-api', 'google-signup-token-v1', 32));
    return this.gKey;
  }
}
