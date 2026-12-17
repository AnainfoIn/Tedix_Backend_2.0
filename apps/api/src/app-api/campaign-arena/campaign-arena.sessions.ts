import { Prisma } from '@prisma/client';
import { clockCredit, ClockEnd, clockRemaining, CreditMode } from '../common/challenge-clock';
import { afterSessionEnded } from '../common/subject-tier';
import { ARENA_STATUS, CAMPAIGN_FLOW_VERSION, CAMPAIGN_TIME_LIMIT_SECONDS, ENDED, EndedReason } from './campaign-arena.rules';

type Db = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
/** What the challenge clock (common/challenge-clock.ts) needs of an arena session: SQL columns of `s` (arena_sessions) and `c` (campaigns). */
export const ARENA_CLOCK_COLUMNS = Prisma.sql`(s.paused_at IS NOT NULL) AS clock_paused,
  GREATEST(0, EXTRACT(EPOCH FROM (${NOW} - COALESCE(s.last_activity_at, s.started_at, ${NOW}))))::int AS gap_seconds,
  (SELECT COALESCE(SUM(i.time_spent_seconds), 0) FROM arena_session_items i WHERE i.arena_session_id = s.id)::int AS used_seconds,
  FLOOR(EXTRACT(EPOCH FROM (c.to_date - ${NOW})))::int AS window_left`;
export interface ArenaClockRow {
  clock_paused: boolean;
  gap_seconds: number;
  used_seconds: number;
  window_left: number;
}
const REASON: Record<ClockEnd, EndedReason> = { time_limit: 'time_limit', window: 'campaign_ended', closed: 'campaign_closed' };
const clockOf = (s: ArenaClockRow, closed: boolean) => ({
  closed,
  usedSeconds: s.used_seconds,
  limitSeconds: CAMPAIGN_TIME_LIMIT_SECONDS,
  windowLeft: s.window_left,
  gapSeconds: s.gap_seconds,
  paused: s.clock_paused,
});

/**
 * The seconds to credit now and why the session must end (null: it goes on), by the challenge clock: 5 minutes of active
 * time (paused time never counts; `away`: 60 s of the time away at most) and the campaign's end (real time).
 */
export function arenaCredit(s: ArenaClockRow, closed: boolean, mode: CreditMode): { seconds: number; end: EndedReason | null } {
  const c = clockCredit(clockOf(s, closed), mode);
  return { seconds: c.seconds, end: c.end ? REASON[c.end] : null };
}

/** Seconds left as the app shows them (active time, never past the campaign's end). */
export const arenaRemaining = (s: ArenaClockRow) => clockRemaining(clockOf(s, false));

/**
 * Ending a Periodic / Special Arena session, shared by the app API (exit, a clock ran out, the campaign was found closed),
 * the results (campaign-results.service.ts) and the admin (closing a campaign ends its sessions at once). The seconds the
 * clock counted (`seconds`) are credited to the question on screen, then the session gets its Rails status and why it
 * ended. The campaign's end gives the time it ended (not when it was noticed). Only a session still started changes.
 */
export async function endArenaSession(db: Db, sessionId: bigint, reason: EndedReason, seconds: number): Promise<boolean> {
  const at = reason === 'campaign_ended' ? Prisma.sql`LEAST(${NOW}, (SELECT c.to_date FROM campaigns c WHERE c.id = arena_sessions.campaign_id))` : NOW;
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
 * their 5 minutes of active time were already used up), answers, XP and time kept. Nobody is calling, so the time since a
 * session's mark is time away: 60 s of it at most, nothing while paused. Its results are built by campaign-results.service.ts,
 * which also ends old Rails sessions. Returns how many ended.
 */
export async function closeCampaignSessions(db: Db, campaignId: bigint): Promise<number> {
  const open = await db.$queryRaw<(ArenaClockRow & { id: bigint })[]>`
    SELECT s.id, ${ARENA_CLOCK_COLUMNS}
    FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id
    WHERE s.campaign_id = ${campaignId} AND s.status = ${ARENA_STATUS.started} AND s.flow_version = ${CAMPAIGN_FLOW_VERSION}
    ORDER BY s.id FOR UPDATE OF s`;
  let ended = 0;
  for (const s of open) {
    // "End now" moves to_date to now: the admin's closing is the reason, unless the 5 minutes were used up before.
    const credit = arenaCredit(s, true, 'away');
    if (await endArenaSession(db, s.id, credit.end === 'time_limit' ? 'time_limit' : 'campaign_closed', credit.seconds)) ended++;
  }
  return ended;
}
