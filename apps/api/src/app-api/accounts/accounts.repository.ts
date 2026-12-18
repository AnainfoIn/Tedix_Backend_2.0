import { startOfDay } from '../../common/time-zone';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';

type Db = Prisma.TransactionClient | PrismaService;

/** The account columns the app API needs (table `accounts`, owned by Rails; read and written as Rails does). */
export interface AccountRow {
  id: bigint;
  email: string;
  password_digest: string;
  activated: boolean | null;
  type: string | null;
  role_id: bigint;
  app_language_id: bigint;
  status: number | null;
  is_blacklisted: boolean | null;
  suspend_until: Date | null;
  password_source: string | null;
  login_count: number | null;
  last_sign_in_at: Date | null;
  previous_sign_in_at: Date | null;
  total_xp: number | null;
  medals: number | null;
  streak_active_dates: Date[] | null;
}

const ACCOUNT_COLUMNS = Prisma.sql`id, email, password_digest, activated, type, role_id, app_language_id, status, is_blacklisted, suspend_until,
  password_source, login_count, last_sign_in_at, previous_sign_in_at, total_xp, medals, streak_active_dates`;

/** Rails `status` enum: regular, suspended, deleted. */
const STATUS_REGULAR = 0;

@Injectable()
export class AccountsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByEmail(db: Db, email: string, lock = false): Promise<AccountRow | null> {
    const rows = lock
      ? await db.$queryRaw<AccountRow[]>`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE LOWER(email) = ${email} ORDER BY activated DESC NULLS LAST, id LIMIT 1 FOR UPDATE`
      : await db.$queryRaw<AccountRow[]>`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE LOWER(email) = ${email} ORDER BY activated DESC NULLS LAST, id LIMIT 1`;
    return rows[0] ?? null;
  }

  async findById(db: Db, id: bigint, lock = false): Promise<AccountRow | null> {
    const rows = lock
      ? await db.$queryRaw<AccountRow[]>`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ${id} FOR UPDATE`
      : await db.$queryRaw<AccountRow[]>`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ${id}`;
    return rows[0] ?? null;
  }

  // ------------------------------------------------------------------ Google (Rails table social_identities)

  private socialTableChecked = false;

  /** 503 when the Rails table social_identities is missing (it exists wherever Rails has run its migrations). */
  async ensureSocialIdentities(db: Db): Promise<void> {
    if (this.socialTableChecked) return;
    const [row] = await db.$queryRaw<{ ok: boolean }[]>`SELECT to_regclass('public.social_identities') IS NOT NULL AS ok`;
    if (!row?.ok) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Google sign-in needs the Rails table social_identities.');
    this.socialTableChecked = true;
  }

  /** The account linked to this Google user id (`sub`), as Rails links it: provider 'google'. */
  async findByGoogleId(db: Db, googleId: string, lock = false): Promise<AccountRow | null> {
    const [link] = await db.$queryRaw<{ account_id: bigint }[]>`
      SELECT account_id FROM social_identities WHERE provider = 'google' AND unique_auth_id = ${googleId} ORDER BY id LIMIT 1`;
    return link ? this.findById(db, link.account_id, lock) : null;
  }

  /** Links a Google user id to an account (once; the caller holds the Google id lock and checked it is free). */
  async linkGoogle(db: Db, accountId: bigint, googleId: string): Promise<void> {
    await db.$executeRaw`
      INSERT INTO social_identities (account_id, provider, unique_auth_id, created_at, updated_at)
      SELECT ${accountId}, 'google', ${googleId}, now(), now()
      WHERE NOT EXISTS (SELECT 1 FROM social_identities WHERE provider = 'google' AND unique_auth_id = ${googleId})`;
  }

  /**
   * The profile the sign-up screen needs (Rails' rule: a user name and a country), and what it already
   * holds, to prefill that screen. Null when the account has no profile row.
   */
  async profileForSignup(db: Db, accountId: bigint) {
    const [p] = await db.$queryRaw<
      Array<{
        user_name: string | null; first_name: string | null; last_name: string | null; country_id: bigint | null; category_id: bigint | null;
        city_id: bigint | null; school_id: bigint | null; phone: string | null; parent_phone: string | null; parent_email: string | null;
        teacher_email: string | null; daily_notification: boolean | null; role_id: bigint | null; app_language_id: bigint | null;
      }>
    >`
      SELECT p.user_name, p.first_name, p.last_name, p.country_id, p.category_id, p.city_id, p.school_id, p.phone, p.parent_phone,
             p.parent_email, p.teacher_email, p.daily_notification, a.role_id, a.app_language_id
      FROM accounts a LEFT JOIN bx_block_profile_profiles p ON p.account_id = a.id
      WHERE a.id = ${accountId} ORDER BY p.id LIMIT 1`;
    if (!p) return null;
    const id = (v: bigint | null) => (v == null ? null : Number(v));
    return {
      complete: !!p.user_name?.trim() && p.country_id != null,
      values: {
        userName: p.user_name?.trim() || null,
        firstName: p.first_name?.trim() || null,
        lastName: p.last_name?.trim() || null,
        roleId: id(p.role_id),
        countryId: id(p.country_id),
        gradeId: id(p.category_id),
        cityId: id(p.city_id),
        schoolId: id(p.school_id),
        studentPhone: p.phone?.trim() || null,
        parentPhone: p.parent_phone?.trim() || null,
        parentEmail: p.parent_email?.trim() || null,
        teacherEmail: p.teacher_email?.trim() || null,
        appLanguageId: id(p.app_language_id),
        notificationsAllowed: p.daily_notification ?? false,
      },
    };
  }

  /** Suspended, deleted or blacklisted accounts can't sign in (Rails never checked this). */
  isDisabled(account: AccountRow): boolean {
    if ((account.status ?? STATUS_REGULAR) !== STATUS_REGULAR) return true;
    if (account.is_blacklisted) return true;
    if (account.suspend_until && account.suspend_until.getTime() >= startOfToday().getTime()) return true;
    return false;
  }

  async userNameTaken(db: Db, userName: string, exceptAccountId: bigint | null): Promise<boolean> {
    const rows = await db.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM bx_block_profile_profiles
      WHERE LOWER(user_name) = LOWER(${userName}) AND (${exceptAccountId}::bigint IS NULL OR account_id <> ${exceptAccountId}::bigint)
      LIMIT 1`;
    return rows.length > 0;
  }

  /** A free user name based on `base` (as the app does: the part of the email before @, "_" → "."). */
  async suggestUserName(db: Db, base: string, exceptAccountId: bigint | null = null): Promise<string> {
    let name = base.replace(/_/g, '.').replace(/[^\p{L}\p{N}\s_.'-]/gu, '').trim().slice(0, 20);
    if (name.length < 2) name = 'tedix';
    if (!(await this.userNameTaken(db, name, exceptAccountId))) return name;
    for (let i = 0; i < 20; i++) {
      const suffix = String(Math.floor(10 + Math.random() * (i < 10 ? 90 : 9990)));
      const candidate = `${name.slice(0, 20 - suffix.length)}${suffix}`;
      if (!(await this.userNameTaken(db, candidate, exceptAccountId))) return candidate;
    }
    return `${name.slice(0, 12)}${Date.now().toString().slice(-8)}`;
  }

  /** Rails `generate_api_key`: a unique random `unique_auth_id`. */
  async newUniqueAuthId(db: Db): Promise<string> {
    for (;;) {
      const token = randomBytes(16).toString('base64').replace(/\+/g, 'Q').replace(/\//g, 'r').replace(/=/g, 't');
      const [row] = await db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM accounts WHERE unique_auth_id = ${token}`;
      if (!row?.n) return token;
    }
  }

  /** Everything the app needs about the signed-in user (login, verify, refresh, me). */
  async userSummary(db: Db, accountId: bigint) {
    const [row] = await db.$queryRaw<
      Array<{
        id: bigint; email: string; role_id: bigint; role_name: string | null; user_name: string | null; display_name: string | null;
        first_name: string | null; last_name: string | null; favorite_color: string | null; avatar_health: string | null;
        language_id: bigint | null; language_name: string | null; language_code: string | null;
        country_id: bigint | null; country_name: string | null; grade_id: bigint | null; grade_name: string | null;
        login_count: number | null; last_sign_in_at: Date | null; previous_sign_in_at: Date | null; onboarding_challenge_completed: boolean | null;
      }>
    >`
      SELECT a.id, a.email, a.role_id, r.name AS role_name, p.user_name, p.display_name, p.first_name, p.last_name,
             p.favorite_color, p.avatar_health, l.id AS language_id, l.name AS language_name, l.language_code,
             c.id AS country_id, c.name AS country_name, g.id AS grade_id, g.name AS grade_name,
             a.login_count, a.last_sign_in_at, a.previous_sign_in_at, a.onboarding_challenge_completed
      FROM accounts a
      LEFT JOIN roles r ON r.id = a.role_id
      LEFT JOIN bx_block_profile_profiles p ON p.account_id = a.id
      LEFT JOIN bx_block_language_options_languages l ON l.id = a.app_language_id
      LEFT JOIN account_block_countries c ON c.id = p.country_id
      LEFT JOIN categories g ON g.id = p.category_id
      WHERE a.id = ${accountId}
      ORDER BY p.id
      LIMIT 1`;
    if (!row) return null;
    const favoriteColor = row.favorite_color?.trim() || null;
    return {
      id: Number(row.id),
      email: row.email,
      role: { id: Number(row.role_id), name: row.role_name ?? '' },
      userName: row.user_name,
      displayName: row.display_name,
      firstName: row.first_name,
      lastName: row.last_name,
      favoriteColor,
      needsAvatarSetup: !favoriteColor,
      avatarHealth: row.avatar_health,
      appLanguage: row.language_id ? { id: Number(row.language_id), name: row.language_name ?? '', code: row.language_code ?? '' } : null,
      country: row.country_id ? { id: Number(row.country_id), name: row.country_name ?? '' } : null,
      grade: row.grade_id ? { id: Number(row.grade_id), name: row.grade_name ?? '' } : null,
      loginCount: row.login_count ?? 0,
      // Response names say what each time is; the Rails columns keep their names (shared database).
      activeSessionLoginAt: row.last_sign_in_at?.toISOString() ?? null,
      priorSessionLoginAt: row.previous_sign_in_at?.toISOString() ?? null,
      onboardingChallengeCompleted: !!row.onboarding_challenge_completed,
    };
  }
}

/** 00:00 India time today (the application's day, as Rails' Date.current). */
export function startOfToday(): Date {
  return startOfDay(new Date());
}
