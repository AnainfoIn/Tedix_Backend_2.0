import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccountRow } from './accounts.repository';
import { daysBetween } from '../../common/time-zone';
import { XpService } from '../xp/xp.service';

type Db = Prisma.TransactionClient;

const INACTIVITY_LIMIT_DAYS = 7;
const INACTIVITY_EVENT_KEY = 'week_of_inactivity';

/**
 * What Rails does at every sign-in (BxBlockLogin services), ported so both backends behave the same: avatar health and
 * the "week of inactivity" XP penalty, then the sign-in counters. Runs in the sign-in transaction with the account row
 * locked. Days are counted in India time, as Rails (config.time_zone = 'Asia/Kolkata': Date.current).
 * The streak is NOT a sign-in effect in 2.0: it counts days with a completed learning session (streak/streak.service.ts).
 * Rails' sign-in streak (accounts.streak_active_dates and medals, UpdateStreakGoalsService) is left to the old app.
 */
@Injectable()
export class LoginEffectsService {
  private readonly logger = new Logger('AppLoginEffects');

  constructor(private readonly xp: XpService) {}

  async apply(tx: Db, account: AccountRow): Promise<void> {
    const now = new Date();
    const last = account.last_sign_in_at;
    const daysAway = last ? Math.max(0, daysBetween(last, now)) : null;
    const [profile] = await tx.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM bx_block_profile_profiles WHERE account_id = ${account.id} ORDER BY id LIMIT 1`;

    // 1. Avatar health (UpdateAvatarHealthService)
    if (daysAway !== null && profile) {
      const health = daysAway <= 7 ? 'happy' : daysAway <= 14 ? 'healthy' : daysAway <= 21 ? 'worried' : daysAway <= 30 ? 'weak' : 'ghostly';
      await tx.$executeRaw`UPDATE bx_block_profile_profiles SET avatar_health = ${health}, updated_at = now() WHERE id = ${profile.id}`;
    }

    // 2. Inactivity penalty (UpdateInactiveTotalXpService)
    let totalXp = account.total_xp ?? 0;
    if (daysAway !== null && daysAway > INACTIVITY_LIMIT_DAYS) {
      if (totalXp > 0) totalXp = await this.inactivityPenalty(tx, account, daysAway, totalXp);
      // Nothing to take: no history row (XP history holds XP changes only); the log keeps the penalty auditable.
      else this.logger.log(`Inactivity penalty: account ${account.id}, ${daysAway} days away, balance 0, nothing taken`);
    }

    // 3. Sign-in counters (AccountAdapter). The columns are `timestamp without time zone` holding UTC
    //    (as Rails writes them): plain now() would store the database session's local time.
    await tx.$executeRaw`
      UPDATE accounts SET
        login_count = COALESCE(login_count, 0) + 1,
        previous_sign_in_at = last_sign_in_at,
        last_sign_in_at = (now() AT TIME ZONE 'UTC'),
        updated_at = now()
      WHERE id = ${account.id}`;
  }

  /**
   * The negative XP event, through XpService (capped at the XP the user has; history row and balance together), once per
   * absence: not again when this absence already has one (a row since the last sign-in).
   */
  private async inactivityPenalty(tx: Db, account: AccountRow, daysAway: number, totalXp: number): Promise<number> {
    const [already] = await tx.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points ap
      JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE ap.account_id = ${account.id} AND e.key = ${INACTIVITY_EVENT_KEY} AND ap.created_at > ${account.last_sign_in_at}`;
    if (already?.n) {
      this.logger.log(`Inactivity penalty: account ${account.id}, ${daysAway} days away, already applied for this absence`);
      return totalXp;
    }
    const award = await this.xp.award(tx, account.id, INACTIVITY_EVENT_KEY, { inactive_days: daysAway }, null);
    this.logger.log(`Inactivity penalty: account ${account.id}, ${daysAway} days away, ${award.creditedXp} XP (history row ${award.accountsEventPointId ?? 'none'})`);
    return Math.max(totalXp + award.creditedXp, 0);
  }
}
