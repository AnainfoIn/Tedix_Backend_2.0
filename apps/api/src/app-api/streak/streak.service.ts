import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { APP_TIME_ZONE, dayOf } from '../../common/time-zone';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { XpService } from '../xp/xp.service';
import {
  addDays,
  DAILY_GOAL_EVENT,
  DAILY_GOAL_VALUES,
  dailyGoalOf,
  monthOf,
  monthRange,
  STREAK_GOAL_EVENT,
  STREAK_GOAL_VALUES,
  streakGoalOf,
  streakOf,
} from './streak.rules';

type Db = Prisma.TransactionClient | PrismaService;

/** What completed a learning session (`trigger` in the XP metadata). */
export type LearningSource = 'lesson' | 'puzzle_mix' | 'training_arena' | 'weekly_challenge' | 'arena';

/**
 * The tables of completed learning sessions (Rails status completed = 1 in each, completed_at set): the student's active
 * days come from them, so sessions completed in the old app count too and no table of its own is needed.
 */
const SESSION_TABLES = ['lesson_sessions', 'puzzle_mix_sessions', 'arena_sessions', 'weekly_challenge_sessions'] as const;
const COMPLETED = 1;
/** A Rails UTC wall-clock column as its India-time date. */
const localDay = (column: string) => Prisma.raw(`((${column}) AT TIME ZONE 'UTC' AT TIME ZONE '${APP_TIME_ZONE}')::date`);

const logger = new Logger('Streak');
let present: Promise<Set<string>> | null = null;

/** The session tables of the database (an older database may not have all of them yet). Checked once per process. */
async function sessionTables(db: Db): Promise<string[]> {
  present ??= db
    .$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ANY(${[...SESSION_TABLES]}::text[])`
    .then((rows) => new Set(rows.map((r) => r.name)))
    .catch((e) => {
      present = null;
      throw e;
    });
  const found = await present;
  return SESSION_TABLES.filter((t) => found.has(t));
}

/** The student's active days (YYYY-MM-DD, India time), ascending; `from` inclusive, `to` exclusive (YYYY-MM-DD). */
export async function activeDays(db: Db, accountId: bigint, range: { from?: string; to?: string } = {}): Promise<string[]> {
  const tables = await sessionTables(db);
  if (!tables.length) return [];
  const parts = tables.map(
    (t) => Prisma.sql`SELECT ${localDay('completed_at')} AS day FROM ${Prisma.raw(t)} WHERE account_id = ${accountId} AND status = ${COMPLETED} AND completed_at IS NOT NULL`,
  );
  const rows = await db.$queryRaw<{ day: Date }[]>`
    SELECT DISTINCT day FROM (${Prisma.join(parts, ' UNION ALL ')}) x
    WHERE (${range.from ?? null}::date IS NULL OR day >= ${range.from ?? null}::date) AND (${range.to ?? null}::date IS NULL OR day < ${range.to ?? null}::date)
    ORDER BY day`;
  return rows.map((r) => r.day.toISOString().slice(0, 10));
}

/** Different lessons completed on a day (India time): what the daily goal counts (Rails GoalProgress). */
async function lessonsCompletedOn(db: Db, accountId: bigint, day: string): Promise<number> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT COUNT(DISTINCT lesson_id)::int AS n FROM lesson_sessions
    WHERE account_id = ${accountId} AND status = ${COMPLETED} AND completed_at IS NOT NULL AND ${localDay('completed_at')} = ${day}::date`;
  return row?.n ?? 0;
}

async function goalsOf(db: Db, accountId: bigint): Promise<{ dailyLessons: number; streakDays: number }> {
  const [p] = await db.$queryRaw<{ daily_goal: string | null; streak_goal: string | null }[]>`
    SELECT daily_goal, streak_goal FROM bx_block_profile_profiles WHERE account_id = ${accountId} ORDER BY id LIMIT 1`;
  return { dailyLessons: dailyGoalOf(p?.daily_goal), streakDays: streakGoalOf(p?.streak_goal) };
}

/** Whether an award of one of these keys has this metadata (one query for the 4 daily goal keys). */
async function awarded(db: Db, accountId: bigint, keys: string[], match: Record<string, unknown>): Promise<boolean> {
  const [row] = await db.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM bx_block_educational_gamification_accounts_event_points ap
      JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE ap.account_id = ${accountId} AND e.key = ANY(${keys}::text[]) AND ap.metadata @> ${JSON.stringify(match)}::jsonb
    ) AS found`;
  return !!row?.found;
}

/**
 * What a completion did to the student's goals, sent in the answer that completed the session (`goals`): the streak after
 * it, whether it made today an active day (the streak started or went up by one), and the XP each goal gave now (0: none).
 */
export interface CompletionGoals {
  currentStreak: number;
  streakExtended: boolean;
  dailyGoalXp: number;
  streakGoalXp: number;
}

/** Completed learning sessions of a day (India time), in every flow. */
async function completedOn(db: Db, accountId: bigint, day: string): Promise<number> {
  const tables = await sessionTables(db);
  if (!tables.length) return 0;
  const parts = tables.map(
    (t) => Prisma.sql`SELECT 1 FROM ${Prisma.raw(t)} WHERE account_id = ${accountId} AND status = ${COMPLETED} AND completed_at IS NOT NULL AND ${localDay('completed_at')} = ${day}::date`,
  );
  const [row] = await db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM (${Prisma.join(parts, ' UNION ALL ')}) x`;
  return row?.n ?? 0;
}

