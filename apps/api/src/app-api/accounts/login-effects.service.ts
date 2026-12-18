import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccountRow, startOfToday } from './accounts.repository';
import { dayOf, daysBetween } from '../../common/time-zone';

type Db = Prisma.TransactionClient;

/** Rails BxBlockProfile::Profile::STREAK_GOAL_DATES_MAPPING */
const STREAK_GOAL_DAYS: Record<string, number> = { easy: 2, dedicated: 4, super_dedicated: 7, wow_look_at_you: 10 };
const INACTIVITY_LIMIT_DAYS = 7;
const INACTIVITY_EVENT_KEY = 'week_of_inactivity';
const LEARNING_PREMIUM_XP = 1000;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * What Rails does at every sign-in (BxBlockLogin services), ported so both backends behave the same:
 * avatar health, the "week of inactivity" XP penalty, streak days and medals, then the sign-in
 * counters. Runs in the sign-in transaction with the account row locked. Days are counted in India time, as Rails
 * (config.time_zone = 'Asia/Kolkata': Date.current).
 */
@Injectable()
export class LoginEffectsService {
  private readonly logger = new Logger('AppLoginEffects');

  async apply(tx: Db, account: AccountRow): Promise<void> {
    const now = new Date();
    const today = startOfToday();
    const last = account.last_sign_in_at;
    const daysAway = last ? Math.max(0, daysBetween(last, now)) : null;
    const [profile] = await tx.$queryRaw<{ id: bigint; daily_goal: string | null; streak_goal: string | null }[]>`
      SELECT id, daily_goal, streak_goal FROM bx_block_profile_profiles WHERE account_id = ${account.id} ORDER BY id LIMIT 1`;

    // 1. Avatar health (UpdateAvatarHealthService)
    if (daysAway !== null && profile) {
      const health = daysAway <= 7 ? 'happy' : daysAway <= 14 ? 'healthy' : daysAway <= 21 ? 'worried' : daysAway <= 30 ? 'weak' : 'ghostly';
      await tx.$executeRaw`UPDATE bx_block_profile_profiles SET avatar_health = ${health}, updated_at = now() WHERE id = ${profile.id}`;
    }

    // 2. Inactivity penalty (UpdateInactiveTotalXpService)
    let totalXp = account.total_xp ?? 0;
    if (daysAway !== null && daysAway > INACTIVITY_LIMIT_DAYS && totalXp > 0) {
      totalXp = await this.inactivityPenalty(tx, account, daysAway, totalXp);
    }

    // 3. Streak (UpdateStreakGoalsService)
    let dates = (account.streak_active_dates ?? []).map((d) => (d instanceof Date ? isoDay(d) : String(d).slice(0, 10)));
    let medals = account.medals ?? 0;
    if (daysAway !== null && daysAway > 1) dates = [];
    const todayIso = dayOf(now);
    if (!dates.includes(todayIso)) dates.push(todayIso);
    const goalDays = profile?.daily_goal && profile.streak_goal ? STREAK_GOAL_DAYS[profile.streak_goal] : undefined;
    if (goalDays) {
      if (dates.length === goalDays && last && last.getTime() < today.getTime()) medals += goalDays;
      if (dates.length > goalDays) dates = [todayIso];
    }

    // 4. Sign-in counters (AccountAdapter). The columns are `timestamp without time zone` holding UTC
    //    (as Rails writes them): plain now() would store the database session's local time.
    await tx.$executeRaw`
      UPDATE accounts SET
        streak_active_dates = ${dates}::date[],
        medals = ${medals},
        login_count = COALESCE(login_count, 0) + 1,
        previous_sign_in_at = last_sign_in_at,
        last_sign_in_at = (now() AT TIME ZONE 'UTC'),
        updated_at = now()
      WHERE id = ${account.id}`;
  }

  /** Inserts the negative XP event (capped at the XP the user has) and updates total_xp, as Rails does. */
  private async inactivityPenalty(tx: Db, account: AccountRow, daysAway: number, totalXp: number): Promise<number> {
    const [event] = await tx.$queryRaw<{ id: bigint; xp: number; description: string }[]>`
      SELECT id, xp, description FROM bx_block_educational_gamification_event_points WHERE key = ${INACTIVITY_EVENT_KEY} LIMIT 1`;
    if (!event) {
      this.logger.error(`EventPoint missing: ${INACTIVITY_EVENT_KEY}`);
      return totalXp;
    }
    const [already] = await tx.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points
      WHERE account_id = ${account.id} AND event_point_id = ${event.id} AND created_at > ${account.last_sign_in_at}`;
    if (already?.n) return totalXp;
    let xp = event.xp;
    const metadata: Record<string, unknown> = { inactive_days: daysAway };
    if (xp < 0 && totalXp < -xp) {
      metadata.capped_from = xp;
      xp = -totalXp;
    }
    await tx.$executeRaw`
      INSERT INTO bx_block_educational_gamification_accounts_event_points (account_id, event_point_id, xp, description, metadata, created_at, updated_at)
      VALUES (${account.id}, ${event.id}, ${xp}, ${event.description}, ${JSON.stringify(metadata)}::jsonb, now(), now())`;
    const next = Math.max(totalXp + xp, 0);
    await tx.$executeRaw`UPDATE accounts SET total_xp = ${next}, learning_premium = ${next >= LEARNING_PREMIUM_XP} WHERE id = ${account.id}`;
    return next;
  }
}
