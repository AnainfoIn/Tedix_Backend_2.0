import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailChangeService } from '../account/email-change.service';
import { DefaultUnitService, UnitView } from '../accounts/default-unit.service';
import { baseAvatar } from '../banana-rewards/base-avatar';
import { BananaRewardsService } from '../banana-rewards/banana-rewards.service';
import { AppError } from '../common/app-error';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { dailyGoalOf, streakGoalOf } from '../streak/streak.rules';
import { currentStreakOf } from '../streak/streak.service';

type Db = Prisma.TransactionClient | PrismaService;
type Row = Record<string, any>;

export type UnitSource = 'selected' | 'saved' | 'default' | 'none';

const ref = (id: unknown, name: unknown) => (id == null ? null : { id: Number(id), name: String(name ?? '') });

/**
 * The signed-in student's profile and current unit. Rails returned ~50 fields (current_user_profile);
 * this keeps what the app uses and leaves out the legacy ones (social links, bio, address, the
 * duplicate display_name: the app uses userName; Rails still fills display_name for its leaderboards).
 */
@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly units: DefaultUnitService,
    private readonly emailChange: EmailChangeService,
    private readonly bananas: BananaRewardsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** `guest`: the caller is a guest (Guest Flow): `isGuest` in the answer. */
  async me(accountId: bigint, guest = false) {
    const [r] = await this.prisma.$queryRaw<Row[]>`
      SELECT a.id, a.email, a.total_xp, a.medals, a.login_count, a.last_sign_in_at, a.previous_sign_in_at,
             a.onboarding_challenge_completed, a.tedix_discovery_completed,
             r.id AS role_id, r.name AS role_name, l.id AS language_id, l.name AS language_name, l.language_code,
             p.id AS profile_id, p.user_name, p.first_name, p.last_name, p.phone, p.parent_phone, p.parent_email, p.teacher_email,
             p.favorite_color, p.avatar_health, p.daily_goal, p.streak_goal, p.daily_goal_count, p.daily_notification,
             c.id AS country_id, c.name AS country_name, g.id AS grade_id, g.name AS grade_name,
             ci.id AS city_id, ci.name AS city_name, sc.id AS school_id, sc.name AS school_name
      FROM accounts a
      LEFT JOIN roles r ON r.id = a.role_id
      LEFT JOIN bx_block_language_options_languages l ON l.id = a.app_language_id
      LEFT JOIN LATERAL (SELECT * FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      LEFT JOIN account_block_countries c ON c.id = p.country_id
      LEFT JOIN categories g ON g.id = p.category_id
      LEFT JOIN account_block_cities ci ON ci.id = p.city_id
      LEFT JOIN account_block_schools sc ON sc.id = p.school_id
      WHERE a.id = ${accountId}`;
    if (!r) throw new AppError(401, 'SESSION_REVOKED');
    const unit = await this.currentUnit(accountId);
    const streak = await currentStreakOf(this.prisma, accountId);
    const pendingEmailChange = await this.emailChange.pending(accountId);
    const premium = await this.entitlements.of(accountId);
    const favoriteColor = r.favorite_color?.trim() || null;
    return {
      id: Number(r.id),
      isGuest: guest,
      email: r.email,
      userName: r.user_name ?? null,
      firstName: r.first_name ?? null,
      lastName: r.last_name ?? null,
      phone: r.phone ?? null,
      parentPhone: r.parent_phone ?? null,
      parentEmail: r.parent_email ?? null,
      teacherEmail: r.teacher_email ?? null,
      role: ref(r.role_id, r.role_name),
      appLanguage: r.language_id == null ? null : { id: Number(r.language_id), name: r.language_name ?? '', code: r.language_code ?? '' },
      country: ref(r.country_id, r.country_name),
      grade: ref(r.grade_id, r.grade_name),
      city: ref(r.city_id, r.city_name),
      school: ref(r.school_id, r.school_name),
      avatar: { favoriteColor, health: r.avatar_health ?? null, needsSetup: !favoriteColor, base: baseAvatar(), accessory: guest ? null : await this.bananas.worn(accountId) },
      xp: { total: r.total_xp ?? 0, medals: r.medals ?? 0, learningPremium: premium.learning.active, paymentPremium: premium.paid.active },
      premium: { active: premium.premium, tier: premium.tier },
      goals: {
        daily: r.daily_goal ?? null,
        streak: r.streak_goal ?? null,
        dailyLessons: dailyGoalOf(r.daily_goal),
        streakDays: streakGoalOf(r.streak_goal),
        dailyGoalCount: r.daily_goal_count ?? 0,
        currentStreak: streak.current,
        streakActiveDates: streak.days,
      },
      notificationsAllowed: r.daily_notification ?? null,
      signIn: {
        loginCount: r.login_count ?? 0,
        activeSessionLoginAt: r.last_sign_in_at?.toISOString() ?? null,
        priorSessionLoginAt: r.previous_sign_in_at?.toISOString() ?? null,
      },
      onboarding: { challengeCompleted: !!r.onboarding_challenge_completed, tedixDiscoveryCompleted: !!r.tedix_discovery_completed },
      pendingEmailChange,
      unit: unit.unit,
      unitSource: unit.source,
    };
  }

  /**
   * The current unit: the saved one when it still exists in the student's country, whatever its grade
   * (a student may study lessons of another grade; the account grade stays as it is). Otherwise the
   * default unit of the account grade is chosen and saved (`source: "default"`); `none` when that grade
   * has no playable lesson yet.
   */
  async currentUnit(accountId: bigint): Promise<{ unit: UnitView | null; source: UnitSource }> {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.profile(tx, accountId, true);
      const savedId = /^\d+$/.test(String(p.unitid ?? '')) ? Number(p.unitid) : null;
      if (savedId != null) {
        const saved = await this.units.describe(tx, savedId);
        if (saved && this.units.inCountry(saved, p.country_id)) return { unit: saved, source: 'saved' as const };
      }
      if (p.country_id == null || p.grade_id == null) return { unit: null, source: 'none' as const };
      const unit = await this.units.pick(tx, p.country_id, p.grade_id);
      if (!unit) return { unit: null, source: 'none' as const };
      await this.units.save(tx, p.id, unit);
      return { unit, source: 'default' as const };
    });
  }

  /**
   * The unit the student picked, from any grade of their country: saved as their current unit with its
   * own grade, subject and names (filled here, never by the app). The account grade is not changed.
   */
  async selectUnit(accountId: bigint, unitId: number): Promise<{ unit: UnitView; source: UnitSource }> {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.profile(tx, accountId, true);
      const unit = await this.units.describe(tx, unitId);
      if (!unit) throw new AppError(404, 'NOT_FOUND', 'Unit not found');
      if (!this.units.inCountry(unit, p.country_id)) {
        throw new AppError(422, 'UNIT_NOT_IN_GRADE', 'This unit is not available in your country.', { unitId: ['Choose a unit of your country'] });
      }
      await this.units.save(tx, p.id, unit);
      return { unit, source: 'selected' as const };
    });
  }

  /** Country and grade of the student's profile (the grade by id, not by name as Rails did). */
  async profile(db: Db, accountId: bigint, lock = false) {
    const rows = lock
      ? await db.$queryRaw<Row[]>`SELECT id, unitid, country_id, category_id FROM bx_block_profile_profiles WHERE account_id = ${accountId} ORDER BY id LIMIT 1 FOR UPDATE`
      : await db.$queryRaw<Row[]>`SELECT id, unitid, country_id, category_id FROM bx_block_profile_profiles WHERE account_id = ${accountId} ORDER BY id LIMIT 1`;
    const p = rows[0];
    if (!p) throw new AppError(404, 'NOT_FOUND', 'Profile not found');
    return {
      id: BigInt(p.id),
      unitid: p.unitid as string | null,
      country_id: p.country_id == null ? null : Number(p.country_id),
      grade_id: p.category_id == null ? null : Number(p.category_id),
    };
  }
}
