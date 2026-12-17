import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { ClientInfo } from '../common/client-info';
import { hashToken, OneTimePurpose, passwordVersion, randomToken, secondsFromNow, TOKEN_POLICY, TokenPurpose } from './token-policy';

type Db = Prisma.TransactionClient | PrismaService;

interface TokenRow {
  id: bigint;
  account_id: bigint;
  purpose: TokenPurpose;
  family_id: string | null;
  remember_me: boolean;
  password_version: string;
  expires_at: Date;
  absolute_expires_at: Date | null;
  used_at: Date | null;
  revoked_at: Date | null;
  revoked_reason: string | null;
  /** Email change links only (db/changes/015). */
  new_email?: string | null;
}

export type OneTimeProblem = 'invalid' | 'expired' | 'used' | 'superseded' | 'password_changed';

const PREFIX: Record<TokenPurpose, string> = { refresh: 'rt', email_verification: 'ev', password_reset: 'pr', email_change: 'ec' };

const LIFETIME: Record<OneTimePurpose, number> = {
  email_verification: TOKEN_POLICY.emailVerificationSeconds,
  password_reset: TOKEN_POLICY.passwordResetSeconds,
  email_change: TOKEN_POLICY.emailChangeSeconds,
};

/**
 * Tokens stored in app_auth_tokens (db/changes/006), always as a SHA-256 hash:
 * - one-time links (email verification, password reset, email change): only the newest one works, single use;
 * - refresh tokens: one "family" per sign-in, rotated on every use, with reuse detection.
 */
