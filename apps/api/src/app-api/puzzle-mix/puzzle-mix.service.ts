import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { formatTime } from '../common/question-plan';
import { ContentVersionsService } from '../lesson/content-versions.service';
import { availabilityOf, planRun, RunAvailability, RunPool, rngOf } from '../common/question-plan';
import { loadRunPool } from '../common/run-content';
import { exerciseState, progressOf, sessionFields } from '../common/exercise-session';
import { CLOCK_COLUMNS, creditForCall, creditOnResume, RAILS_ATTEMPT_MAX_SECONDS } from '../common/session-clock';
import { EXERCISE_TYPES, ExerciseContent } from '../lesson/exercise-content';
import { AnswerShapeError, correctAnswerOf, grade, StepProgress } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, toPublic, withImages } from '../lesson/public-view';
import { ShadowRewardService } from '../rewards/shadow-reward.service';
import { XP_KEYS, XpService } from '../xp/xp.service';
import {
  PUZZLE_ATTEMPT_STATUS,
  PUZZLE_FLOW_VERSION,
  PUZZLE_QUESTION_COUNT,
  PUZZLE_STATUS,
  PUZZLE_STATUS_NAME,
  PUZZLE_TARGET_CORRECT,
} from './puzzle-mix.rules';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Row = Record<string, any>;

export type PuzzleAction = 'answer' | 'hint' | 'solution' | 'skip';

export { SHADOW_FALLBACK_XP } from '../rewards/shadow-reward.service';
const CLOSED = new Set(['correct', 'solution', 'skipped']);
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

