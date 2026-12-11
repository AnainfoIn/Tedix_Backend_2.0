import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RAILS_ATTEMPT_STATUS } from './competition-run';

type Db = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * The student's subject tier after a competition session ends: Rails SessionTierUpdateService, which Rails runs (through
 * SessionTierUpdateWorker) when it finalizes a Puzzle Mix or arena session (training, periodic, special). The 2.0 flows end
 * their sessions themselves, so they call this with the ended session, in the same transaction. Same rules and rows:
 * - each finished question (Rails attempt row) gives points for its subject (sub_category_id of its snapshot): 100 for a
 *   first-try correct answer, 60 - 10 x retries (10 at least) after a retry, 50 - 10 x retries (10 at least) with a hint,
 *   0 for Solution and Skip; Puzzle Mix only: up to 20 % less for the time taken (of 300 s);
 * - the session's percentage per subject = points / questions; the tier: 1 (80 %+), 2 (60 %+), 3 (40 %+), 4 (20 %+), else 5;
 * - student_subject_tiers (created at tier 3) takes the new tier, and tier_histories records the change, once per session
 *   and subject (its unique index): a session Rails also finalizes (FinalizeStaleSessionsWorker) is never counted twice.
 */
export const TIER_SOURCE = {
  arena: 'BxBlockEducationalGamification::ArenaSession',
  puzzleMix: 'BxBlockEducationalGamification::PuzzleMixSession',
} as const;
export type TierSource = keyof typeof TIER_SOURCE;

const RETRY_CORRECT_BASE = 60;
const HINT_BASE = 50;
const RETRY_STEP = 10;
const MIN_CORRECT_POINTS = 10;
const PUZZLE_MIX_TIME_LIMIT = 300;
const MAX_TIME_PENALTY = 0.2;
const THRESHOLDS: Array<[number, number]> = [[1, 80], [2, 60], [3, 40], [4, 20]];
export const DEFAULT_TIER = 3;

export interface TierAttempt {
  status: number;
  isRetry: boolean;
  retryCount: number;
  timeTaken: number;
}

/** Points of one finished question (Rails SessionTierUpdateService#points_for). */
export function pointsFor(a: TierAttempt, puzzleMix: boolean): number {
  const base =
    a.status === RAILS_ATTEMPT_STATUS.attempted
      ? a.isRetry
        ? Math.max(RETRY_CORRECT_BASE - RETRY_STEP * a.retryCount, MIN_CORRECT_POINTS)
        : 100
      : a.status === RAILS_ATTEMPT_STATUS.hint
        ? Math.max(HINT_BASE - RETRY_STEP * a.retryCount, MIN_CORRECT_POINTS)
        : 0;
  if (!puzzleMix || (a.status !== RAILS_ATTEMPT_STATUS.attempted && a.status !== RAILS_ATTEMPT_STATUS.hint)) return base;
  const ratio = Math.min(1, Math.max(0, a.timeTaken / PUZZLE_MIX_TIME_LIMIT));
  return base * (1 - MAX_TIME_PENALTY * ratio);
}

/** Rails StudentSubjectTier.tier_for. */
export const tierFor = (percentage: number) => THRESHOLDS.find(([, min]) => percentage >= min)?.[0] ?? 5;

/** Rails SessionTierUpdateService#change_type: a lower tier number is better. */
export const changeType = (oldTier: number, newTier: number) => (newTier < oldTier ? 'promoted' : newTier > oldTier ? 'demoted' : 'unchanged');

const logger = new Logger('SubjectTier');

/**
 * Updates the student's subject tiers after a session ended, inside the caller's transaction but behind a savepoint: a
 * failure here (e.g. no rights on the Rails tier tables) is logged and undone, never failing the call that ended the session.
 */
export async function afterSessionEnded(db: Db, source: TierSource, sessionId: bigint): Promise<void> {
  await db.$executeRaw`SAVEPOINT subject_tier`;
  try {
    await updateSubjectTiers(db, source, sessionId);
    await db.$executeRaw`RELEASE SAVEPOINT subject_tier`;
  } catch (e) {
    await db.$executeRaw`ROLLBACK TO SAVEPOINT subject_tier`;
    logger.error(`Subject tier not updated for ${TIER_SOURCE[source]} ${sessionId}: ${(e as Error).message}`);
  }
}

