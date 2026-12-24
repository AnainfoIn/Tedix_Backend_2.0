import { Prisma } from '@prisma/client';
import { DbChange } from '../../common/db-changes';
import { APP_TIME_ZONE } from '../../common/time-zone';
import { STRETCH_CAP_SECONDS } from '../common/session-clock';
import { PUZZLE_TARGET_CORRECT } from '../puzzle-mix/puzzle-mix.rules';
import { TRAINING_TARGET_CORRECT } from '../training-arena/training-arena.rules';

/**
 * Where the statistics come from: one entry per table of sessions, so a new activity is added here (and nowhere else) with
 * its own rule of what beating it means.
 *
 * A session of the 2.0 app (`flow_version` set) is read from its items: one row per question, with the active time the server
 * counted (common/session-clock.ts), finished or not. A session of the old app has only answer rows (`*_attempts`). A session is read
 * from one of the two, never both: 2.0 writes answer rows too, for finished questions.
 */
export interface StatsSource {
  sessions: string;
  items: string;
  attempts: string;
  /** The session's id in `items` and `attempts`. */
  sessionId: string;
  /** The db change that added `items` and `flow_version`; before it every session is an old one. */
  change: DbChange;
  /** What beating it means (completed, with this many right answers); null: it is never a "challenge". */
  beaten: { correct: number | 'all'; only?: string } | null;
}

export const STATS_SOURCES: StatsSource[] = [
  { sessions: 'lesson_sessions', items: 'lesson_session_items', attempts: 'lesson_attempts', sessionId: 'lesson_session_id', change: 'lessonFlow', beaten: null },
  {
    sessions: 'puzzle_mix_sessions', items: 'puzzle_mix_session_items', attempts: 'puzzle_mix_attempts', sessionId: 'puzzle_mix_session_id', change: 'puzzleMix',
    beaten: { correct: PUZZLE_TARGET_CORRECT },
  },
  {
    // Training Arena, Periodic Arena and Special Arena: the time of all three, but only Training Arena is a challenge (its
    // Shadow's rule). The other two are Competitions in the app.
    sessions: 'arena_sessions', items: 'arena_session_items', attempts: 'arena_attempts', sessionId: 'arena_session_id', change: 'trainingArena',
    beaten: { correct: TRAINING_TARGET_CORRECT, only: 's.arena_type = 0 AND s.campaign_id IS NULL' },
  },
  {
    sessions: 'weekly_challenge_sessions', items: 'weekly_challenge_session_items', attempts: 'weekly_challenge_attempts', sessionId: 'weekly_challenge_session_id',
    change: 'weeklyChallengeFlow', beaten: { correct: 'all' },
  },
];
export const LESSONS = STATS_SOURCES[0];

/** Session status completed, the same number in every table. */
const COMPLETED = 1;
/** Old answer rows: 0 right without a hint, 1 right after a hint (2 Solution, 3 Skip). */
const RIGHT = 't.status IN (0, 1)';
/** Old answer rows: the question they are about; the row itself when the old app did not say. */
const QUESTION = `COALESCE(t.question_bank_snapshot->>'id', 'row-' || t.id)`;
/** The India-time day of a UTC wall-clock column (Rails) and of a timestamptz (2.0 items). */
const dayOfUtc = (column: string) => `to_char((${column}) AT TIME ZONE 'UTC' AT TIME ZONE '${APP_TIME_ZONE}', 'YYYY-MM-DD')`;
const dayOfInstant = (column: string) => `to_char((${column}) AT TIME ZONE '${APP_TIME_ZONE}', 'YYYY-MM-DD')`;

const union = (parts: Prisma.Sql[]) => Prisma.join(parts, ' UNION ALL ');

/** Which sources have their 2.0 tables. */
export type Has20 = (s: StatsSource) => boolean;
/** `only20` / `onlyOld`: the condition that keeps the sessions of one app. */
const onlyOld = (s: StatsSource, has: Has20) => (has(s) ? 'AND s.flow_version IS NULL' : '');

/**
 * Active seconds per day (`day`, `seconds`).
 * - 2.0: the time of each question, on the day it was finished (not finished: when it was last worked on). Already limited by
 *   the server's clock, pauses and lost pauses included, so nothing is added or cut here.
 * - Old app: the time sent with each answer, at most STRETCH_CAP_SECONDS (as the 2.0 clock) and at most the time since the answer
 *   before it (or the start of the session): the old app saved some answers twice, seconds apart, with the same time.
 */
