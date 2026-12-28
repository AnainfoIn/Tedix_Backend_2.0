import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { hashPassword } from '../../admin/auth/password';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { DefaultUnitService } from '../accounts/default-unit.service';
import { SessionService } from '../accounts/session.service';
import { AppError } from '../common/app-error';
import { ClientInfo } from '../common/client-info';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { XpService } from '../xp/xp.service';
import { clockOf, GuestAccountsRepository, GuestRow } from './guest-accounts.repository';
import { GuestCleanupService } from './guest-cleanup.service';
import { GuestDefaultsService } from './guest-defaults.service';
import { GUEST_AHA_EVENT_KEY, GUEST_EMAIL_DOMAIN, GUEST_UNSTARTED_SECONDS, GUEST_WINDOW_SECONDS, remainingOf, stateOf } from './guest.rules';

/** The app's device id, hashed (never stored as sent). */
export const deviceHashOf = (deviceId: string) => createHash('sha256').update(`tedix-guest-device:${deviceId}`).digest('hex');

/**
 * The guest flow (guest.rules.ts): creating or reusing the device's guest, the AHA XP, the 3 minutes, the state the app
 * reads when it opens, and giving a guest up. Learning goes through the normal routes (AppAuthGuard lets guests in where a
 * route says @GuestAccess); registering goes through sign-up with `guestToken` (SignupService).
 */
@Injectable()
export class GuestService {
  private readonly logger = new Logger('AppGuest');