/** Updates the student's subject tiers from an ENDED session (a session still started is left alone, as Rails). */
export async function updateSubjectTiers(db: Db, source: TierSource, sessionId: bigint): Promise<void> {
  const puzzleMix = source === 'puzzleMix';
  const [session] = puzzleMix
    ? await db.$queryRaw<{ account_id: bigint; status: number }[]>`SELECT account_id, status FROM puzzle_mix_sessions WHERE id = ${sessionId}`
    : await db.$queryRaw<{ account_id: bigint; status: number }[]>`SELECT account_id, status FROM arena_sessions WHERE id = ${sessionId}`;
  if (!session || Number(session.status) === 0) return;
  const attempts = puzzleMix
    ? await db.$queryRaw<Array<{ sub: string | null; status: number; is_retry: boolean | null; retry_count: number | null; time_taken_in_seconds: number | null }>>`
        SELECT question_bank_snapshot->'attributes'->>'sub_category_id' AS sub, status, is_retry, retry_count, time_taken_in_seconds
        FROM puzzle_mix_attempts WHERE puzzle_mix_session_id = ${sessionId}`
    : await db.$queryRaw<Array<{ sub: string | null; status: number; is_retry: boolean | null; retry_count: number | null; time_taken_in_seconds: number | null }>>`
        SELECT question_bank_snapshot->'attributes'->>'sub_category_id' AS sub, status, is_retry, retry_count, time_taken_in_seconds
        FROM arena_attempts WHERE arena_session_id = ${sessionId}`;
  const stats = new Map<number, { points: number; questions: number }>();
  for (const a of attempts) {
    const sub = Number(a.sub ?? 0);
    if (!Number.isSafeInteger(sub) || sub <= 0) continue;
    const s = stats.get(sub) ?? { points: 0, questions: 0 };
    s.questions += 1;
    s.points += pointsFor({ status: Number(a.status), isRetry: !!a.is_retry, retryCount: Number(a.retry_count ?? 0), timeTaken: Number(a.time_taken_in_seconds ?? 0) }, puzzleMix);
    stats.set(sub, s);
  }
  if (!stats.size) return;
  const valid = await db.$queryRaw<{ id: bigint }[]>`SELECT id FROM sub_categories WHERE id = ANY(${[...stats.keys()]}::bigint[])`;
  for (const { id } of valid) {
    const s = stats.get(Number(id))!;
    const percentage = s.points / s.questions;
    // One at a time per student and subject (2.0 calls); the row lock below also waits for a Rails update in progress.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`subject-tier:${session.account_id}:${id}`}))`;
    await db.$executeRaw`
      INSERT INTO student_subject_tiers (account_id, sub_category_id, tier, created_at, updated_at)
      SELECT ${session.account_id}, ${id}, ${DEFAULT_TIER}, ${NOW}, ${NOW}
      WHERE NOT EXISTS (SELECT 1 FROM student_subject_tiers WHERE account_id = ${session.account_id} AND sub_category_id = ${id})`;
    const [tier] = await db.$queryRaw<{ id: bigint; tier: number | null }[]>`
      SELECT id, tier FROM student_subject_tiers WHERE account_id = ${session.account_id} AND sub_category_id = ${id} ORDER BY id LIMIT 1 FOR UPDATE`;
    const [done] = await db.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM tier_histories WHERE source_type = ${TIER_SOURCE[source]} AND source_id = ${sessionId} AND sub_category_id = ${id}`;
    if (done.n > 0) continue;
    const oldTier = tier.tier ?? DEFAULT_TIER;
    const newTier = tierFor(percentage);
    await db.$executeRaw`UPDATE student_subject_tiers SET tier = ${newTier}, updated_at = ${NOW} WHERE id = ${tier.id}`;
    await db.$executeRaw`
      INSERT INTO tier_histories (account_id, sub_category_id, source_type, source_id, old_tier, new_tier, change_type, session_questions, session_points, percentage, created_at, updated_at)
      VALUES (${session.account_id}, ${id}, ${TIER_SOURCE[source]}, ${sessionId}, ${oldTier}, ${newTier}, ${changeType(oldTier, newTier)}, ${s.questions},
              ${Math.round(s.points * 100) / 100}, ${Math.round(percentage * 100) / 100}, ${NOW}, ${NOW})`;
  }
}
