import { Prisma } from '@prisma/client';
import { STRETCH_CAP_SECONDS } from '../common/session-clock';
import { ENDED, EndedReason, WEEKLY_STATUS } from './weekly-challenge.rules';

type Db = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * Ending a Weekly Challenge session, shared by the app API (the student exits, a clock runs out, the challenge was found
 * closed) and the admin (closing a challenge ends its open sessions at once). The time since the session's time mark is
 * credited to the exercise on screen (`seconds`), then the session gets its Rails status and why it ended. Only a session
 * still started changes: a session already ended (another device, a second call) is left as it is.
 */
export async function endSession(db: Db, sessionId: bigint, reason: EndedReason, seconds: number): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE weekly_challenge_sessions SET status = ${ENDED[reason]}, completed_at = ${NOW}, ended_reason = ${reason}, paused_at = NULL,
      last_activity_at = ${NOW}, updated_at = ${NOW}
    WHERE id = ${sessionId} AND status = ${WEEKLY_STATUS.started}`;
  if (!n) return false;
  if (seconds > 0) {
    await db.$executeRaw`
      UPDATE weekly_challenge_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM weekly_challenge_session_items WHERE weekly_challenge_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped') ORDER BY position LIMIT 1)`;
  }
  return true;
}

/**
 * An admin closed the challenge: every session still in progress ends now as challenge_closed, its answers, XP and time
 * kept (the stretch on screen is credited, at most STRETCH_CAP_SECONDS; nothing while paused). Returns how many ended.
 */
export async function closeChallengeSessions(db: Db, challengeId: bigint): Promise<number> {
  const open = await db.$queryRaw<{ id: bigint; credit: number }[]>`
    SELECT id, CASE WHEN paused_at IS NOT NULL THEN 0
      ELSE LEAST(${STRETCH_CAP_SECONDS}, GREATEST(0, EXTRACT(EPOCH FROM (${NOW} - COALESCE(last_activity_at, started_at, ${NOW})))))::int END AS credit
    FROM weekly_challenge_sessions WHERE weekly_challenge_id = ${challengeId} AND status = ${WEEKLY_STATUS.started} AND flow_version = 2
    ORDER BY id FOR UPDATE`;
  let ended = 0;
  for (const s of open) if (await endSession(db, s.id, 'challenge_closed', s.credit)) ended++;
  return ended;
}