  constructor(
    private readonly prisma: PrismaService,
    private readonly guests: GuestAccountsRepository,
    private readonly defaults: GuestDefaultsService,
    private readonly units: DefaultUnitService,
    private readonly accounts: AccountsRepository,
    private readonly sessions: SessionService,
    private readonly tokens: AuthTokensService,
    private readonly xp: XpService,
    private readonly cleanup: GuestCleanupService,
    private readonly rate: RateLimiterService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async ready() {
    await this.tokens.ensureReady();
    if (!(await this.guests.ready())) throw new AppError(503, 'NEEDS_DB_CHANGE', 'The guest flow needs database change 019 (app_guest_accounts).');
  }

  /**
   * After the AHA exercise: this device's live guest (a new session for it; its other sessions end), or a new guest with the
   * default content (GuestDefaultsService). One live guest per device (the device lock and a unique index); a registered,
   * deleted or given-up guest is never returned, so after logging out the device gets a new guest.
   */
  async start(input: { deviceId: string }, client: ClientInfo) {
    await this.ready();
    this.rate.hit([[RATE_RULES.guestStartPerIp, client.ip]], 'Too many guest sessions from this network. Please wait and try again.');
    const deviceHash = deviceHashOf(input.deviceId);
    const content = await this.defaults.pick();
    const passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
    const [role] = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM roles WHERE LOWER(name) = 'student' ORDER BY id LIMIT 1`;
    if (!role) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'The Student role is missing.');
    const languageId = await this.languageId();

    const outcome = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-guest-device:${deviceHash}`}))`;
        const live = await this.guests.liveForDevice(tx, deviceHash);
        if (live) {
          await this.tokens.revokeAllSessions(tx, live.account_id, 'guest_reopened');
          const account = (await this.accounts.findById(tx, live.account_id))!;
          return { accountId: live.account_id, session: await this.sessions.start(tx, account, false, client), created: false };
        }
        await this.guests.releaseDevice(tx, deviceHash);
        const email = `guest-${randomUUID().replace(/-/g, '')}@${GUEST_EMAIL_DOMAIN}`;
        const uniqueAuthId = await this.accounts.newUniqueAuthId(tx);
        const [{ id: accountId }] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, platform, unique_auth_id, password_source, login_count, created_at, updated_at)
          VALUES (${email}, ${passwordHash}, false, 'EmailAccount', ${role.id}, ${languageId}, 0, ${client.platform}, ${uniqueAuthId}, 'guest', 0, now(), now())
          RETURNING id`;
        const userName = await this.accounts.suggestUserName(tx, `guest${randomBytes(4).toString('hex')}`);
        const c = content.candidate;
        const [{ id: profileId }] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO bx_block_profile_profiles (account_id, user_name, display_name, country_id, country, app_country_id, category_id, grade, daily_notification, created_at, updated_at)
          VALUES (${accountId}, ${userName}, ${userName}, ${c.countryId}, ${c.countryName}, ${c.countryId}, ${c.gradeId}, ${c.gradeName}, false, now(), now())
          RETURNING id`;
        await this.units.save(tx, profileId, content.unit);
        await tx.$executeRaw`
          INSERT INTO app_guest_accounts (account_id, device_id_hash, created_ip, platform, delete_after)
          VALUES (${accountId}, ${deviceHash}, ${client.ip}, ${client.platform}, now() + make_interval(secs => ${GUEST_UNSTARTED_SECONDS}))`;
        const account = (await this.accounts.findById(tx, accountId))!;
        return { accountId, session: await this.sessions.start(tx, account, false, client), created: true };
      },
      { timeout: 30_000 },
    );
    const c = content.candidate;
    return {
      created: outcome.created,
      session: outcome.session,
      guest: await this.view(outcome.accountId),
      content: {
        country: { id: c.countryId, name: c.countryName },
        grade: { id: c.gradeId, name: c.gradeName },
        unit: { id: content.unit.id, name: content.unit.name },
        match: content.match,
      },
    };
  }

  /** An AHA exercise was solved (checked by GuestAhaService, or by the app for its own exercise): 50 XP, once per account; a repeat credits nothing. */
  async ahaCompleted(accountId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.guests.live(tx, accountId, true))) throw new AppError(403, 'GUEST_ONLY', 'The AHA XP is credited to guests only.');
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
      if (await this.xp.hasAward(tx, accountId, GUEST_AHA_EVENT_KEY, {})) {
        return { credited: false, alreadyCredited: true, xpAwarded: 0, totalXp: await this.totalXp(tx, accountId) };
      }
      const award = await this.xp.award(tx, accountId, GUEST_AHA_EVENT_KEY, { source: 'app_v2', source_type: 'GuestAha' }, null);
      return { credited: award.creditedXp > 0, alreadyCredited: false, xpAwarded: award.creditedXp, totalXp: await this.totalXp(tx, accountId) };
    });
  }

  /** Starts the 3 minutes (the app sends it once the curriculum is on screen). A repeat changes nothing. */
  async startTimer(accountId: bigint) {
    await this.ready();
    if (!(await this.guests.live(this.prisma, accountId))) throw new AppError(403, 'GUEST_ONLY', 'Only a guest has the 3-minute timer.');
    await this.guests.startWindow(this.prisma, accountId);
    return this.view(accountId);
  }

  /** What the app reads when it opens or comes back: the 3 minutes, the grace, XP, Shadows and the activities in progress. */
  async me(accountId: bigint) {
    await this.ready();
    if (!(await this.guests.live(this.prisma, accountId))) throw new AppError(403, 'GUEST_ONLY', 'This is the state of a guest.');
    return this.view(accountId);
  }

  /** "Start over": the guest is deleted now (needs its guestToken). Unknown or no longer live: nothing happens. */
  async discard(guestToken: string, client: ClientInfo) {
    await this.ready();
    this.rate.hit([[RATE_RULES.guestStartPerIp, client.ip]], 'Too many requests. Please wait and try again.');
    const id = await this.guests.fromToken(this.prisma, guestToken);
    if (!id) return { discarded: false };
    await this.guests.retire(this.prisma, id, 'guest_discarded');
    const result = await this.cleanup.deleteGuests([id], 'discard');
    // Not deleted now (busy, or blocked): its sessions ended and its deadline is now, so the cleanup deletes it.
    return { discarded: true, deletedNow: result.deleted.includes(id) };
  }

  /**
   * After a login to an EXISTING account (a separate step: the login is already committed and never depends on this): the
   * guest of `guestToken` is retired (sessions ended, deadline now) and deleted. Nothing is moved to the account. Never
   * throws: a failure is logged and the cleanup deletes the guest at its next run.
   */
  async discardAfterLogin(guestToken: unknown, signedInAccountId: bigint): Promise<void> {
    if (!guestToken) return;
    try {
      const id = await this.guests.fromToken(this.prisma, guestToken);
      if (!id || id === signedInAccountId) return;
      await this.guests.retire(this.prisma, id, 'logged_in_elsewhere');
      await this.cleanup.deleteGuests([id], 'discard');
    } catch (e) {
      this.logger.error(`Guest of a login not discarded now (the cleanup deletes it later): ${(e as Error).message}`);
    }
  }

  /** The guest's state as every guest answer gives it. */
  async view(accountId: bigint) {
    const g = (await this.guests.byAccount(this.prisma, accountId)) as GuestRow;
    const clock = clockOf(g);
    const state = stateOf(clock);
    const [stats] = await this.prisma.$queryRaw<{ total_xp: number | null; shadows: number }[]>`
      SELECT a.total_xp, (SELECT COUNT(*)::int FROM account_shadows s WHERE s.account_id = a.id) AS shadows FROM accounts a WHERE a.id = ${accountId}`;
    const open = await this.prisma.$queryRaw<{ flow: string; session_id: bigint; target_id: bigint | null }[]>`
      SELECT 'lesson' AS flow, id AS session_id, lesson_id AS target_id FROM lesson_sessions WHERE account_id = ${accountId} AND status = 0
      UNION ALL SELECT 'puzzle_mix', id, lesson_id FROM puzzle_mix_sessions WHERE account_id = ${accountId} AND status = 0
      UNION ALL SELECT 'training_arena', id, unit_id FROM arena_sessions WHERE account_id = ${accountId} AND status = 0 AND campaign_id IS NULL
      UNION ALL SELECT 'weekly_challenge', id, weekly_challenge_id FROM weekly_challenge_sessions WHERE account_id = ${accountId} AND status = 0
      ORDER BY 2`;
    return {
      state,
      windowSeconds: GUEST_WINDOW_SECONDS,
      remainingSeconds: remainingOf(clock),
      windowStartedAt: g.window_started_at?.toISOString() ?? null,
      windowEndsAt: g.window_ends_at?.toISOString() ?? null,
      /** Until the guest and its data are deleted: register (and verify) before it. */
      deleteAt: g.delete_after?.toISOString() ?? null,
      graceSecondsLeft: state === 'ended' ? Math.max(0, g.delete_left ?? 0) : null,
      totalXp: stats?.total_xp ?? 0,
      shadows: stats?.shadows ?? 0,
      openActivities: open.map((o) => ({ flow: o.flow, sessionId: Number(o.session_id), targetId: o.target_id == null ? null : Number(o.target_id) })),
    };
  }

  private async totalXp(db: { $queryRaw: PrismaService['$queryRaw'] }, accountId: bigint) {
    const [row] = await db.$queryRaw<{ total_xp: number | null }[]>`SELECT total_xp FROM accounts WHERE id = ${accountId}`;
    return row?.total_xp ?? 0;
  }

  /** Romanian (the app's default language), else the configured default, else the first. */
  private async languageId(): Promise<bigint> {
    const languages = await this.prisma.$queryRaw<{ id: bigint; name: string; language_code: string | null }[]>`
      SELECT id, name, language_code FROM bx_block_language_options_languages ORDER BY id`;
    const language =
      languages.find((l) => /^roman/i.test(l.name) || /^RO/i.test(l.language_code ?? '')) ??
      languages.find((l) => l.name.toLowerCase() === this.env.app.defaultLanguageName.toLowerCase()) ??
      languages[0];
    if (!language) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'No app language is set up.');
    return language.id;
  }
}
