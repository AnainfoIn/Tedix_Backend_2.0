import { Prisma } from '@prisma/client';
import { STRETCH_CAP_SECONDS } from '../common/session-clock';
import { afterSessionEnded } from '../common/subject-tier';
import { ARENA_STATUS, CAMPAIGN_FLOW_VERSION, ENDED, EndedReason } from './campaign-arena.rules';

type Db = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * Ending a Periodic / Special Arena session, shared by the app API (exit, a clock ran out, the campaign was found closed)
 * and the admin (closing a campaign ends its sessions at once). The time since the session's time mark is credited to the
 * question on screen, then the session gets its Rails status and why it ended. Only a session still started changes.
 */
export async function endArenaSession(db: Db, sessionId: bigint, reason: EndedReason, seconds: number): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE arena_sessions SET status = ${ENDED[reason]}, completed_at = ${NOW}, ended_reason = ${reason}, paused_at = NULL,
      last_activity_at = ${NOW}, updated_at = ${NOW}
    WHERE id = ${sessionId} AND status = ${ARENA_STATUS.started}`;
  if (!n) return false;
  await afterSessionEnded(db, 'arena', sessionId);
  if (seconds > 0) {
    await db.$executeRaw`
      UPDATE arena_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM arena_session_items WHERE arena_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped') ORDER BY position LIMIT 1)`;
  }
  return true;
}

/**
 * A campaign was closed (or ended early) by an admin: its 2.0 sessions in progress end now (campaign_closed), answers, XP and
 * time kept. Rails sessions in progress are left to Rails (its FinalizeStaleSessionsWorker). Returns how many ended.
 */
export async function closeCampaignSessions(db: Db, campaignId: bigint): Promise<number> {
  const open = await db.$queryRaw<{ id: bigint; credit: number }[]>`
    SELECT id, CASE WHEN paused_at IS NOT NULL THEN 0
      ELSE LEAST(${STRETCH_CAP_SECONDS}, GREATEST(0, EXTRACT(EPOCH FROM (${NOW} - COALESCE(last_activity_at, started_at, ${NOW})))))::int END AS credit
    FROM arena_sessions WHERE campaign_id = ${campaignId} AND status = ${ARENA_STATUS.started} AND flow_version = ${CAMPAIGN_FLOW_VERSION}
    ORDER BY id FOR UPDATE`;
  let ended = 0;
  for (const s of open) if (await endArenaSession(db, s.id, 'campaign_closed', s.credit)) ended++;
  return ended;
}
