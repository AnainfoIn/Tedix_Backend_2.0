import { Prisma } from '@prisma/client';
import { FLOWS, ShareFlow } from '../shares-and-feedback/sharing.rules';
import { AppError } from './app-error';

type Db = Prisma.TransactionClient;

/** One session of one of the six flows (Lesson, Puzzle Mix, Weekly Challenge, Training, Periodic and Special Arena). */
export interface ActivitySession {
  id: bigint;
  flow: ShareFlow;
  /** Completed, left or out of time: its result screen can be shown. */
  finished: boolean;
  /**
   * What the student played, whatever the session: the lesson, the unit (Puzzle Mix, Training Arena), the weekly challenge or
   * the campaign (Periodic and Special Arena). XP for a result screen is given once per activity.
   */
  activityId: bigint;
  /** The Rails columns of share_records, ratings...: set for the flows that have them. */
  lessonId: bigint | null;
  weeklyChallengeId: bigint | null;
  campaignId: bigint | null;
}

/** The student's own session of this flow; 404 for a missing one, another flow's and another student's. */
export async function findActivitySession(tx: Db, accountId: bigint, flow: ShareFlow, sessionId: bigint): Promise<ActivitySession> {
  const { sessions, arenaType } = FLOWS[flow];
  const activity = {
    lesson_sessions: Prisma.sql`s.lesson_id`,
    puzzle_mix_sessions: Prisma.sql`(SELECT l.unit_id FROM bx_block_profile_lessons l WHERE l.id = s.lesson_id)`,
    weekly_challenge_sessions: Prisma.sql`s.weekly_challenge_id`,
    arena_sessions: arenaType === 0 ? Prisma.sql`s.unit_id` : Prisma.sql`s.campaign_id`,
  }[sessions];
  const [row] = await tx.$queryRaw<{ id: bigint; status: number; activity_id: bigint | null }[]>`
    SELECT s.id, s.status, ${activity} AS activity_id FROM ${Prisma.raw(sessions)} s
    WHERE s.id = ${sessionId} AND s.account_id = ${accountId} ${arenaType !== undefined ? Prisma.sql`AND s.arena_type = ${arenaType}` : Prisma.empty}`;
  if (!row || row.activity_id === null) throw new AppError(404, 'NOT_FOUND', 'Session not found for this flow');
  const activityId = BigInt(row.activity_id);
  return {
    id: row.id,
    flow,
    finished: Number(row.status) !== 0,
    activityId,
    lessonId: flow === 'lesson' ? activityId : null,
    weeklyChallengeId: flow === 'weekly_challenge' ? activityId : null,
    campaignId: flow === 'periodic_arena' || flow === 'special_arena' ? activityId : null,
  };
}

/** An exercise of the session, with its micro lesson and lesson; 404 when it is not one of its exercises. */
export async function findSessionExercise(tx: Db, session: ActivitySession, exerciseId: bigint): Promise<{ microLessonId: bigint | null; lessonId: bigint | null }> {
  const { items, itemColumn } = FLOWS[session.flow];
  const [item] = await tx.$queryRaw<{ micro_lesson_id: bigint | null; lesson_id: bigint | null }[]>`
    SELECT i.micro_lesson_id, m.lesson_id FROM ${Prisma.raw(items)} i
    LEFT JOIN bx_block_profile_micro_lessons m ON m.id = i.micro_lesson_id
    WHERE i.${Prisma.raw(itemColumn)} = ${session.id} AND i.exercise_id = ${exerciseId} ORDER BY i.position LIMIT 1`;
  if (!item) throw new AppError(404, 'NOT_FOUND', 'This exercise is not in the session');
  return { microLessonId: item.micro_lesson_id, lessonId: item.lesson_id };
}