interface SessionRow {
  id: bigint;
  account_id: bigint;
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
interface ItemRow {
  id: bigint;
  position: number;
  micro_lesson_id: bigint;
  exercise_id: bigint;
  content_version_id: bigint;
  seed: number;
  generated: ExerciseContent | null;
  state: string;
  attempts: number;
  retry_count: number;
  hint_used: boolean;
  step_progress: StepProgress | null;
  final_answer: unknown;
  final_correct: boolean | null;
  xp_awarded: number;
  time_spent_seconds: number;
  last_request_id: string | null;
  last_response: { fingerprint: string; response: Row } | null;
}

// target_correct and question_count (008) are no longer read or written: the 5 and the 10 are rules of the flow.
const SESSION_COLUMNS = Prisma.sql`id, account_id, lesson_id, status, started_at, completed_at, total_questions, shadow_unlocked, flow_version, language_id,
  ended_reason, ${CLOCK_COLUMNS}`;
const ITEM_COLUMNS = Prisma.sql`id, position, micro_lesson_id, exercise_id, content_version_id, seed, generated, state, attempts, retry_count, hint_used,
  step_progress, final_answer, final_correct, xp_awarded, time_spent_seconds, last_request_id, last_response`;

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const sessionClosed = (s: SessionRow) =>
  new AppError(409, 'SESSION_CLOSED', s.status === PUZZLE_STATUS.completed ? 'This Puzzle Mix is completed.' : 'This Puzzle Mix has ended. Start it again.');

/** Rails PuzzleMixSession#formatted_time: "4m 5s". */
export { formatTime };

/**
 * Puzzle Mix: the Challenge exercises of one lesson, asked back to back until 5 are answered
 * correctly. Same building blocks as the lesson flow (frozen content versions, opaque option keys,
 * grading on the server, retries, requestId idempotency, XP service), with Puzzle Mix's own rules:
 * one run in progress per lesson, questions in a fixed order, no time limit (active time counted by the
 * server clock, paused time excluded), the run ends by itself at
 * 5 correct answers (completed) or when its questions are used up (exited), and a Shadow is claimed
 * once per lesson. Rails tables are written in the Rails format (puzzle_mix_sessions,
 * puzzle_mix_attempts, account_shadows), so Rails reports, Shadows and analytics keep working.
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
    if (!(await hasDbChange(this.prisma, 'puzzleMix')) || !(await hasDbChange(this.prisma, 'sessionTime'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Puzzle Mix needs database changes 007, 008 and 011 (puzzle_mix_session_items, paused_at).');
    }
  }

  // ------------------------------------------------------------------ lessons

  /**
   * The lessons of a unit (from the curriculum) as Puzzle Mix sees them: whether a run of 10 can be made
   * (`availability`, the same rule as start: Challenge exercises of all its micro lessons, Templates to make
   * up the rest), whether its Shadow was already earned, and the run in progress. Any grade of the user's country.
   */
  async lessons(accountId: bigint, unitId: number) {
    const country = await this.countryOf(this.prisma, accountId);
    const [unit] = await this.prisma.$queryRaw<Row[]>`
      SELECT u.id, u.name FROM bx_block_profile_units u
      WHERE u.id = ${unitId} AND EXISTS (SELECT 1 FROM bx_block_profile_lessons l WHERE l.unit_id = u.id AND (${country}::bigint IS NULL OR l.country_id = ${country}))`;
    if (!unit) throw notFound('Unit');
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT l.id, l.name, l.position,
        EXISTS (SELECT 1 FROM puzzle_mix_sessions s WHERE s.account_id = ${accountId} AND s.lesson_id = l.id AND s.shadow_unlocked = true) AS shadow_unlocked,
        (SELECT COUNT(*)::int FROM puzzle_mix_sessions s WHERE s.account_id = ${accountId} AND s.lesson_id = l.id AND s.status = ${PUZZLE_STATUS.completed}) AS completed_runs
      FROM bx_block_profile_lessons l
      WHERE l.unit_id = ${unitId} AND (${country}::bigint IS NULL OR l.country_id = ${country})
      ORDER BY l.position NULLS LAST, l.id`;
    const [account] = await this.prisma.$queryRaw<{ app_language_id: bigint | null }[]>`SELECT app_language_id FROM accounts WHERE id = ${accountId}`;
    const pools = await Promise.all(
      rows.map(async (l) => (await loadRunPool(this.prisma, [BigInt(l.id)], account?.app_language_id ?? null, PUZZLE_QUESTION_COUNT)).pool),
    );
    const active = (await hasDbChange(this.prisma, 'puzzleMix'))
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT id, lesson_id FROM puzzle_mix_sessions WHERE account_id = ${accountId} AND status = ${PUZZLE_STATUS.started} AND flow_version = ${PUZZLE_FLOW_VERSION}
            AND lesson_id = ANY(${rows.map((l) => BigInt(l.id))}::bigint[])`
      : [];
    // Several lessons can each have a run in progress (one per lesson).
    const activeOf = new Map(active.map((a) => [String(a.lesson_id), Number(a.id)]));
    return {
      unit: { id: Number(unit.id), name: unit.name },
      exerciseCount: PUZZLE_QUESTION_COUNT,
      lessons: rows.map((l, i) => ({
        id: Number(l.id),
        name: l.name,
        position: l.position ?? null,
        ...this.availability(pools[i]),
        shadowUnlocked: !!l.shadow_unlocked,
        completedRuns: l.completed_runs,
        activeSessionId: activeOf.get(String(l.id)) ?? null,
      })),
    };
  }

  // ------------------------------------------------------------------ sessions