@Injectable()
export class AuthTokensService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('AppAuthTokens');
  private cleanup?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    this.cleanup = setInterval(() => void this.deleteExpired().catch(() => undefined), 6 * 60 * 60 * 1000);
    this.cleanup.unref?.();
  }

  onModuleDestroy() {
    if (this.cleanup) clearInterval(this.cleanup);
  }

  /** 503 until db/changes/006 is applied. */
  async ensureReady(): Promise<void> {
    if (!(await hasDbChange(this.prisma, 'appAuthTokens'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'App sign-in needs database change 006 (app_auth_tokens).');
    }
  }

  // ------------------------------------------------------------------ one-time links

  /**
   * A new link token; earlier unused ones of the same purpose stop working. `newEmail`: the target address of
   * an email change link (needs db/changes/015). `expiresAt`: an earlier end than the purpose's lifetime (a guest's
   * verification link ends with the guest's deadline); never a later one.
   */
  async issueOneTime(db: Db, accountId: bigint, purpose: OneTimePurpose, passwordDigest: string, client: ClientInfo, newEmail?: string, expiresAt?: Date) {
    await this.revokeOpen(db, accountId, purpose, 'superseded');
    const token = randomToken(PREFIX[purpose]);
    const lifetime = secondsFromNow(LIFETIME[purpose]);
    expiresAt = expiresAt && expiresAt.getTime() < lifetime.getTime() ? expiresAt : lifetime;
    if (purpose === 'email_change') {
      await db.$executeRaw`
        INSERT INTO app_auth_tokens (account_id, purpose, token_hash, password_version, expires_at, created_ip, user_agent, new_email)
        VALUES (${accountId}, ${purpose}, ${hashToken(token)}, ${passwordVersion(passwordDigest)}, ${expiresAt}, ${client.ip}, ${client.userAgent}, ${newEmail})`;
    } else {
      await db.$executeRaw`
        INSERT INTO app_auth_tokens (account_id, purpose, token_hash, password_version, expires_at, created_ip, user_agent)
        VALUES (${accountId}, ${purpose}, ${hashToken(token)}, ${passwordVersion(passwordDigest)}, ${expiresAt}, ${client.ip}, ${client.userAgent})`;
    }
    return { token, expiresAt };
  }

  /**
   * Looks up a link token without using it. `problem` says why it can't be used;
   * `passwordDigest` is the account's current hash, to detect a password changed since.
   */
  async checkOneTime(db: Db, token: unknown, purpose: OneTimePurpose, lock = false) {
    if (typeof token !== 'string' || !token.startsWith(`${PREFIX[purpose]}_`) || token.length > 200) {
      return { row: null, problem: 'invalid' as OneTimeProblem };
    }
    const hash = hashToken(token);
    const rows = lock
      ? await db.$queryRaw<TokenRow[]>`SELECT * FROM app_auth_tokens WHERE token_hash = ${hash} AND purpose = ${purpose} FOR UPDATE`
      : await db.$queryRaw<TokenRow[]>`SELECT * FROM app_auth_tokens WHERE token_hash = ${hash} AND purpose = ${purpose}`;
    const row = rows[0];
    if (!row) return { row: null, problem: 'invalid' as OneTimeProblem };
    const problem: OneTimeProblem | null = row.used_at
      ? 'used'
      : row.revoked_at
        ? row.revoked_reason === 'password_changed' ? 'password_changed' : 'superseded'
        : row.expires_at.getTime() <= Date.now()
          ? 'expired'
          : null;
    return { row, problem };
  }

  async markUsed(db: Db, id: bigint) {
    await db.$executeRaw`UPDATE app_auth_tokens SET used_at = now() WHERE id = ${id}`;
  }

  async revokeOpen(db: Db, accountId: bigint, purpose: TokenPurpose, reason: string) {
    await db.$executeRaw`
      UPDATE app_auth_tokens SET revoked_at = now(), revoked_reason = ${reason}
      WHERE account_id = ${accountId} AND purpose = ${purpose} AND used_at IS NULL AND revoked_at IS NULL`;
  }

  // ------------------------------------------------------------------ sessions (refresh tokens)

  /** Starts a session: a new refresh token family. */
  async createSession(db: Db, accountId: bigint, passwordDigest: string, rememberMe: boolean, client: ClientInfo) {
    const familyId = randomUUID();
    const absolute = secondsFromNow(rememberMe ? TOKEN_POLICY.refreshRememberAbsoluteSeconds : TOKEN_POLICY.refreshSessionSeconds);
    const expiresAt = rememberMe ? secondsFromNow(TOKEN_POLICY.refreshRememberIdleSeconds) : absolute;
    const token = randomToken(PREFIX.refresh);
    await db.$executeRaw`
      INSERT INTO app_auth_tokens (account_id, purpose, token_hash, family_id, remember_me, password_version, expires_at, absolute_expires_at, created_ip, user_agent)
      VALUES (${accountId}, 'refresh', ${hashToken(token)}, ${familyId}::uuid, ${rememberMe}, ${passwordVersion(passwordDigest)}, ${expiresAt}, ${absolute}, ${client.ip}, ${client.userAgent})`;
    return { familyId, refreshToken: token, refreshTokenExpiresAt: expiresAt };
  }

  /**
   * Exchanges a refresh token for a new one in the same session. The old one is marked used.
   * Reusing an old token more than 30 s after it was replaced ends the whole session (it may have
   * been stolen); within 30 s (two tabs at once) it answers REFRESH_TOKEN_ROTATED instead.
   */
  async rotate(token: unknown, currentDigest: (accountId: bigint) => Promise<string | null>, client: ClientInfo) {
    if (typeof token !== 'string' || !token.startsWith('rt_') || token.length > 200) throw invalidRefresh();
    const hash = hashToken(token);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<TokenRow[]>`SELECT * FROM app_auth_tokens WHERE token_hash = ${hash} AND purpose = 'refresh' FOR UPDATE`;
      if (!row || row.revoked_at) return { error: invalidRefresh() };
      const now = Date.now();
      if (row.used_at) {
        if (now - row.used_at.getTime() <= TOKEN_POLICY.refreshReuseGraceSeconds * 1000) {
          return { error: new AppError(409, 'REFRESH_TOKEN_ROTATED') };
        }
        await this.revokeFamily(tx, row.family_id!, 'reuse_detected');
        this.logger.warn(`Refresh token reuse: session ${row.family_id} of account ${row.account_id} ended`);
        return { error: new AppError(401, 'REFRESH_TOKEN_REUSED') };
      }
      if (row.expires_at.getTime() <= now || (row.absolute_expires_at && row.absolute_expires_at.getTime() <= now)) return { error: invalidRefresh() };
      const digest = await currentDigest(row.account_id);
      if (!digest || passwordVersion(digest) !== row.password_version) {
        await this.revokeFamily(tx, row.family_id!, digest ? 'password_changed' : 'account_unavailable');
        return { error: new AppError(401, 'SESSION_REVOKED') };
      }
      const next = randomToken(PREFIX.refresh);
      const idle = secondsFromNow(TOKEN_POLICY.refreshRememberIdleSeconds);
      const absolute = row.absolute_expires_at ?? row.expires_at;
      const expiresAt = row.remember_me ? new Date(Math.min(idle.getTime(), absolute.getTime())) : absolute;
      const [inserted] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO app_auth_tokens (account_id, purpose, token_hash, family_id, remember_me, password_version, expires_at, absolute_expires_at, created_ip, user_agent)
        VALUES (${row.account_id}, 'refresh', ${hashToken(next)}, ${row.family_id}::uuid, ${row.remember_me}, ${row.password_version}, ${expiresAt}, ${absolute}, ${client.ip}, ${client.userAgent})
        RETURNING id`;
      await tx.$executeRaw`UPDATE app_auth_tokens SET used_at = now(), replaced_by_id = ${inserted.id} WHERE id = ${row.id}`;
      return { accountId: row.account_id, familyId: row.family_id!, rememberMe: row.remember_me, refreshToken: next, refreshTokenExpiresAt: expiresAt };
    });
    if ('error' in outcome) throw outcome.error;
    return outcome;
  }

  /** Ends a session (logout). Returns false when the token is unknown. */
  async revokeByToken(token: unknown, reason: string): Promise<boolean> {
    if (typeof token !== 'string' || !token.startsWith('rt_') || token.length > 200) return false;
    const [row] = await this.prisma.$queryRaw<{ family_id: string }[]>`SELECT family_id FROM app_auth_tokens WHERE token_hash = ${hashToken(token)} AND purpose = 'refresh'`;
    if (!row) return false;
    await this.revokeFamily(this.prisma, row.family_id, reason);
    return true;
  }

  async revokeFamily(db: Db, familyId: string, reason: string) {
    await db.$executeRaw`
      UPDATE app_auth_tokens SET revoked_at = now(), revoked_reason = ${reason}
      WHERE family_id = ${familyId}::uuid AND revoked_at IS NULL`;
  }

  /** Ends every session of an account (password reset, "sign out everywhere"). */
  async revokeAllSessions(db: Db, accountId: bigint, reason: string) {
    await db.$executeRaw`
      UPDATE app_auth_tokens SET revoked_at = now(), revoked_reason = ${reason}
      WHERE account_id = ${accountId} AND purpose = 'refresh' AND revoked_at IS NULL`;
  }

  /**
   * True while the session's newest refresh token is still usable: logout, revocation or the session
   * expiring ends its access tokens at once.
   */
  async sessionActive(familyId: string): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(familyId)) return false;
    const [row] = await this.prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM app_auth_tokens
        WHERE family_id = ${familyId}::uuid AND purpose = 'refresh' AND revoked_at IS NULL AND used_at IS NULL
          AND expires_at > now() AND (absolute_expires_at IS NULL OR absolute_expires_at > now())
      ) AS ok`;
    return !!row?.ok;
  }

  async deleteExpired(): Promise<number> {
    if (!(await hasDbChange(this.prisma, 'appAuthTokens'))) return 0;
    const cutoff = new Date(Date.now() - TOKEN_POLICY.keepExpiredSeconds * 1000);
    return this.prisma.$executeRaw`
      DELETE FROM app_auth_tokens WHERE COALESCE(absolute_expires_at, expires_at) < ${cutoff}`;
  }
}

const invalidRefresh = () => new AppError(401, 'REFRESH_TOKEN_INVALID');