/**
 * After a learning session was completed, in the same transaction (call it after the status update): the daily goal XP
 * (Lessons only, once a day) and the streak goal XP (once per streak) when reached. Behind a savepoint, like the subject
 * tiers: a failure here is logged and undone, never failing the answer that completed the session (it answers null then).
 * Serialised per student, so two sessions completed at the same moment cannot award twice.
 */
export async function afterLearningCompleted(db: Prisma.TransactionClient, xp: XpService, accountId: bigint, source: LearningSource): Promise<CompletionGoals | null> {
  await db.$executeRaw`SAVEPOINT streak_rewards`;
  try {
    let dailyGoalXp = 0;
    let streakGoalXp = 0;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`streak:${accountId}`}))`;
    const today = dayOf(new Date());
    const goals = await goalsOf(db, accountId);
    if (source === 'lesson') {
      const lessons = await lessonsCompletedOn(db, accountId, today);
      if (lessons >= goals.dailyLessons && !(await awarded(db, accountId, Object.values(DAILY_GOAL_EVENT), { day: today }))) {
        dailyGoalXp = (await xp.award(db, accountId, DAILY_GOAL_EVENT[goals.dailyLessons], { day: today, goal_lessons: goals.dailyLessons, lessons_completed: lessons, source: 'app_v2' }, null)).creditedXp;
      }
    }
    const streak = streakOf(await activeDays(db, accountId), today);
    const key = STREAK_GOAL_EVENT[goals.streakDays];
    if (streak.todayActive && streak.current >= goals.streakDays && !(await awarded(db, accountId, [key], { streak_started_on: streak.startedOn }))) {
      streakGoalXp = (await xp.award(
        db,
        accountId,
        key,
        { streak_started_on: streak.startedOn, streak_days: streak.current, goal_days: goals.streakDays, day: today, trigger: source, source: 'app_v2' },
        null,
      )).creditedXp;
    }
    // This session is the day's first completed one: today has just become an active day.
    const streakExtended = (await completedOn(db, accountId, today)) === 1;
    await db.$executeRaw`RELEASE SAVEPOINT streak_rewards`;
    return { currentStreak: streak.current, streakExtended, dailyGoalXp, streakGoalXp };
  } catch (e) {
    await db.$executeRaw`ROLLBACK TO SAVEPOINT streak_rewards`;
    logger.error(`Streak / daily goal not checked for account ${accountId} (${source}): ${(e as Error).message}`);
    return null;
  }
}

/** GET /me/streak: the streak, both goals and the month's active days (the profile's "Your streak" screen). */
@Injectable()
export class StreakService {
  constructor(private readonly prisma: PrismaService) {}

  async view(accountId: bigint, month?: string) {
    const today = dayOf(new Date());
    const shown = monthOf(month, today);
    if (!shown) throw new AppError(422, 'VALIDATION_FAILED', 'month must be YYYY-MM', { month: ['Must be a month: YYYY-MM'] });
    const [goals, days, lessons] = await Promise.all([goalsOf(this.prisma, accountId), activeDays(this.prisma, accountId), lessonsCompletedOn(this.prisma, accountId, today)]);
    const streak = streakOf(days, today);
    const range = monthRange(shown);
    const [streakRewarded, dailyRewarded] = await Promise.all([
      streak.startedOn ? awarded(this.prisma, accountId, [STREAK_GOAL_EVENT[goals.streakDays]], { streak_started_on: streak.startedOn }) : Promise.resolve(false),
      awarded(this.prisma, accountId, Object.values(DAILY_GOAL_EVENT), { day: today }),
    ]);
    return {
      today,
      timeZone: APP_TIME_ZONE,
      currentStreak: streak.current,
      longestStreak: streak.longest,
      streakStartedOn: streak.startedOn,
      lastActiveOn: streak.lastActiveOn,
      todayActive: streak.todayActive,
      streakGoal: { days: goals.streakDays, reached: streak.current >= goals.streakDays, rewarded: streakRewarded, options: STREAK_GOAL_VALUES },
      dailyGoal: { lessons: goals.dailyLessons, completedToday: lessons, reached: lessons >= goals.dailyLessons, rewarded: dailyRewarded, options: DAILY_GOAL_VALUES },
      calendar: { month: shown, activeDays: days.filter((d) => d >= range.from && d < range.to) },
    };
  }

}

/** The current streak and its days (YYYY-MM-DD), for the profile's goals block. */
export async function currentStreakOf(db: Db, accountId: bigint): Promise<{ current: number; days: string[] }> {
  const streak = streakOf(await activeDays(db, accountId), dayOf(new Date()));
  return { current: streak.current, days: streak.startedOn ? Array.from({ length: streak.current }, (_, i) => addDays(streak.startedOn!, i)) : [] };
}
