import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { afterSessionEnded } from '../common/subject-tier';
import { randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError, fieldError } from '../common/app-error';
import { formatTime } from '../common/question-plan';
import { ContentVersionsService } from '../lesson/content-versions.service';
import { MixedQuestion, mixAvailabilityOf, planMix, planRun, RunAvailability, RunPool, rngOf } from '../common/question-plan';
import { loadRunPool } from '../common/run-content';
import { actionFingerprint, applyAction, awardCorrect, CLOSED_STATES, currentOf, replayOf, RunItemRow, RunTables, saveItem, writeRailsAttempt } from '../common/competition-run';
import { exerciseState, progressOf, sessionFields } from '../common/exercise-session';
import { CLOCK_COLUMNS, creditForCall, creditOnResume } from '../common/session-clock';
import { ExerciseContent } from '../lesson/exercise-content';
import { correctAnswerOf } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, toPublic, withImages } from '../lesson/public-view';
import { ShadowRewardService } from '../rewards/shadow-reward.service';
import { XpService } from '../xp/xp.service';
import {
  lessonSetOf,
  PUZZLE_DAY_TIME_ZONE,
  PUZZLE_FLOW_VERSION,
  PUZZLE_MAX_LESSONS,
  PUZZLE_QUESTION_COUNT,
  PUZZLE_STATUS,
  PUZZLE_STATUS_NAME,
  PUZZLE_TARGET_CORRECT,
  ShadowBlock,
  shadowOf,
} from './puzzle-mix.rules';
import { afterLearningCompleted, CompletionGoals } from '../streak/streak.service';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Row = Record<string, any>;

export type PuzzleAction = 'answer' | 'hint' | 'solution' | 'skip';

export { SHADOW_FALLBACK_XP } from '../rewards/shadow-reward.service';
const CLOSED = CLOSED_STATES;
const TABLES: RunTables = { sessions: 'puzzle_mix_sessions', items: 'puzzle_mix_session_items', attempts: 'puzzle_mix_attempts', sessionColumn: 'puzzle_mix_session_id', attemptColumn: 'puzzle_mix_attempt_id' };
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

interface SessionRow {
  id: bigint;
  account_id: bigint;
  /** The first lesson of the run (Rails requires one); all of them are in puzzle_mix_session_lessons. */
  lesson_id: bigint;
  status: number;
  started_at: Date | null;
  completed_at: Date | null;
  total_questions: number | null;
  shadow_unlocked: boolean | null;
  flow_version: number | null;
  language_id: bigint | null;
  ended_reason: string | null;
  paused_at: Date | null;
  /** Seconds since the time mark (last_activity_at), by the database clock (common/session-clock). */
  gap_seconds: number;
}
/** A question of the run: the shared exercise row (common/competition-run) and its lesson (null: made before 017, the session's). */
interface ItemRow extends RunItemRow {
  lesson_id: bigint | null;
}
/** A lesson of a run, in curriculum order, with its number of questions. */
interface LessonRow {
  lesson_id: bigint;
  name: string | null;
  planned_questions: number;
}
/** The day a run's Shadow counts for (India time), as a date, when that day ends, and whether it has not ended yet. */
interface DayRow {
  day: string;
  next_at: Date;
  running: boolean;
}
/** What the summary shows of the run's Shadow, and what its claim needs. */
interface ShadowState {
  view: {
    earned: boolean;
    unlocked: boolean;
    canClaim: boolean;
    lessonUnlocked: boolean;
    blockedReason: ShadowBlock | null;
    lessonsUsedToday: number[];
    availableAt: string | null;
  };
  /** The lessons a claim uses up, and the day it counts for. */
  free: bigint[];
  day: string;
}

// target_correct and question_count (008) are no longer read or written: the 5 and the 10 are rules of the flow.
const SESSION_COLUMNS = Prisma.sql`id, account_id, lesson_id, status, started_at, completed_at, total_questions, shadow_unlocked, flow_version, language_id,
  ended_reason, ${CLOCK_COLUMNS}`;
const DAY = PUZZLE_DAY_TIME_ZONE;
const ITEM_COLUMNS = Prisma.sql`id, position, micro_lesson_id, exercise_id, content_version_id, seed, generated, state, attempts, retry_count, hint_used,
  step_progress, final_answer, final_correct, xp_awarded, time_spent_seconds, last_request_id, last_response, lesson_id`;

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const sessionClosed = (s: SessionRow) =>
  new AppError(409, 'SESSION_CLOSED', s.status === PUZZLE_STATUS.completed ? 'This Puzzle Mix is completed.' : 'This Puzzle Mix has ended. Start it again.');

/** Rails PuzzleMixSession#formatted_time: "4m 5s". */
export { formatTime };

/**
 * Puzzle Mix: the Challenge exercises of 1 to 5 lessons of a unit, asked back to back until 5 are answered
 * correctly. Same building blocks as the lesson flow (frozen content versions, opaque option keys,
 * grading on the server, retries, requestId idempotency, XP service), with Puzzle Mix's own rules:
 * the lessons share the 10 questions equally and take turns, one run in progress per selection of lessons,
 * questions in a fixed order, no time limit (active time counted by the server clock, paused time excluded),
 * the run ends by itself at 5 correct answers (completed) or when its questions are used up (exited), and a
 * completed run gives a Shadow, each lesson once a day. Rails tables are written in the Rails format
 * (puzzle_mix_sessions, puzzle_mix_attempts, account_shadows), so Rails reports, Shadows and analytics keep working.
 */
