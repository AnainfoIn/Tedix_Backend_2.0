import { Prisma } from '@prisma/client';
import { STRETCH_CAP_SECONDS } from '../common/session-clock';
import { afterSessionEnded } from '../common/subject-tier';
import { ARENA_STATUS, CAMPAIGN_FLOW_VERSION, CAMPAIGN_TIME_LIMIT_SECONDS, ENDED, EndedReason } from './campaign-arena.rules';

type Db = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * Ending a Periodic / Special Arena session, shared by the app API (exit, a clock ran out, the campaign was found closed),
 * the results (campaign-results.service.ts) and the admin (closing a campaign ends its sessions at once). The time since the
 * session's time mark is credited to the question on screen, then the session gets its Rails status and why it ended. A
 * clock that ran out gives the time it ran out (not when it was noticed). Only a session still started changes.
 */
export async function endArenaSession(db: Db, sessionId: bigint, reason: EndedReason, seconds: number): Promise<boolean> {
  const clock = reason === 'time_limit' || reason === 'campaign_ended';
  const at = clock
    ? Prisma.sql`LEAST(${NOW}, started_at + interval '${Prisma.raw(String(CAMPAIGN_TIME_LIMIT_SECONDS))} seconds', (SELECT c.to_date FROM campaigns c WHERE c.id = arena_sessions.campaign_id))`
    : NOW;
  const n = await db.$executeRaw`
    UPDATE arena_sessions SET status = ${ENDED[reason]}, completed_at = ${at}, ended_reason = ${reason}, paused_at = NULL,
      last_activity_at = ${NOW}, updated_at = ${NOW}
    WHERE id = ${sessionId} AND status = ${ARENA_STATUS.started}`;
  if (!n) return false;
  await tierAfterAttempt(db, sessionId);
  if (seconds > 0) {
    await db.$executeRaw`
      UPDATE arena_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM arena_session_items WHERE arena_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped') ORDER BY position LIMIT 1)`;
  }
  return true;
}

/**
 * The subject tiers (1 to 5) after an attempt: only the student's FIRST one of the campaign counts, the next ones repeat
 * questions whose solutions were already shown. (The first session of the campaign, so it also works before change 018.)
 */
export async function tierAfterAttempt(db: Db, sessionId: bigint): Promise<void> {
  const [row] = await db.$queryRaw<{ again: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM arena_sessions b WHERE b.account_id = s.account_id AND b.campaign_id = s.campaign_id AND b.id < s.id) AS again
    FROM arena_sessions s WHERE s.id = ${sessionId}`;
  if (row && !row.again) await afterSessionEnded(db, 'arena', sessionId);
}

/**
 * A campaign was closed (or ended early) by an admin: its 2.0 sessions in progress end now (campaign_closed; time_limit when
 * their 5 minutes were already over), answers, XP and time kept. Its results are built by campaign-results.service.ts, which also ends old Rails sessions. Returns how many ended.
 */
export async function closeCampaignSessions(db: Db, campaignId: bigint): Promise<number> {
  const open = await db.$queryRaw<{ id: bigint; credit: number; timed_out: boolean }[]>`
    SELECT id, started_at + interval '${Prisma.raw(String(CAMPAIGN_TIME_LIMIT_SECONDS))} seconds' <= ${NOW} AS timed_out, CASE WHEN paused_at IS NOT NULL THEN 0
      ELSE LEAST(${STRETCH_CAP_SECONDS}, GREATEST(0, EXTRACT(EPOCH FROM (${NOW} - COALESCE(last_activity_at, started_at, ${NOW})))))::int END AS credit
    FROM arena_sessions WHERE campaign_id = ${campaignId} AND status = ${ARENA_STATUS.started} AND flow_version = ${CAMPAIGN_FLOW_VERSION}
    ORDER BY id FOR UPDATE`;
  let ended = 0;
  for (const s of open) if (await endArenaSession(db, s.id, s.timed_out ? 'time_limit' : 'campaign_closed', s.credit)) ended++;
  return ended;
}
