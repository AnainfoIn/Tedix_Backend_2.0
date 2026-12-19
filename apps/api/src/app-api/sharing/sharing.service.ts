import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { XpService } from '../xp/xp.service';
import { eventKeyOf, FLOWS, RAILS_SHARE_TYPE, rewardKeyOf, ShareFlow, ShareType } from './sharing.rules';

type Row = Record<string, any>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

export interface ShareRequest {
  requestId: string;
  type: ShareType;
  flow: ShareFlow;
  sessionId: number;
  exerciseId?: number;
}

/**
 * Shares from the app (sharing.rules.ts): saved in Rails' share_records (Rails columns filled as Rails writes them, plus
 * db change 021's request_id, flow, session_id, exercise_id, reward_key), XP given once per item with XpService, serialised
 * per student so two taps or two devices never give the XP twice.
 */
@Injectable()
export class SharingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly xp: XpService,
  ) {}

  async share(accountId: bigint, body: ShareRequest) {
    if (!(await hasDbChange(this.prisma, 'shares'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Sharing needs database change 021 (share_records.request_id, reward_key...).');
    }
    const flow = FLOWS[body.flow];
    const exerciseId = body.type === 'EXERCISE_IMAGE' ? BigInt(body.exerciseId!) : null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`share:${accountId}`}))`;
      // The same request again: its first answer (a different share with the same id is refused).
      const [again] = await tx.$queryRaw<Row[]>`
        SELECT r.id, r.flow, r.session_id, r.exercise_id, r.share_record_type, r.account_event_point_id, ap.xp, e.xp AS base_xp
        FROM share_records r
        LEFT JOIN bx_block_educational_gamification_accounts_event_points ap ON ap.id = r.account_event_point_id
        LEFT JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
        WHERE r.account_id = ${accountId} AND r.request_id = ${body.requestId}::uuid`;
      if (again) {
        const same = again.flow === body.flow && Number(again.session_id) === body.sessionId && Number(again.share_record_type) === RAILS_SHARE_TYPE[body.type]
          && (again.exercise_id == null ? exerciseId === null : BigInt(again.exercise_id) === exerciseId);
        if (!same) throw new AppError(409, 'REQUEST_ID_REUSED');
        const rewarded = again.account_event_point_id != null;
        return this.answer(again.id, body, exerciseId, rewarded, !rewarded, rewarded ? Number(again.base_xp ?? 0) : 0, rewarded ? Number(again.xp ?? 0) : 0, true);
      }

      // The session: the student's own, of this flow; a result only once it is finished; an image of one of its exercises.
      const [session] = await tx.$queryRaw<Row[]>`
        SELECT s.id, s.status, ${flow.sessions === 'lesson_sessions' ? Prisma.sql`s.lesson_id` : Prisma.sql`NULL::bigint`} AS lesson_id,
          ${flow.sessions === 'weekly_challenge_sessions' ? Prisma.sql`s.weekly_challenge_id` : Prisma.sql`NULL::bigint`} AS weekly_challenge_id,
          ${flow.sessions === 'arena_sessions' ? Prisma.sql`s.campaign_id` : Prisma.sql`NULL::bigint`} AS campaign_id
        FROM ${Prisma.raw(flow.sessions)} s
        WHERE s.id = ${BigInt(body.sessionId)} AND s.account_id = ${accountId}
          ${flow.arenaType !== undefined ? Prisma.sql`AND s.arena_type = ${flow.arenaType}` : Prisma.empty}`;
      if (!session) throw new AppError(404, 'NOT_FOUND', 'Session not found for this flow');
      let microLessonId: bigint | null = null;
      if (exerciseId !== null) {
        const [item] = await tx.$queryRaw<Row[]>`
          SELECT micro_lesson_id FROM ${Prisma.raw(flow.items)} WHERE ${Prisma.raw(flow.itemColumn)} = ${session.id} AND exercise_id = ${exerciseId} ORDER BY position LIMIT 1`;
        if (!item) throw new AppError(404, 'NOT_FOUND', 'This exercise is not in the session');
        microLessonId = item.micro_lesson_id;
      } else if (Number(session.status) === 0) {
        throw new AppError(409, 'SESSION_NOT_COMPLETED', 'The result can be shared once the session is finished');
      }

      const rewardKey = rewardKeyOf(body.type, body.flow, body.sessionId, exerciseId);
      const [done] = await tx.$queryRaw<Row[]>`
        SELECT 1 FROM share_records WHERE account_id = ${accountId} AND reward_key = ${rewardKey} AND account_event_point_id IS NOT NULL LIMIT 1`;
      const railsSession = (column: string) => (flow.railsSessionColumn === column ? session.id : null);
      const [row] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO share_records (account_id, share_record_type, flow_type, challenge_type, lesson_id, micro_lesson_id,
          lesson_session_id, puzzle_mix_session_id, arena_session_id, weekly_challenge_id, campaign_id,
          request_id, flow, session_id, exercise_id, reward_key, created_at, updated_at)
        VALUES (${accountId}, ${RAILS_SHARE_TYPE[body.type]}, ${flow.flowType}, ${flow.challengeType}, ${session.lesson_id}, ${microLessonId},
          ${railsSession('lesson_session_id')}, ${railsSession('puzzle_mix_session_id')}, ${railsSession('arena_session_id')},
          ${session.weekly_challenge_id}, ${session.campaign_id},
          ${body.requestId}::uuid, ${body.flow}, ${BigInt(body.sessionId)}, ${exerciseId}, ${done ? null : rewardKey}, ${NOW}, ${NOW})
        RETURNING id`;
      if (done) return this.answer(row.id, body, exerciseId, false, true, 0, 0, false);
      const award = await this.xp.award(
        tx, accountId, eventKeyOf(body.type, body.flow),
        { source_type: 'ShareRecord', source_id: Number(row.id), share_type: body.type.toLowerCase(), flow: body.flow, session_id: body.sessionId, ...(exerciseId !== null ? { exercise_id: Number(exerciseId) } : {}), source: 'app_v2' },
        null,
      );
      if (award.accountsEventPointId) {
        await tx.$executeRaw`UPDATE share_records SET account_event_point_id = ${award.accountsEventPointId}, updated_at = ${NOW} WHERE id = ${row.id}`;
      }
      const rewarded = !!award.accountsEventPointId;
      return this.answer(row.id, body, exerciseId, rewarded, false, award.baseXp, award.creditedXp, false);
    });
  }

  private answer(id: bigint, b: ShareRequest, exerciseId: bigint | null, rewarded: boolean, alreadyRewarded: boolean, xpAwarded: number, xpCredited: number, replayed: boolean) {
    return {
      shareId: Number(id), type: b.type, flow: b.flow, sessionId: b.sessionId, exerciseId: exerciseId === null ? null : Number(exerciseId),
      rewarded, alreadyRewarded, xpAwarded: rewarded ? xpAwarded : 0, xpCredited: rewarded ? xpCredited : 0, replayed,
    };
  }
}