@Injectable()
export class PuzzleMixService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: ContentVersionsService,
    private readonly xp: XpService,
    private readonly storage: StorageService,
    private readonly shadows: ShadowRewardService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  private secret(): string {
    const secret = this.env.app.jwtSecret;
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Puzzle Mix is not configured on the server (APP_JWT_SECRET).');
    return secret;
  }

  private keys(i: Pick<ItemRow, 'seed'>, content: ExerciseContent) {
    return new OptionKeys(content, this.secret(), i.seed);
  }

  private async ready() {
    for (const change of ['puzzleMix', 'sessionTime', 'puzzleMixLessons'] as const) {
      if (!(await hasDbChange(this.prisma, change))) {
        throw new AppError(503, 'NEEDS_DB_CHANGE', 'Puzzle Mix needs database changes 007, 008, 011 and 017 (puzzle_mix_session_items, paused_at, puzzle_mix_session_lessons).');
      }
    }
  }

  // ------------------------------------------------------------------ lessons

  /**
   * The lessons of a unit (from the curriculum) as Puzzle Mix sees them: whether a run of 10 can be made of it alone
   * (`availability`, the same rule as start: Challenge exercises of all its micro lessons, Templates to make up
   * the rest), whether it can be picked in a mix (`selectable`: at least one usable question), whether its Shadow was
   * used today, and the runs in progress. Any grade of the user's country.
   */
  async lessons(accountId: bigint, unitId: number) {
    await this.ready();
    const country = await this.countryOf(this.prisma, accountId);
    const [unit] = await this.prisma.$queryRaw<Row[]>`
      SELECT u.id, u.name FROM bx_block_profile_units u
      WHERE u.id = ${unitId} AND EXISTS (SELECT 1 FROM bx_block_profile_lessons l WHERE l.unit_id = u.id AND (${country}::bigint IS NULL OR l.country_id = ${country}))`;
    if (!unit) throw notFound('Unit');
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT l.id, l.name, l.position,
        (EXISTS (SELECT 1 FROM puzzle_mix_session_lessons x WHERE x.account_id = ${accountId} AND x.lesson_id = l.id AND x.shadow_day IS NOT NULL)
          OR EXISTS (SELECT 1 FROM puzzle_mix_sessions s WHERE s.account_id = ${accountId} AND s.lesson_id = l.id AND s.shadow_unlocked = true)) AS shadow_unlocked,
        (SELECT COUNT(*)::int FROM puzzle_mix_sessions s WHERE s.account_id = ${accountId} AND s.status = ${PUZZLE_STATUS.completed}
          AND (s.lesson_id = l.id OR EXISTS (SELECT 1 FROM puzzle_mix_session_lessons x
                                             WHERE x.puzzle_mix_session_id = s.id AND x.lesson_id = l.id AND x.planned_questions > 0))) AS completed_runs
      FROM bx_block_profile_lessons l
      WHERE l.unit_id = ${unitId} AND (${country}::bigint IS NULL OR l.country_id = ${country})
      ORDER BY l.position NULLS LAST, l.id`;
    const ids = rows.map((l) => BigInt(l.id));
    const [account] = await this.prisma.$queryRaw<{ app_language_id: bigint | null }[]>`SELECT app_language_id FROM accounts WHERE id = ${accountId}`;
    const pools = await Promise.all(ids.map(async (id) => (await loadRunPool(this.prisma, [id], account?.app_language_id ?? null, PUZZLE_QUESTION_COUNT)).pool));
    const active = await this.prisma.$queryRaw<Array<{ id: bigint; lesson_id: bigint; lesson_set: string | null }>>`
      SELECT id, lesson_id, lesson_set FROM puzzle_mix_sessions WHERE account_id = ${accountId} AND status = ${PUZZLE_STATUS.started} AND flow_version = ${PUZZLE_FLOW_VERSION}
        AND lesson_id = ANY(${ids}::bigint[]) ORDER BY id DESC`;
    // Several selections can each have a run in progress; a lesson's own activeSessionId is the run of that lesson alone.
    const activeSessions = active.map((a) => ({ sessionId: Number(a.id), lessonIds: (a.lesson_set ?? String(a.lesson_id)).split(',').map(Number) }));
    const activeOf = new Map(activeSessions.filter((a) => a.lessonIds.length === 1).map((a) => [a.lessonIds[0], a.sessionId]));
    const today = await this.dayOf(this.prisma, null);
    const used = await this.usedOn(this.prisma, accountId, ids, today.day, null);
    return {
      unit: { id: Number(unit.id), name: unit.name },
      exerciseCount: PUZZLE_QUESTION_COUNT,
      maxLessons: PUZZLE_MAX_LESSONS,
      lessons: rows.map((l, i) => {
        const { lessons: _one, ...own } = this.availability([ids[i]], [pools[i]], null);
        const usedToday = used.has(String(l.id));
        return {
          id: Number(l.id),
          name: l.name,
          position: l.position ?? null,
          ...own,
          selectable: pools[i].exercises.length > 0 || pools[i].fillTemplates.length > 0,
          shadowUnlocked: !!l.shadow_unlocked,
          shadowUsedToday: usedToday,
          shadowAvailableAt: usedToday ? today.next_at.toISOString() : null,
          completedRuns: l.completed_runs,
          activeSessionId: activeOf.get(Number(l.id)) ?? null,
        };
      }),
      activeSessions,
    };
  }

  // ------------------------------------------------------------------ sessions

  /** A run of one lesson: startMix with that lesson alone. */
  start(accountId: bigint, lessonId: bigint, restart: boolean) {
    return this.startMix(accountId, [lessonId], restart);
  }

  /**
   * Resumes the user's run of this selection of lessons (in any order), or starts one with its 10 questions planned
   * and frozen (common/question-plan: one lesson planRun, several planMix). One run in progress per selection; runs of
   * other selections are left as they are, each resumable, even when they share lessons. Resuming clears the pause:
   * the time away is not counted (a run left active because its pause call never arrived gets LOST_PAUSE_CREDIT_SECONDS
   * at most). A new run ends an old Rails run of its lessons still started (`replaced`) and, with `restart`, the 2.0 one
   * of the same selection (`restarted`). A selection where no run can be made is not an error: `availability.status`
   * says why, `session` is null, and nothing is changed. A run already started is resumed even if its lessons have
   * changed since: its questions are frozen.
   */
  async startMix(accountId: bigint, requested: bigint[], restart: boolean) {
    const ids = lessonSetOf(requested);
    if (!ids.length) throw fieldError('lessonIds', 'Choose at least one lesson');
    if (ids.length > PUZZLE_MAX_LESSONS) throw fieldError('lessonIds', `Choose at most ${PUZZLE_MAX_LESSONS} lessons`);
    await this.ready();
    this.secret();
    const lessonSet = ids.join(',');
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`puzzle-mix:${accountId}:${lessonSet}`}))`;
        const open = await tx.$queryRaw<SessionRow[]>`
          SELECT ${SESSION_COLUMNS} FROM puzzle_mix_sessions WHERE account_id = ${accountId} AND status = ${PUZZLE_STATUS.started}
            AND ((flow_version = ${PUZZLE_FLOW_VERSION} AND COALESCE(lesson_set, lesson_id::text) = ${lessonSet})
              OR (flow_version IS DISTINCT FROM ${PUZZLE_FLOW_VERSION} AND lesson_id = ANY(${ids}::bigint[])))
          ORDER BY id DESC FOR UPDATE`;
        const resumable = restart ? undefined : open.find((s) => s.flow_version === PUZZLE_FLOW_VERSION);
        const endOthers = async () => {
          for (const s of open) {
            const reason = s.flow_version === PUZZLE_FLOW_VERSION ? 'restarted' : 'replaced';
            await tx.$executeRaw`
              UPDATE puzzle_mix_sessions SET status = ${PUZZLE_STATUS.exited}, completed_at = ${NOW}, ended_reason = ${reason}, paused_at = NULL, updated_at = ${NOW}
              WHERE id = ${s.id}`;
            await afterSessionEnded(tx, 'puzzleMix', s.id);
          }
        };
        if (resumable) {
          const credit = creditOnResume({ pausedAt: resumable.paused_at, gapSeconds: resumable.gap_seconds });
          await this.creditCurrent(tx, resumable.id, credit.seconds);
          await tx.$executeRaw`UPDATE puzzle_mix_sessions SET paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${resumable.id}`;
          const rows = await this.runLessons(tx, resumable, await this.items(tx, resumable.id));
          return { sessionId: resumable.id, resumed: true, availability: this.availability(rows.map((l) => l.lesson_id), null, rows.map((l) => l.planned_questions)) };
        }

        const [account] = await tx.$queryRaw<{ app_language_id: bigint | null; country_id: bigint | null }[]>`
          SELECT a.app_language_id, p.country_id FROM accounts a
          LEFT JOIN LATERAL (SELECT country_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
          WHERE a.id = ${accountId}`;
        if (!account) throw new AppError(401, 'SESSION_REVOKED');
        const languageId = account.app_language_id;
        const found = await tx.$queryRaw<{ id: bigint; country_id: bigint | null; unit_id: bigint | null }[]>`
          SELECT id, country_id, unit_id FROM bx_block_profile_lessons WHERE id = ANY(${ids}::bigint[]) ORDER BY position NULLS LAST, id`;
        // Lessons of another country are not offered by the curriculum and answer like a missing lesson.
        const lessons = found.filter((l) => account.country_id == null || String(l.country_id) === String(account.country_id));
        if (lessons.length !== ids.length) throw notFound('Lesson');
        if (lessons.length > 1 && lessons.some((l) => l.unit_id == null || String(l.unit_id) !== String(lessons[0].unit_id))) {
          throw fieldError('lessonIds', 'Choose lessons of the same unit');
        }
        const lessonIds = lessons.map((l) => BigInt(l.id));
        const pools: RunPool[] = [];
        for (const id of lessonIds) pools.push((await loadRunPool(tx, [id], languageId, PUZZLE_QUESTION_COUNT)).pool);
        if (mixAvailabilityOf(pools, PUZZLE_QUESTION_COUNT) !== 'AVAILABLE') return { sessionId: null, resumed: false, availability: this.availability(lessonIds, pools, null) };

        await endOthers();
        const random = rngOf(randomInt(1, 2 ** 31 - 1));
        const plan: MixedQuestion[] =
          pools.length === 1 ? planRun(pools[0], random, PUZZLE_QUESTION_COUNT).map((q) => ({ ...q, lesson: 0 })) : planMix(pools, random, PUZZLE_QUESTION_COUNT);
        const planned = lessonIds.map((_, i) => plan.filter((q) => q.lesson === i).length);
        // The lesson Rails reads is the first one that has a question in the run.
        const first = lessonIds[Math.max(0, planned.findIndex((n) => n > 0))];
        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO puzzle_mix_sessions (account_id, lesson_id, total_questions, status, started_at, shadow_unlocked, created_at, updated_at,
                                           flow_version, language_id, last_activity_at, lesson_set)
          VALUES (${accountId}, ${first}, 0, ${PUZZLE_STATUS.started}, ${NOW}, false, ${NOW}, ${NOW},
                  ${PUZZLE_FLOW_VERSION}, ${languageId}, ${NOW}, ${lessonSet})
          RETURNING id`;
        for (const [i, id] of lessonIds.entries()) {
          await tx.$executeRaw`
            INSERT INTO puzzle_mix_session_lessons (puzzle_mix_session_id, account_id, lesson_id, position, planned_questions)
            VALUES (${session.id}, ${accountId}, ${id}, ${i + 1}, ${planned[i]})`;
        }
        for (const [index, q] of plan.entries()) {
          const versionId = await this.versions.idFor(tx, 'exercise', q.content.exerciseId, languageId ?? 0n, q.content);
          await tx.$executeRaw`
            INSERT INTO puzzle_mix_session_items (puzzle_mix_session_id, position, micro_lesson_id, exercise_id, content_version_id, seed, generated, lesson_id)
            VALUES (${session.id}, ${index + 1}, ${q.content.microLessonId}, ${q.content.exerciseId}, ${versionId}, ${q.seed},
                    ${q.generated ? JSON.stringify(q.generated) : null}::jsonb, ${lessonIds[q.lesson]})`;
        }
        return { sessionId: session.id, resumed: false, availability: this.availability(lessonIds, pools, planned) };
      },
      { timeout: 30_000 },
    );
    const { availability } = outcome;
    if (outcome.sessionId == null) return { availability, session: null, exercises: [] };
    return { availability, ...(await this.view(accountId, outcome.sessionId, outcome.resumed)) };
  }

  /**
   * The availability of a selection for Puzzle Mix (`pools` null: a run in progress is resumed, nothing counted).
   * `challengeExercises`: usable Challenge exercises (each asked once); `fillTemplates`: the Templates that make
   * the rest of the 10 (`fillFrom`: Challenge Templates, or a lesson's other Templates when it has none). The totals
   * of the selection, then the same per lesson with its questions in the run (`planned`, 0 when nothing was started).
   */
  private availability(lessonIds: bigint[], pools: RunPool[] | null, planned: number[] | null) {
    const availability: RunAvailability = pools ? mixAvailabilityOf(pools, PUZZLE_QUESTION_COUNT) : 'AVAILABLE';
    const sum = (of: (p: RunPool) => number) => (pools ? pools.reduce((n, p) => n + of(p), 0) : null);
    return {
      lessonId: Number(lessonIds[0]),
      availability,
      available: availability === 'AVAILABLE',
      challengeExercises: sum((p) => p.exercises.length),
      fillTemplates: sum((p) => p.fillTemplates.length),
      fillFrom: pools?.find((p) => p.fillFrom === 'challenge')?.fillFrom ?? pools?.find((p) => p.fillFrom)?.fillFrom ?? null,
      lessons: lessonIds.map((id, i) => ({
        lessonId: Number(id),
        planned: planned?.[i] ?? 0,
        challengeExercises: pools ? pools[i].exercises.length : null,
        fillTemplates: pools ? pools[i].fillTemplates.length : null,
        fillFrom: pools ? pools[i].fillFrom : null,
      })),
    };
  }

  /** The user's latest run (any status), as Rails puzzle_mix/current_session; null when there is none. */
  async current(accountId: bigint) {
    await this.ready();
    const [row] = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM puzzle_mix_sessions WHERE account_id = ${accountId} AND flow_version = ${PUZZLE_FLOW_VERSION} ORDER BY id DESC LIMIT 1`;
    return row ? this.view(accountId, row.id) : null;
  }

  /** The run with its questions (public content only) and each question's state. */
  async view(accountId: bigint, sessionId: bigint, resumed = false) {
    await this.ready();
    const session = await this.ownSession(this.prisma, accountId, sessionId);
    const items = await this.items(this.prisma, sessionId);
    const contents = await this.contents(items);
    const images = await this.imageLinks([...contents.values()]);
    return {
      session: { ...(await this.summary(this.prisma, session, items)), resumed },
      exercises: items.map((i) => this.itemView(session, i, contents.get(String(i.id))!, images)),
    };
  }

  /** Leave the run early. XP already earned stays; the Shadow can't be claimed (Rails session_exit). */
  async exit(accountId: bigint, sessionId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      if (session.status !== PUZZLE_STATUS.started) throw sessionClosed(session);
      await this.creditCurrent(tx, sessionId, creditForCall({ pausedAt: session.paused_at, gapSeconds: session.gap_seconds }).seconds);
      await tx.$executeRaw`
        UPDATE puzzle_mix_sessions SET status = ${PUZZLE_STATUS.exited}, completed_at = ${NOW}, ended_reason = 'exited', paused_at = NULL, last_activity_at = ${NOW},
          updated_at = ${NOW} WHERE id = ${sessionId}`;
      await afterSessionEnded(tx, 'puzzleMix', sessionId);
      const done = await this.ownSession(tx, accountId, sessionId);
      return this.summary(tx, done, await this.items(tx, sessionId));
    });
  }

  /**
   * Pause (the app went to the background, or the Puzzle Mix screen was left): the time since the last call is
   * counted to the current question, then the clock stops. Never an error for a paused or ended run (it answers
   * the run as it is). Only the start call resumes.
   */
  async pause(accountId: bigint, sessionId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      if (session.status === PUZZLE_STATUS.started && !session.paused_at) {
        await this.creditCurrent(tx, sessionId, creditForCall({ pausedAt: null, gapSeconds: session.gap_seconds }).seconds);
        await tx.$executeRaw`UPDATE puzzle_mix_sessions SET paused_at = ${NOW}, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      }
      const now = await this.ownSession(tx, accountId, sessionId);
      return this.summary(tx, now, await this.items(tx, sessionId));
    });
  }

  /** Adds server-counted seconds to the current question (the first not finished). */
  private async creditCurrent(tx: Tx, sessionId: bigint, seconds: number) {
    if (seconds <= 0) return;
    await tx.$executeRaw`
      UPDATE puzzle_mix_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM puzzle_mix_session_items WHERE puzzle_mix_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped') ORDER BY position LIMIT 1)`;
  }

  // ------------------------------------------------------------------ questions

  /**
   * One action on the current question of the run (the first not finished), named by its `exerciseId`
   * (a Template can come back later in the run with other values: the id always means the current one). `answer` is
   * graded here; a wrong answer adds a retry; Hint, Solution and Skip only after a wrong answer.
   * Closing a question writes its Rails puzzle_mix_attempts row and the XP; the 5th correct answer
   * completes the run, and the last question without 5 correct ends it. A repeated requestId returns
   * the first response without acting again.
   */
  async act(accountId: bigint, sessionId: bigint, exerciseId: number, action: PuzzleAction, body: { requestId: string; answer?: unknown; timeSpentSeconds?: number }) {
    await this.ready();
    const fingerprint = actionFingerprint(action, body.answer);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      // A Template can be asked more than once in a run, with other values: exerciseId names the current
      // question (the first not finished); a repeated requestId finds the question it was sent for.
      const rows = await tx.$queryRaw<ItemRow[]>`
        SELECT ${ITEM_COLUMNS} FROM puzzle_mix_session_items WHERE puzzle_mix_session_id = ${sessionId} AND exercise_id = ${exerciseId} ORDER BY position FOR UPDATE`;
      if (!rows.length) throw notFound('Exercise in this Puzzle Mix');
      const replay = replayOf(rows, body.requestId, fingerprint);
      if (replay) return { response: replay, content: null };
      if (session.status !== PUZZLE_STATUS.started) throw sessionClosed(session);
      if (session.paused_at) throw new AppError(409, 'SESSION_PAUSED', 'This Puzzle Mix is paused: open it again (start) to continue.');
      const all = await this.items(tx, sessionId);
      const item = currentOf(all, rows);
      const lessonId = item.lesson_id ?? session.lesson_id;

      const content = item.generated ?? (await this.versions.get<ExerciseContent>(tx, [item.content_version_id])).get(String(item.content_version_id))!;
      const keys = this.keys(item, content);
      // The server's clock: the stretch since the last call belongs to this question (the app sends no time).
      const { seconds } = creditForCall({ pausedAt: null, gapSeconds: session.gap_seconds });
      const next: ItemRow = { ...item, time_spent_seconds: item.time_spent_seconds + seconds };
      const { result, extra } = await applyAction(item, next, action, body.answer, content, keys, (c) => this.imageLinks(c));

      // Closing: the Rails attempt row first, then the XP with its id in the metadata, then xp_earned (as Rails).
      let award = { baseXp: 0, creditedXp: 0, accountsEventPointId: null as bigint | null };
      let attemptId: bigint | null = null;
      if (CLOSED.has(next.state)) {
        attemptId = await writeRailsAttempt(tx, TABLES, session.id, lessonId, true, item, content, next);
        award = await awardCorrect(tx, this.xp, TABLES, accountId, attemptId, next, (isRetry) => ({
          source_type: 'PuzzleMixAttempt',
          source_id: Number(attemptId),
          session_id: Number(sessionId),
          competition_type: 'puzzle_mix',
          lesson_id: Number(lessonId),
          is_retry: isRetry,
          source: 'app_v2',
          exercise_id: Number(item.exercise_id),
          position: item.position,
        }));
        next.xp_awarded = award.baseXp;
      }

      // The run ends by itself: 5 correct (completed), or every question finished without them (exited).
      const merged = all.map((i) => (i.id === item.id ? next : i));
      const correct = merged.filter((i) => i.state === 'correct').length;
      const target = PUZZLE_TARGET_CORRECT;
      let ended: SessionRow = session;
      let goals: CompletionGoals | null = null;
      if (CLOSED.has(next.state)) {
        if (correct >= target) {
          await tx.$executeRaw`
            UPDATE puzzle_mix_sessions SET status = ${PUZZLE_STATUS.completed}, completed_at = ${NOW}, ended_reason = 'completed', updated_at = ${NOW} WHERE id = ${sessionId}`;
          ended = { ...session, status: PUZZLE_STATUS.completed, ended_reason: 'completed', completed_at: new Date() };
          goals = await afterLearningCompleted(tx, this.xp, accountId, 'puzzle_mix');
        } else if (merged.every((i) => CLOSED.has(i.state))) {
          await tx.$executeRaw`
            UPDATE puzzle_mix_sessions SET status = ${PUZZLE_STATUS.exited}, completed_at = ${NOW}, ended_reason = 'out_of_questions', updated_at = ${NOW} WHERE id = ${sessionId}`;
          ended = { ...session, status: PUZZLE_STATUS.exited, ended_reason: 'out_of_questions', completed_at: new Date() };
        }
        if (ended !== session) await afterSessionEnded(tx, 'puzzleMix', sessionId);
      }
      if (attemptId != null) ended = { ...ended, total_questions: (session.total_questions ?? 0) + 1 };

      const response: Row = {
        result,
        exercise: this.state(next, keys),
        xpAwarded: award.baseXp,
        xpCredited: award.creditedXp,
        goals,
        ...extra,
        session: await this.summary(tx, ended, merged),
      };
      await saveItem(tx, TABLES, item, next, award, attemptId, action, body.requestId, fingerprint, response);
      await tx.$executeRaw`UPDATE puzzle_mix_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return { response, content };
    });
    return outcome.response;
  }

  // ------------------------------------------------------------------ shadow

  /**
   * The reward of a completed run: the next Shadow to unlock (or 50 XP when every Shadow is already unlocked), as
   * Rails ShadowsController#unlock. Each lesson once a day: the claim uses up the run's lessons that are still unused on
   * the day the run was completed (rules: shadowOf). The 50 XP are given once a day per student.
   */
  async claimShadow(accountId: bigint, sessionId: bigint) {
    await this.ready();
    const out = await this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      // Serialises the student's claims (two runs sharing a lesson, on two devices); the unique index is the last guard.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`puzzle-mix-shadow:${accountId}`}))`;
      if (session.status !== PUZZLE_STATUS.completed) throw new AppError(409, 'SESSION_NOT_COMPLETED', 'Complete the Puzzle Mix first: the Shadow is the reward for 5 correct answers.');
      const items = await this.items(tx, sessionId);
      const lessons = await this.runLessons(tx, session, items);
      const shadow = await this.shadowState(tx, session, items, lessons);
      const availableAt = shadow.view.availableAt;
      const refused = (reason: ShadowBlock, message: string) =>
        new AppError(409, reason === 'no_correct_answer' ? 'SHADOW_NOT_EARNED' : 'SHADOW_ALREADY_UNLOCKED', message, {
          reason: [reason],
          ...(availableAt && reason !== 'session' ? { shadowAvailableAt: [availableAt] } : {}),
        });
      const dailyXp = () => refused('daily_xp', 'Every Shadow is already unlocked, and the XP given instead was already claimed that day.');
      switch (shadow.view.blockedReason) {
        case 'session':
          throw refused('session', 'The Shadow of this Puzzle Mix was already claimed.');
        case 'lesson_today':
          throw refused('lesson_today', 'The lessons of this Puzzle Mix already gave a Shadow that day.');
        case 'no_correct_answer':
          throw refused('no_correct_answer', 'The Shadow needs a correct answer in a lesson that has not given one that day.');
        case 'daily_xp':
          throw dailyXp();
      }
      const unlock = await this.shadows.unlockNext(tx, accountId, { type: 'PuzzleMixSession', id: sessionId });
      // Another flow may have taken the last Shadow meanwhile: the daily limit of the XP still holds (all is undone).
      if (unlock.reward === 'xp' && (await this.xpTakenOn(tx, accountId, shadow.day))) throw dailyXp();
      for (const lessonId of shadow.free) {
        const at = lessons.findIndex((l) => l.lesson_id === lessonId);
        await tx.$executeRaw`
          INSERT INTO puzzle_mix_session_lessons (puzzle_mix_session_id, account_id, lesson_id, position, planned_questions, shadow_day, shadow_reward)
          VALUES (${sessionId}, ${accountId}, ${lessonId}, ${at + 1}, ${lessons[at].planned_questions}, ${shadow.day}::date, ${unlock.reward})
          ON CONFLICT (puzzle_mix_session_id, lesson_id) DO UPDATE SET shadow_day = EXCLUDED.shadow_day, shadow_reward = EXCLUDED.shadow_reward, updated_at = now()`;
      }
      await tx.$executeRaw`UPDATE puzzle_mix_sessions SET shadow_unlocked = true, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return unlock;
    });
    return this.shadows.present(out);
  }

  /** The day a run counts for: the one it was completed (or ended) on, today while it is started; `sessionId` null: today. */
  private async dayOf(db: Db, sessionId: bigint | null): Promise<DayRow> {
    const [row] = await db.$queryRaw<DayRow[]>`
      SELECT d.day::text AS day, ((d.day + 1)::timestamp AT TIME ZONE ${DAY}) AS next_at, now() < ((d.day + 1)::timestamp AT TIME ZONE ${DAY}) AS running
      FROM (SELECT (COALESCE((SELECT completed_at FROM puzzle_mix_sessions WHERE id = ${sessionId}::bigint) AT TIME ZONE 'UTC', now()) AT TIME ZONE ${DAY})::date AS day) d`;
    return row;
  }

  /**
   * The lessons (of `lessonIds`) that gave the student a Shadow on `day` in a run other than `except`. Runs without rows in
   * puzzle_mix_session_lessons (Rails, or the code before 017) count by their one lesson.
   */
  private async usedOn(db: Db, accountId: bigint, lessonIds: bigint[], day: string, except: bigint | null): Promise<Set<string>> {
    const rows = await db.$queryRaw<{ lesson_id: bigint }[]>`
      SELECT l.lesson_id FROM puzzle_mix_session_lessons l
      WHERE l.account_id = ${accountId} AND l.shadow_day = ${day}::date AND l.lesson_id = ANY(${lessonIds}::bigint[]) AND l.puzzle_mix_session_id IS DISTINCT FROM ${except}::bigint
      UNION
      SELECT s.lesson_id FROM puzzle_mix_sessions s
      WHERE s.account_id = ${accountId} AND s.shadow_unlocked = true AND s.lesson_id = ANY(${lessonIds}::bigint[]) AND s.id IS DISTINCT FROM ${except}::bigint
        AND ((COALESCE(s.completed_at, s.updated_at) AT TIME ZONE 'UTC') AT TIME ZONE ${DAY})::date = ${day}::date
        AND NOT EXISTS (SELECT 1 FROM puzzle_mix_session_lessons x WHERE x.puzzle_mix_session_id = s.id)`;
    return new Set(rows.map((r) => String(r.lesson_id)));
  }

  /** Whether a Puzzle Mix claim of that day already gave the XP of a student who has every Shadow. */
  private async xpTakenOn(db: Db, accountId: bigint, day: string): Promise<boolean> {
    const [row] = await db.$queryRaw<{ taken: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM puzzle_mix_session_lessons WHERE account_id = ${accountId} AND shadow_day = ${day}::date AND shadow_reward = 'xp') AS taken`;
    return !!row?.taken;
  }

  private async shadowState(db: Db, session: SessionRow, items: ItemRow[], lessons: LessonRow[]): Promise<ShadowState> {
    const { day, next_at, running } = await this.dayOf(db, session.id);
    const asked = lessons.filter((l) => l.planned_questions > 0);
    const used = await this.usedOn(db, session.account_id, asked.map((l) => l.lesson_id), day, session.id);
    const unlocked = !!session.shadow_unlocked;
    const completed = session.status === PUZZLE_STATUS.completed;
    const correct = (id: bigint) => items.filter((i) => i.state === 'correct' && (i.lesson_id ?? session.lesson_id) === id).length;
    const { free, block } = shadowOf(lessons.map((l) => ({ lessonId: l.lesson_id, planned: l.planned_questions, correct: correct(l.lesson_id) })), used);
    let blockedReason: ShadowBlock | null = null;
    if (completed) {
      blockedReason = unlocked ? 'session' : block;
      if (!blockedReason && !(await this.shadows.anyLeft(db, session.account_id)) && (await this.xpTakenOn(db, session.account_id, day))) blockedReason = 'daily_xp';
    }
    const lessonUnlocked = unlocked || !free.length;
    return {
      view: {
        // Puzzle Mix completes at 5 correct answers, so a completed run has earned it.
        earned: completed,
        unlocked,
        canClaim: completed && !blockedReason,
        lessonUnlocked,
        blockedReason,
        lessonsUsedToday: asked.filter((l) => unlocked || used.has(String(l.lesson_id))).map((l) => Number(l.lesson_id)),
        availableAt: (lessonUnlocked || blockedReason === 'daily_xp') && running ? next_at.toISOString() : null,
      },
      free,
      day,
    };
  }

  // ------------------------------------------------------------------ helpers

  /** The lessons of a run in curriculum order; a run made before 017 has its one lesson. */
  private async runLessons(db: Db, session: SessionRow, items: ItemRow[]): Promise<LessonRow[]> {
    const rows = await db.$queryRaw<LessonRow[]>`
      SELECT x.lesson_id, l.name, x.planned_questions FROM puzzle_mix_session_lessons x LEFT JOIN bx_block_profile_lessons l ON l.id = x.lesson_id
      WHERE x.puzzle_mix_session_id = ${session.id} ORDER BY x.position`;
    if (rows.length) return rows;
    const [lesson] = await db.$queryRaw<{ name: string | null }[]>`SELECT name FROM bx_block_profile_lessons WHERE id = ${session.lesson_id}`;
    return [{ lesson_id: session.lesson_id, name: lesson?.name ?? null, planned_questions: items.length }];
  }

  private async summary(db: Db, session: SessionRow, items: ItemRow[]) {
    const lessons = await this.runLessons(db, session, items);
    const shadow = await this.shadowState(db, session, items, lessons);
    const progress = progressOf(items);
    const target = PUZZLE_TARGET_CORRECT;
    return {
      ...sessionFields(
        {
          id: session.id,
          status: PUZZLE_STATUS_NAME[session.status] ?? 'exited',
          started: session.status === PUZZLE_STATUS.started,
          ended_reason: session.ended_reason,
          paused_at: session.paused_at,
          started_at: session.started_at,
          completed_at: session.completed_at,
          language_id: session.language_id,
        },
        items,
      ),
      lessonId: Number(session.lesson_id),
      lessonIds: lessons.map((l) => Number(l.lesson_id)),
      lessons: lessons.map((l) => {
        const { answered, correct } = progressOf(items.filter((i) => (i.lesson_id ?? session.lesson_id) === l.lesson_id));
        return { lessonId: Number(l.lesson_id), name: l.name ?? '', planned: l.planned_questions, answered, correct };
      }),
      xpEarned: items.reduce((s, i) => s + (i.xp_awarded ?? 0), 0),
      targetCorrect: target,
      progress: { ...progress, stillPossible: progress.correct + progress.remaining >= target },
      shadow: shadow.view,
    };
  }

  private state(i: ItemRow, keys: OptionKeys) {
    return exerciseState(i, keys.steps(i.step_progress));
  }

  private itemView(session: SessionRow, i: ItemRow, content: ExerciseContent, images: ImageLinks) {
    const keys = this.keys(i, content);
    return {
      ...this.state(i, keys),
      lessonId: Number(i.lesson_id ?? session.lesson_id),
      microLessonId: Number(i.micro_lesson_id),
      template: !!i.generated,
      gradable: true,
      content: toPublic(content, i.seed, images, keys),
      ...(CLOSED.has(i.state)
        ? {
            result: {
              finalAnswer: keys.answerOut(i.final_answer),
              correct: i.final_correct,
              solution: withImages(content.solution, content, images),
              correctAnswer: keys.answerOut(correctAnswerOf(content)),
            },
          }
        : {}),
    };
  }

  private async ownSession(db: Db, accountId: bigint, sessionId: bigint, lock = false): Promise<SessionRow> {
    const rows = lock
      ? await db.$queryRaw<SessionRow[]>`SELECT ${SESSION_COLUMNS} FROM puzzle_mix_sessions WHERE id = ${sessionId} AND account_id = ${accountId} FOR UPDATE`
      : await db.$queryRaw<SessionRow[]>`SELECT ${SESSION_COLUMNS} FROM puzzle_mix_sessions WHERE id = ${sessionId} AND account_id = ${accountId}`;
    // Another user's run and Rails runs (no frozen questions) answer like a missing one.
    if (!rows[0] || rows[0].flow_version !== PUZZLE_FLOW_VERSION) throw notFound('Puzzle Mix session');
    return rows[0];
  }

  private items(db: Db, sessionId: bigint) {
    return db.$queryRaw<ItemRow[]>`SELECT ${ITEM_COLUMNS} FROM puzzle_mix_session_items WHERE puzzle_mix_session_id = ${sessionId} ORDER BY position`;
  }

  private async contents(items: ItemRow[]) {
    const versions = await this.versions.get<ExerciseContent>(this.prisma, items.filter((i) => !i.generated).map((i) => i.content_version_id));
    return new Map(items.map((i) => [String(i.id), i.generated ?? versions.get(String(i.content_version_id))!]));
  }

  private async imageLinks(contents: ExerciseContent[]): Promise<ImageLinks> {
    const withBlob = contents.flatMap((c) => c.images.filter((i) => i.blobId != null));
    const urls = await this.storage.urlsForBlobs(withBlob.map((i) => i.blobId!));
    return new Map(withBlob.map((i) => [i.contentImageId, urls.get(String(i.blobId)) ?? null]));
  }

  private async countryOf(db: Db, accountId: bigint): Promise<bigint | null> {
    const [p] = await db.$queryRaw<{ country_id: bigint | null }[]>`
      SELECT country_id FROM bx_block_profile_profiles WHERE account_id = ${accountId} ORDER BY id LIMIT 1`;
    return p?.country_id ?? null;
  }
}

export { PUZZLE_QUESTION_COUNT, PUZZLE_TARGET_CORRECT };
