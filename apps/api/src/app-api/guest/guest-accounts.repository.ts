import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { hashToken } from '../tokens/token-policy';
import { GUEST_GRACE_SECONDS, GUEST_WINDOW_SECONDS, GuestClock } from './guest.rules';

type Db = Prisma.TransactionClient | PrismaService;

export interface GuestRow {
  account_id: bigint;
  device_id_hash: string | null;
  created_at: Date;
  window_started_at: Date | null;
  window_ends_at: Date | null;
  delete_after: Date | null;
  conversion_started_at: Date | null;
  converted_at: Date | null;
  conversion: string | null;
  cleanup_blocked_at: Date | null;
  /** By the database clock: seconds left of the 3 minutes (null before they start) and before the deletion. */
  window_left: number | null;
  delete_left: number | null;
}

const COLUMNS = Prisma.sql`g.account_id, g.device_id_hash, g.created_at, g.window_started_at, g.window_ends_at, g.delete_after,
  g.conversion_started_at, g.converted_at, g.conversion, g.cleanup_blocked_at,
  CEIL(EXTRACT(EPOCH FROM (g.window_ends_at - now())))::int AS window_left,
  CEIL(EXTRACT(EPOCH FROM (g.delete_after - now())))::int AS delete_left`;
/** A guest that can still be used: not registered, no sign-up in progress, not blocked, before its deadline. */
const LIVE = Prisma.sql`g.converted_at IS NULL AND g.conversion_started_at IS NULL AND g.cleanup_blocked_at IS NULL AND g.delete_after > now()`;

export const clockOf = (g: GuestRow): GuestClock => ({ windowStarted: !!g.window_started_at, windowLeft: g.window_left, deleteLeft: g.delete_left ?? 0 });

/**
 * The guest rows (app_guest_accounts, db/changes/019) every part of the app API reads: the guard, refresh, sign-up and
 * verification. No other dependencies, so they all can use it. Lock order everywhere: the guest row, then the account row
 * (the cleanup takes both with SKIP LOCKED, so it never waits and never deadlocks).
 */
@Injectable()
export class GuestAccountsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Whether change 019 is applied (the guest flow is off until it is). */
  ready(): Promise<boolean> {
    return hasDbChange(this.prisma, 'guestFlow');
  }

  /** The account's guest row, whatever its state; null for a normal account (or before change 019). */
  async byAccount(db: Db, accountId: bigint, lock = false): Promise<GuestRow | null> {
    if (!(await this.ready())) return null;
    const rows = lock
      ? await db.$queryRaw<GuestRow[]>`SELECT ${COLUMNS} FROM app_guest_accounts g WHERE g.account_id = ${accountId} FOR UPDATE`
      : await db.$queryRaw<GuestRow[]>`SELECT ${COLUMNS} FROM app_guest_accounts g WHERE g.account_id = ${accountId}`;
    return rows[0] ?? null;
  }

  /** The account's guest row while the guest can be used (see LIVE); null otherwise. */
  async live(db: Db, accountId: bigint, lock = false): Promise<GuestRow | null> {
    const g = await this.byAccount(db, accountId, lock);
    return g && !g.converted_at && !g.conversion_started_at && !g.cleanup_blocked_at && (g.delete_left ?? 0) > 0 ? g : null;
  }

  /** This device's live guest (the caller holds the device lock). */
  async liveForDevice(db: Db, deviceHash: string): Promise<GuestRow | null> {
    const [row] = await db.$queryRaw<GuestRow[]>`SELECT ${COLUMNS} FROM app_guest_accounts g WHERE g.device_id_hash = ${deviceHash} AND ${LIVE} FOR UPDATE`;
    return row ?? null;
  }

  /**
   * The device's guests that are no longer live (past their deadline, waiting for the cleanup) let go of the device, so it
   * can get a new guest (the caller holds the device lock and found no live guest).
   */
  async releaseDevice(db: Db, deviceHash: string): Promise<void> {
    await db.$executeRaw`UPDATE app_guest_accounts SET device_id_hash = NULL WHERE device_id_hash = ${deviceHash}`;
  }

  /**
   * The live guest a `guestToken` (the guest session's refresh token) belongs to: its session not revoked, the guest live.
   * null for anything else (unknown, revoked, a normal account's token, a registered or deleted guest).
   */
  async fromToken(db: Db, token: unknown): Promise<bigint | null> {
    if (typeof token !== 'string' || !token.startsWith('rt_') || token.length > 200 || !(await this.ready())) return null;
    const [row] = await db.$queryRaw<{ account_id: bigint }[]>`
      SELECT t.account_id FROM app_auth_tokens t JOIN app_guest_accounts g ON g.account_id = t.account_id
      WHERE t.token_hash = ${hashToken(token)} AND t.purpose = 'refresh' AND t.revoked_at IS NULL AND ${LIVE}`;
    return row?.account_id ?? null;
  }

  /** Starts the 3 minutes (once: a later call changes nothing) and moves the deadline to their end + the grace. */
  async startWindow(db: Db, accountId: bigint): Promise<void> {
    await db.$executeRaw`
      UPDATE app_guest_accounts SET window_started_at = now(), window_ends_at = now() + make_interval(secs => ${GUEST_WINDOW_SECONDS}),
        delete_after = now() + make_interval(secs => ${GUEST_WINDOW_SECONDS + GUEST_GRACE_SECONDS})
      WHERE account_id = ${accountId} AND window_started_at IS NULL AND converted_at IS NULL`;
  }

  /** The email sign-up form was sent: the guest is not usable as a guest any more (its deadline stays). */
  async markConversionStarted(db: Db, accountId: bigint): Promise<void> {
    await db.$executeRaw`
      UPDATE app_guest_accounts SET conversion_started_at = COALESCE(conversion_started_at, now()), device_id_hash = NULL
      WHERE account_id = ${accountId} AND converted_at IS NULL`;
  }

  /** The account is registered (verified): it is never deleted by the guest cleanup. No-op for a normal account. */
  async markConverted(db: Db, accountId: bigint, how: 'email' | 'google'): Promise<void> {
    if (!(await this.ready())) return;
    await db.$executeRaw`
      UPDATE app_guest_accounts SET converted_at = now(), conversion = ${how}, delete_after = NULL, device_id_hash = NULL
      WHERE account_id = ${accountId} AND converted_at IS NULL`;
  }

  /** The deadline of an account that is still a guest (not registered); null for a normal account. */
  async deadline(db: Db, accountId: bigint): Promise<Date | null> {
    const g = await this.byAccount(db, accountId);
    return g && !g.converted_at ? g.delete_after : null;
  }

  /**
   * The guest is given up (its student logged in to an existing account, or chose "Start over"): its sessions end and its
   * deadline is now, so the cleanup deletes it even if deleting it right away fails. Not for a guest whose email sign-up
   * started (it may still be verified). Returns whether it was retired.
   */
  async retire(db: Db, accountId: bigint, reason: string): Promise<boolean> {
    const n = await db.$executeRaw`
      UPDATE app_guest_accounts SET delete_after = LEAST(delete_after, now()), device_id_hash = NULL
      WHERE account_id = ${accountId} AND converted_at IS NULL AND conversion_started_at IS NULL`;
    if (!n) return false;
    await db.$executeRaw`
      UPDATE app_auth_tokens SET revoked_at = now(), revoked_reason = ${reason}
      WHERE account_id = ${accountId} AND purpose = 'refresh' AND revoked_at IS NULL`;
    return true;
  }
}