export function secondsPerDay(accountId: bigint, has: Has20): Prisma.Sql {
  const parts = STATS_SOURCES.flatMap((s) => {
    const old = Prisma.sql`
      SELECT ${Prisma.raw(dayOfUtc('r.at'))} AS day, LEAST(r.taken, GREATEST(0, ROUND(EXTRACT(EPOCH FROM r.at - r.before))))::int AS seconds
        FROM (SELECT t.created_at AS at, LEAST(${STRETCH_CAP_SECONDS}::int, GREATEST(0, COALESCE(t.time_taken_in_seconds, 0))) AS taken,
                     LAG(t.created_at, 1, COALESCE(s.started_at, s.created_at)) OVER (PARTITION BY s.id ORDER BY t.created_at, t.id) AS before
                FROM ${Prisma.raw(s.sessions)} s JOIN ${Prisma.raw(s.attempts)} t ON t.${Prisma.raw(s.sessionId)} = s.id
               WHERE s.account_id = ${accountId} ${Prisma.raw(onlyOld(s, has))}) r`;
    if (!has(s)) return [old];
    return [
      old,
      Prisma.sql`
      SELECT ${Prisma.raw(dayOfInstant('COALESCE(i.closed_at, i.updated_at)'))} AS day, i.time_spent_seconds AS seconds
        FROM ${Prisma.raw(s.sessions)} s JOIN ${Prisma.raw(s.items)} i ON i.${Prisma.raw(s.sessionId)} = s.id
       WHERE s.account_id = ${accountId} AND s.flow_version IS NOT NULL AND (i.time_spent_seconds > 0 OR i.attempts > 0 OR i.closed_at IS NOT NULL)`,
    ];
  });
  return Prisma.sql`SELECT day, SUM(seconds)::int AS seconds FROM (${union(parts)}) x GROUP BY day`;
}

/** Challenges beaten per day (`day`, `count`): completed runs with the right answers their source asks for. */
export function beatenPerDay(accountId: bigint, has: Has20): Prisma.Sql {
  const parts = STATS_SOURCES.flatMap((s) => {
    if (!s.beaten) return [];
    const enough = s.beaten.correct === 'all' ? 'r.asked > 0 AND r.correct = r.asked' : `r.correct >= ${s.beaten.correct}`;
    const run = (rows: string, version: string) => Prisma.sql`
      SELECT ${Prisma.raw(dayOfUtc('s.completed_at'))} AS day FROM ${Prisma.raw(s.sessions)} s CROSS JOIN LATERAL (${Prisma.raw(rows)}) r
       WHERE s.account_id = ${accountId} AND s.status = ${COMPLETED} AND s.completed_at IS NOT NULL
         ${Prisma.raw(version)} ${Prisma.raw(s.beaten!.only ? `AND ${s.beaten!.only}` : '')} AND ${Prisma.raw(enough)}`;
    const old = run(
      `SELECT COUNT(DISTINCT ${QUESTION}) AS asked, COUNT(DISTINCT ${QUESTION}) FILTER (WHERE ${RIGHT}) AS correct FROM ${s.attempts} t WHERE t.${s.sessionId} = s.id`,
      onlyOld(s, has),
    );
    if (!has(s)) return [old];
    return [
      old,
      run(`SELECT COUNT(*) AS asked, COUNT(*) FILTER (WHERE i.state = 'correct') AS correct FROM ${s.items} i WHERE i.${s.sessionId} = s.id`, 'AND s.flow_version IS NOT NULL'),
    ];
  });
  return Prisma.sql`SELECT day, COUNT(*)::int AS count FROM (${union(parts)}) x GROUP BY day`;
}

/**
 * Completed Lesson sessions (`lessonId`, `day`, `firstTry`, `total`), what their grade is made of.
 * - 2.0: as the result screen: the exercises right without a wrong answer, of the session's graded exercises.
 * - Old app: each exercise once, by its first answer row, of the exercises the session had.
 */
export function lessonsDone(accountId: bigint, has: Has20): Prisma.Sql {
  const select = (first: string, rows: string, version: string) => Prisma.sql`
    SELECT s.lesson_id::text AS "lessonId", ${Prisma.raw(dayOfUtc('s.completed_at'))} AS day, r.first_try::int AS "firstTry", ${Prisma.raw(first)}::int AS total
      FROM lesson_sessions s CROSS JOIN LATERAL (${Prisma.raw(rows)}) r
     WHERE s.account_id = ${accountId} AND s.status = ${COMPLETED} AND s.completed_at IS NOT NULL ${Prisma.raw(version)}`;
  const old = select(
    'GREATEST(COALESCE(s.lesson_total_questions, 0), r.asked)',
    `SELECT COUNT(*) AS asked, COUNT(*) FILTER (WHERE a.right_away) AS first_try
       FROM (SELECT DISTINCT ON (${QUESTION}) (t.status = 0 AND COALESCE(t.retry_count, 0) = 0 AND t.is_retry IS NOT TRUE) AS right_away
               FROM lesson_attempts t WHERE t.lesson_session_id = s.id ORDER BY ${QUESTION}, t.created_at, t.id) a`,
    onlyOld(LESSONS, has),
  );
  if (!has(LESSONS)) return old;
  const now = select(
    'COALESCE(s.lesson_total_questions, 0)',
    `SELECT COUNT(*) FILTER (WHERE i.gradable AND i.state = 'correct' AND i.retry_count = 0) AS first_try FROM lesson_session_items i WHERE i.lesson_session_id = s.id`,
    'AND s.flow_version IS NOT NULL',
  );
  return union([old, now]);
}