  /**
   * Resumes the user's run of this lesson, or starts one with its 10 questions planned and frozen (Challenge
   * exercises of all its micro lessons, shuffled; Templates make up the rest). One run in progress per lesson;
   * runs of other lessons are left as they are, each resumable. Resuming clears the pause: the time away is not
   * counted (a run left active because its pause call never arrived gets LOST_PAUSE_CREDIT_SECONDS at most).
   * A new run ends an old Rails run of the lesson still started (`replaced`) and, with `restart`, the 2.0 one
   * (`restarted`). A lesson where no run can be made is not an error: `availability.status` says why,
   * `session` is null, and nothing is changed. A run already started is resumed even if its lesson has
   * changed since: its questions are frozen.
   */
  async start(accountId: bigint, lessonId: bigint, restart: boolean) {
    await this.ready();
    this.secret();
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`puzzle-mix:${accountId}:${lessonId}`}))`;
        const open = await tx.$queryRaw<SessionRow[]>`
          SELECT ${SESSION_COLUMNS} FROM puzzle_mix_sessions WHERE account_id = ${accountId} AND lesson_id = ${lessonId} AND status = ${PUZZLE_STATUS.started}
          ORDER BY id DESC FOR UPDATE`;
        const resumable = restart ? undefined : open.find((s) => s.flow_version === PUZZLE_FLOW_VERSION);
        const endOthers = async () => {
          for (const s of open) {
            const reason = s.flow_version === PUZZLE_FLOW_VERSION ? 'restarted' : 'replaced';
            await tx.$executeRaw`
              UPDATE puzzle_mix_sessions SET status = ${PUZZLE_STATUS.exited}, completed_at = ${NOW}, ended_reason = ${reason}, paused_at = NULL, updated_at = ${NOW}
              WHERE id = ${s.id}`;
          }
        };
        if (resumable) {
          const credit = creditOnResume({ pausedAt: resumable.paused_at, gapSeconds: resumable.gap_seconds });
          await this.creditCurrent(tx, resumable.id, credit.seconds);
          await tx.$executeRaw`UPDATE puzzle_mix_sessions SET paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${resumable.id}`;
          return { sessionId: resumable.id, resumed: true, availability: { lessonId: Number(lessonId), ...this.availability(null) } };
        }

        const [account] = await tx.$queryRaw<{ app_language_id: bigint | null; country_id: bigint | null }[]>`
          SELECT a.app_language_id, p.country_id FROM accounts a
          LEFT JOIN LATERAL (SELECT country_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
          WHERE a.id = ${accountId}`;
        if (!account) throw new AppError(401, 'SESSION_REVOKED');
        const languageId = account.app_language_id;
        const [lesson] = await tx.$queryRaw<{ country_id: bigint | null }[]>`SELECT country_id FROM bx_block_profile_lessons WHERE id = ${lessonId}`;
        // Lessons of another country are not offered by the curriculum and answer like a missing lesson.
        if (!lesson || (account.country_id != null && String(lesson.country_id) !== String(account.country_id))) throw notFound('Lesson');
        const { pool } = await loadRunPool(tx, [lessonId], languageId, PUZZLE_QUESTION_COUNT);
        const availability = { lessonId: Number(lessonId), ...this.availability(pool) };
        if (availability.availability !== 'AVAILABLE') return { sessionId: null, resumed: false, availability };

        await endOthers();
        const plan = planRun(pool, rngOf(randomInt(1, 2 ** 31 - 1)), PUZZLE_QUESTION_COUNT);
        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO puzzle_mix_sessions (account_id, lesson_id, total_questions, status, started_at, shadow_unlocked, created_at, updated_at,
                                           flow_version, language_id, last_activity_at)
          VALUES (${accountId}, ${lessonId}, 0, ${PUZZLE_STATUS.started}, ${NOW}, false, ${NOW}, ${NOW},
                  ${PUZZLE_FLOW_VERSION}, ${languageId}, ${NOW})
          RETURNING id`;
        for (const [index, q] of plan.entries()) {
          const versionId = await this.versions.idFor(tx, 'exercise', q.content.exerciseId, languageId ?? 0n, q.content);
          await tx.$executeRaw`
            INSERT INTO puzzle_mix_session_items (puzzle_mix_session_id, position, micro_lesson_id, exercise_id, content_version_id, seed, generated)
            VALUES (${session.id}, ${index + 1}, ${q.content.microLessonId}, ${q.content.exerciseId}, ${versionId}, ${q.seed},
                    ${q.generated ? JSON.stringify(q.generated) : null}::jsonb)`;
        }
        return { sessionId: session.id, resumed: false, availability };
      },
      { timeout: 30_000 },
    );
    const { availability } = outcome;
    if (outcome.sessionId == null) return { availability, session: null, exercises: [] };
    return { availability, ...(await this.view(accountId, outcome.sessionId, outcome.resumed)) };
  }

  /**
   * The availability of a lesson for Puzzle Mix (`pool` null: a run in progress is resumed, nothing counted).
   * `challengeExercises`: usable Challenge exercises (each asked once); `fillTemplates`: the Templates that make
   * the rest of the 10 (`fillFrom`: Challenge Templates, or the lesson's other Templates when it has none).
   */
  private availability(pool: RunPool | null) {
    const availability: RunAvailability = pool ? availabilityOf(pool, PUZZLE_QUESTION_COUNT) : 'AVAILABLE';
    return {
      availability,
      available: availability === 'AVAILABLE',
      challengeExercises: pool ? pool.exercises.length : null,
      fillTemplates: pool ? pool.fillTemplates.length : null,
      fillFrom: pool ? pool.fillFrom : null,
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
    const lessonShadow = await this.lessonShadowUnlocked(this.prisma, session);
    return {
      session: { ...this.summary(session, items, lessonShadow), resumed },
      exercises: items.map((i) => this.itemView(i, contents.get(String(i.id))!, images)),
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
      const done = await this.ownSession(tx, accountId, sessionId);
      return this.summary(done, await this.items(tx, sessionId), await this.lessonShadowUnlocked(tx, done));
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
      return this.summary(now, await this.items(tx, sessionId), await this.lessonShadowUnlocked(tx, now));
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
    const fingerprint = createHash('sha256').update(JSON.stringify([action, body.answer ?? null])).digest('hex');
    const outcome = await this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      // A Template can be asked more than once in a run, with other values: exerciseId names the current
      // question (the first not finished); a repeated requestId finds the question it was sent for.
      const rows = await tx.$queryRaw<ItemRow[]>`
        SELECT ${ITEM_COLUMNS} FROM puzzle_mix_session_items WHERE puzzle_mix_session_id = ${sessionId} AND exercise_id = ${exerciseId} ORDER BY position FOR UPDATE`;
      if (!rows.length) throw notFound('Exercise in this Puzzle Mix');
      const replay = rows.find((i) => i.last_request_id === body.requestId && i.last_response);
      if (replay) {
        if (replay.last_response!.fingerprint !== fingerprint) throw new AppError(409, 'REQUEST_ID_REUSED', 'This requestId was already used for a different action.');
        return { response: replay.last_response!.response, content: null };
      }
      if (session.status !== PUZZLE_STATUS.started) throw sessionClosed(session);
      if (session.paused_at) throw new AppError(409, 'SESSION_PAUSED', 'This Puzzle Mix is paused: open it again (start) to continue.');
      const all = await this.items(tx, sessionId);
      const current = all.find((i) => !CLOSED.has(i.state));
      const item = current && rows.find((i) => i.id === current.id);
      if (!item) {
        if (rows.every((i) => CLOSED.has(i.state))) throw new AppError(409, 'EXERCISE_CLOSED', 'This question is already finished.');
        throw new AppError(409, 'NOT_CURRENT_EXERCISE', `Answer the exercises in order: exercise ${current!.exercise_id} (position ${current!.position}) comes first.`, {
          exerciseId: [`Current exercise: ${current!.exercise_id}`],
        });
      }

      const content = item.generated ?? (await this.versions.get<ExerciseContent>(tx, [item.content_version_id])).get(String(item.content_version_id))!;
      const keys = this.keys(item, content);
      // The server's clock: the stretch since the last call belongs to this question (the app sends no time).
      const { seconds } = creditForCall({ pausedAt: null, gapSeconds: session.gap_seconds });
      const next: ItemRow = { ...item, time_spent_seconds: item.time_spent_seconds + seconds };
      const extra: Row = {};
      let result: string;

      if (action === 'answer') {
        let g;
        try {
          g = grade(content, keys.answerIn(body.answer), item.step_progress);
        } catch (e) {
          if (e instanceof AnswerShapeError) throw new AppError(422, 'VALIDATION_FAILED', e.message, { answer: [e.message] });
          throw e;
        }
        next.attempts = item.attempts + 1;
        next.step_progress = g.progress;
        result = g.outcome;
        if (g.outcome === 'wrong') {
          next.retry_count = item.retry_count + 1;
          next.state = 'retrying';
        } else if (g.outcome === 'correct') {
          next.state = 'correct';
          next.final_answer = g.answer;
          next.final_correct = true;
        }
      } else {
        if (item.state !== 'retrying') throw new AppError(409, 'RETRY_REQUIRED', 'Hint, Solution and Skip are available after a wrong answer.');
        if (action === 'hint') {
          next.hint_used = true;
          extra.hint = withImages(content.hint, content, await this.imageLinks([content]));
          result = 'hint';
        } else {
          next.state = action === 'solution' ? 'solution' : 'skipped';
          next.final_correct = false;
          if (action === 'solution') {
            extra.solution = withImages(content.solution, content, await this.imageLinks([content]));
            extra.correctAnswer = keys.answerOut(correctAnswerOf(content));
          }
          result = next.state;
        }
      }

      // Closing: the Rails attempt row first, then the XP with its id in the metadata, then xp_earned (as Rails).
      let award = { baseXp: 0, creditedXp: 0, accountsEventPointId: null as bigint | null };
      let attemptId: bigint | null = null;
      if (CLOSED.has(next.state)) {
        const status =
          next.state === 'correct' ? (next.hint_used ? PUZZLE_ATTEMPT_STATUS.hint : PUZZLE_ATTEMPT_STATUS.attempted) : next.state === 'solution' ? PUZZLE_ATTEMPT_STATUS.solution : PUZZLE_ATTEMPT_STATUS.skipped;
        attemptId = await this.writeAttempt(tx, session, item, content, status, next);
        if (next.state === 'correct') {
          const isRetry = next.retry_count > 0;
          award = await this.xp.award(
            tx,
            accountId,
            isRetry ? XP_KEYS.competitionCorrectAfterRetry : XP_KEYS.competitionCorrectFirstAttempt,
            {
              source_type: 'PuzzleMixAttempt',
              source_id: Number(attemptId),
              session_id: Number(sessionId),
              competition_type: 'puzzle_mix',
              lesson_id: Number(session.lesson_id),
              is_retry: isRetry,
              source: 'app_v2',
              exercise_id: Number(item.exercise_id),
              position: item.position,
            },
            null,
          );
          if (award.accountsEventPointId != null) {
            await tx.$executeRaw`UPDATE puzzle_mix_attempts SET xp_earned = ${award.baseXp}, updated_at = ${NOW} WHERE id = ${attemptId}`;
          }
        }
        next.xp_awarded = award.baseXp;
      }

      // The run ends by itself: 5 correct (completed), or every question finished without them (exited).
      const merged = all.map((i) => (i.id === item.id ? next : i));
      const correct = merged.filter((i) => i.state === 'correct').length;
      const target = PUZZLE_TARGET_CORRECT;
      let ended: SessionRow = session;
      if (CLOSED.has(next.state)) {
        if (correct >= target) {
          await tx.$executeRaw`
            UPDATE puzzle_mix_sessions SET status = ${PUZZLE_STATUS.completed}, completed_at = ${NOW}, ended_reason = 'completed', updated_at = ${NOW} WHERE id = ${sessionId}`;
          ended = { ...session, status: PUZZLE_STATUS.completed, ended_reason: 'completed', completed_at: new Date() };
        } else if (merged.every((i) => CLOSED.has(i.state))) {
          await tx.$executeRaw`
            UPDATE puzzle_mix_sessions SET status = ${PUZZLE_STATUS.exited}, completed_at = ${NOW}, ended_reason = 'out_of_questions', updated_at = ${NOW} WHERE id = ${sessionId}`;
          ended = { ...session, status: PUZZLE_STATUS.exited, ended_reason: 'out_of_questions', completed_at: new Date() };
        }
      }
      if (attemptId != null) ended = { ...ended, total_questions: (session.total_questions ?? 0) + 1 };

      const response: Row = {
        result,
        exercise: this.state(next, keys),
        xpAwarded: award.baseXp,
        xpCredited: award.creditedXp,
        ...extra,
        session: this.summary(ended, merged, await this.lessonShadowUnlocked(tx, ended)),
      };
      await tx.$executeRaw`
        UPDATE puzzle_mix_session_items SET
          state = ${next.state}, attempts = ${next.attempts}, retry_count = ${next.retry_count}, hint_used = ${next.hint_used},
          step_progress = ${next.step_progress ? JSON.stringify(next.step_progress) : null}::jsonb,
          final_answer = ${next.final_answer === undefined || next.final_answer === null ? null : JSON.stringify(next.final_answer)}::jsonb,
          final_correct = ${next.final_correct}, xp_awarded = ${next.xp_awarded},
          accounts_event_point_id = COALESCE(${award.accountsEventPointId}, accounts_event_point_id),
          puzzle_mix_attempt_id = COALESCE(${attemptId}, puzzle_mix_attempt_id),
          time_spent_seconds = ${next.time_spent_seconds},
          first_answered_at = CASE WHEN ${action === 'answer'} THEN COALESCE(first_answered_at, now()) ELSE first_answered_at END,
          closed_at = CASE WHEN ${CLOSED.has(next.state)} THEN now() ELSE closed_at END,
          last_request_id = ${body.requestId}::uuid, last_response = ${JSON.stringify({ fingerprint, response })}::jsonb, updated_at = now()
        WHERE id = ${item.id}`;
      await tx.$executeRaw`UPDATE puzzle_mix_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return { response, content };
    });
    return outcome.response;
  }

  // ------------------------------------------------------------------ shadow

  /**
   * The reward of a completed run: the next Shadow to unlock (or 50 XP when every Shadow is already
   * unlocked), as Rails ShadowsController#unlock. Once per lesson per user, however many runs of the
   * lesson are completed: a later run answers SHADOW_ALREADY_UNLOCKED.
   */
  async claimShadow(accountId: bigint, sessionId: bigint) {
    await this.ready();
    const out = await this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      // Serialises claims of the same lesson (two runs completed on two devices).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`puzzle-mix-shadow:${accountId}:${session.lesson_id}`}))`;
      if (session.status !== PUZZLE_STATUS.completed) throw new AppError(409, 'SESSION_NOT_COMPLETED', 'Complete the Puzzle Mix first: the Shadow is the reward for 5 correct answers.');
      if (session.shadow_unlocked) throw new AppError(409, 'SHADOW_ALREADY_UNLOCKED', 'The Shadow of this Puzzle Mix was already claimed.', { reason: ['session'] });
      if (await this.lessonShadowUnlocked(tx, session)) {
        throw new AppError(409, 'SHADOW_ALREADY_UNLOCKED', 'The Shadow of this lesson was already earned in an earlier Puzzle Mix.', { reason: ['lesson'] });
      }
      const unlock = await this.shadows.unlockNext(tx, accountId);
      await tx.$executeRaw`UPDATE puzzle_mix_sessions SET shadow_unlocked = true, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return unlock;
    });
    return this.shadows.present(out);
  }

  // ------------------------------------------------------------------ helpers

  /**
   * The Rails puzzle_mix_attempts row of a finished question (what Rails reports, monthly winners,
   * the profile report and the subject tier worker read). The snapshot is built from the frozen content,
   * never sent by the app; sub_category_id is in `attributes`, where SessionTierUpdateService reads it.
   */
  private async writeAttempt(tx: Tx, session: SessionRow, item: ItemRow, c: ExerciseContent, status: number, next: ItemRow): Promise<bigint> {
    const [lesson] = await tx.$queryRaw<{ sub_category_id: bigint | null }[]>`SELECT sub_category_id FROM bx_block_profile_lessons WHERE id = ${session.lesson_id}`;
    const subCategoryId = lesson?.sub_category_id == null ? null : Number(lesson.sub_category_id);
    const snapshot = {
      id: String(c.questionId),
      type: 'questionbank',
      source: 'app_v2',
      content_version_id: String(item.content_version_id),
      sub_category_id: subCategoryId,
      attributes: {
        id: c.questionId,
        exercise_id: c.exerciseId,
        micro_lesson_id: c.microLessonId,
        sub_category_id: subCategoryId,
        question_type: EXERCISE_TYPES[c.questionType]?.name ?? String(c.questionType),
        question: c.question,
        question_body: c.questionBody,
        hint: c.hint,
        solution: c.solution,
        answer_option_groups: c.groups.map((g) => ({
          shape_type: g.shapeType,
          answer_options: g.options.map((o) => ({ id: o.optionId, option: o.text, is_correct: o.isCorrect, sequence_number: o.sequenceNumber })),
        })),
      },
    };
    const seconds = Math.min(next.time_spent_seconds, RAILS_ATTEMPT_MAX_SECONDS);
    const [row] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO puzzle_mix_attempts (puzzle_mix_session_id, time_taken_in_seconds, status, is_retry, retry_count, xp_earned, question_bank_snapshot, created_at, updated_at)
      VALUES (${session.id}, ${seconds}, ${status}, ${next.retry_count > 0}, ${next.retry_count}, 0, ${JSON.stringify(snapshot)}::jsonb, ${NOW}, ${NOW})
      RETURNING id`;
    await tx.$executeRaw`UPDATE puzzle_mix_sessions SET total_questions = COALESCE(total_questions, 0) + 1, updated_at = ${NOW} WHERE id = ${session.id}`;
    return row.id;
  }

  private summary(session: SessionRow, items: ItemRow[], lessonShadowUnlocked: boolean) {
    const progress = progressOf(items);
    const target = PUZZLE_TARGET_CORRECT;
    const completed = session.status === PUZZLE_STATUS.completed;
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
      xpEarned: items.reduce((s, i) => s + (i.xp_awarded ?? 0), 0),
      targetCorrect: target,
      progress: { ...progress, stillPossible: progress.correct + progress.remaining >= target },
      shadow: {
        // Puzzle Mix completes at 5 correct answers, so a completed run has earned it.
        earned: completed,
        unlocked: !!session.shadow_unlocked,
        lessonUnlocked: lessonShadowUnlocked || !!session.shadow_unlocked,
        canClaim: completed && !session.shadow_unlocked && !lessonShadowUnlocked,
      },
    };
  }

  private state(i: ItemRow, keys: OptionKeys) {
    return exerciseState(i, keys.steps(i.step_progress));
  }

  private itemView(i: ItemRow, content: ExerciseContent, images: ImageLinks) {
    const keys = this.keys(i, content);
    return {
      ...this.state(i, keys),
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

  /** Rails ShadowsController#lesson_shadow_already_unlocked?: another run of this lesson already gave the Shadow. */
  private async lessonShadowUnlocked(db: Db, session: SessionRow): Promise<boolean> {
    const [row] = await db.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM puzzle_mix_sessions WHERE account_id = ${session.account_id} AND lesson_id = ${session.lesson_id}
                     AND shadow_unlocked = true AND id <> ${session.id}) AS found`;
    return !!row?.found;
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
