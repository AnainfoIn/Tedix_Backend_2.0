import { Prisma } from '@prisma/client';
import { clockCredit } from '../common/challenge-clock';
import { ENDED, EndedReason, WEEKLY_FLOW_VERSION, WEEKLY_STATUS, WEEKLY_TIME_LIMIT_SECONDS } from './weekly-challenge.rules';

type Db = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * Ending a Weekly Challenge session, shared by the app API (the student exits, a clock runs out, the challenge was found
 * closed) and the admin (closing a challenge ends its open sessions at once). The seconds counted by the challenge clock
 * (`seconds`, common/challenge-clock.ts) are credited to the exercise on screen, then the session gets its Rails status and
 * why it ended. Only a session still started changes: a session already ended (another device, a second call) is left as it is.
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
 * An admin closed the challenge: every session still in progress ends now as challenge_closed (time_limit when its active
 * time was already used up), its answers, XP and time kept. Nobody is calling, so the time since the session's mark is
 * time away: 60 s of it at most is credited, nothing while paused (common/challenge-clock.ts). Returns how many ended.
 */
export async function closeChallengeSessions(db: Db, challengeId: bigint): Promise<number> {
  const open = await db.$queryRaw<{ id: bigint; paused: boolean; gap_seconds: number; used_seconds: number; window_left: number }[]>`
    SELECT s.id, (s.paused_at IS NOT NULL) AS paused,
      GREATEST(0, EXTRACT(EPOCH FROM (${NOW} - COALESCE(s.last_activity_at, s.started_at, ${NOW}))))::int AS gap_seconds,
      (SELECT COALESCE(SUM(i.time_spent_seconds), 0) FROM weekly_challenge_session_items i WHERE i.weekly_challenge_session_id = s.id)::int AS used_seconds,
      FLOOR(EXTRACT(EPOCH FROM (w.week_end_date - ${NOW})))::int AS window_left
    FROM weekly_challenge_sessions s JOIN weekly_challenges w ON w.id = s.weekly_challenge_id
    WHERE s.weekly_challenge_id = ${challengeId} AND s.status = ${WEEKLY_STATUS.started} AND s.flow_version = ${WEEKLY_FLOW_VERSION}
    ORDER BY s.id FOR UPDATE OF s`;
  let ended = 0;
  for (const s of open) {
    const credit = clockCredit(
      { closed: true, usedSeconds: s.used_seconds, limitSeconds: WEEKLY_TIME_LIMIT_SECONDS, windowLeft: s.window_left, gapSeconds: s.gap_seconds, paused: s.paused },
      'away',
    );
    // The admin's closing is the reason, unless the 5 minutes were used up before.
    const reason: EndedReason = credit.end === 'time_limit' ? 'time_limit' : 'challenge_closed';
    if (await endSession(db, s.id, reason, credit.seconds)) ended++;
  }
  return ended;
}
