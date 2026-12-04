import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { AccessTokenService } from './access-token.service';
import { TOKEN_POLICY } from './token-policy';

export interface SignupPayload {
  email: string;
  /** bcrypt hash of the password chosen on screen 1 (the password itself never leaves the server). */
  passwordHash: string;
}

const PREFIX = 'st_';

/**
 * Carries the first sign-up screen to the second without creating an account and without the app
 * keeping the password: AES-256-GCM encrypted and authenticated, valid 30 minutes. The key is derived
 * from APP_JWT_SECRET, so the app can't read or change it.
 */
@Injectable()
export class SignupTokenService {
  private key: Buffer | null = null;

  constructor(private readonly access: AccessTokenService) {}

  issue(payload: SignupPayload): { token: string; expiresAt: Date } {
    const expiresAt = new Date(Date.now() + TOKEN_POLICY.signupSeconds * 1000);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.cipherKey(), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify({ v: 1, e: payload.email, h: payload.passwordHash, x: expiresAt.getTime() }), 'utf8'), cipher.final()]);
    return { token: PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url'), expiresAt };
  }

  /** The payload, or null when the token is invalid, changed or expired. */
  read(token: unknown): SignupPayload | null {
    if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 2000) return null;
    try {
      const raw = Buffer.from(token.slice(PREFIX.length), 'base64url');
      if (raw.length < 29) return null;
      const decipher = createDecipheriv('aes-256-gcm', this.cipherKey(), raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      const data = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
      if (data?.v !== 1 || typeof data.e !== 'string' || typeof data.h !== 'string' || typeof data.x !== 'number') return null;
      if (data.x < Date.now()) return null;
      return { email: data.e, passwordHash: data.h };
    } catch {
      return null;
    }
  }

  private cipherKey(): Buffer {
    this.key ??= Buffer.from(hkdfSync('sha256', this.access.secret(), 'tedix-app-api', 'signup-token-v1', 32));
    return this.key;
  }
}
