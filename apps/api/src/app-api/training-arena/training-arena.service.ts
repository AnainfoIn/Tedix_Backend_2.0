import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { availabilityOf, planRun, RunAvailability, RunPool, rngOf } from '../common/question-plan';
import { loadRunPool } from '../common/run-content';
import { exerciseState, progressOf, sessionFields } from '../common/exercise-session';
import { CLOCK_COLUMNS, ClockState, creditForCall, creditOnResume, RAILS_ATTEMPT_MAX_SECONDS, remainingSeconds } from '../common/session-clock';
import { ContentVersionsService } from '../lesson/content-versions.service';
import { EXERCISE_TYPES, ExerciseContent } from '../lesson/exercise-content';
import { AnswerShapeError, correctAnswerOf, grade, StepProgress } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, toPublic, withImages } from '../lesson/public-view';
import { ShadowRewardService } from '../rewards/shadow-reward.service';
import { XP_KEYS, XpService } from '../xp/xp.service';
import {
  ARENA_ATTEMPT_STATUS,
  ARENA_STATUS,
  ARENA_STATUS_NAME,
  ARENA_TYPE_TRAINING,
  COMPETITION_TYPE,
  RAILS_TIME_ZONE,
  TRAINING_ENTRY_XP_DAILY_LIMIT,
  TRAINING_FLOW_VERSION,
  TRAINING_QUESTION_COUNT,
  TRAINING_TARGET_CORRECT,
  TRAINING_TIME_LIMIT_SECONDS,
} from './training-arena.rules';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Row = Record<string, any>;

export type TrainingAction = 'answer' | 'hint' | 'solution' | 'skip';

/** The run's 5-minute clock: the active seconds counted so far against the limit. */
const clockOf = (s: SessionRow, items: ItemRow[]): ClockState => ({
  pausedAt: s.paused_at,
  gapSeconds: s.gap_seconds,
  usedSeconds: items.reduce((sum, i) => sum + i.time_spent_seconds, 0),
  limitSeconds: TRAINING_TIME_LIMIT_SECONDS,
});

const CLOSED = new Set(['correct', 'solution', 'skipped']);
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/** Start of today in the Rails time zone, as the UTC timestamps Rails stores (Time.current.all_day). */
const RAILS_DAY_START = Prisma.sql`((date_trunc('day', now() AT TIME ZONE ${RAILS_TIME_ZONE}) AT TIME ZONE ${RAILS_TIME_ZONE}) AT TIME ZONE 'UTC')`;
/** A Training Arena run: arena_type training and no campaign (periodic and special arenas are not touched here). */
const TRAINING = Prisma.sql`arena_type = ${ARENA_TYPE_TRAINING} AND campaign_id IS NULL`;

interface SessionRow {
  id: bigint;
  account_id: bigint;
  unit_id: bigint;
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
  /** The joining XP of the run: read from its XP event (training_competition_joined with the run in the metadata). */
  entry_xp: number;
}
interface ItemRow {
  id: bigint;
  position: number;
  lesson_id: bigint;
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

const SESSION_COLUMNS = Prisma.sql`id, account_id, unit_id, status, started_at, completed_at, total_questions, shadow_unlocked, flow_version, language_id,
  ended_reason, ${CLOCK_COLUMNS},
  (SELECT COALESCE(SUM(ap.xp), 0)::int FROM bx_block_educational_gamification_accounts_event_points ap
     JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
    WHERE ap.account_id = arena_sessions.account_id AND e.key = ${XP_KEYS.trainingCompetitionJoined}
      AND ap.metadata->>'source_type' = 'ArenaSession' AND ap.metadata->>'source_id' = arena_sessions.id::text) AS entry_xp`;
const ITEM_COLUMNS = Prisma.sql`id, position, lesson_id, micro_lesson_id, exercise_id, content_version_id, seed, generated, state, attempts, retry_count,
  hint_used, step_progress, final_answer, final_correct, xp_awarded, time_spent_seconds, last_request_id, last_response`;

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const sessionClosed = (s: SessionRow) =>
  new AppError(
    409,
    'SESSION_CLOSED',
    s.status === ARENA_STATUS.completed
      ? 'This Training Arena is completed.'
      : s.status === ARENA_STATUS.timeout
        ? 'The 5 minutes of this Training Arena are used up. Start it again.'
        : 'This Training Arena has ended. Start it again.',
  );
const sessionPaused = () => new AppError(409, 'SESSION_PAUSED', 'This Training Arena is paused: open it again (start) to continue.');


/**
 * Training Arena: the Challenge exercises of every lesson of one unit, 15 per run, asked back to back.
 * Same building blocks as the lesson flow and Puzzle Mix (frozen content versions, opaque option keys,
 * grading on the server, retries, requestId idempotency, XP service, Shadow reward), with its own rules:
 * one run in progress per unit (several units can each have one), questions in a fixed order, 5 minutes of active
 * time (server clock; paused time never counts; no live window), the run completes when its 15 questions are
 * finished, and with at least 10 correct answers it earns the unit's Shadow (once per unit). When the 5 minutes
 * are used up the run ends as Rails `timeout` (ended_reason time_limit) and can't be resumed. Rails tables are written in the Rails format (arena_sessions, arena_attempts, account_shadows, XP
 * events with competition_type training), so monthly rewards, Shadows and reports keep working.
 */
@Injectable()
export class TrainingArenaService {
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
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Training Arena is not configured on the server (APP_JWT_SECRET).');
    return secret;
  }

  private keys(i: Pick<ItemRow, 'seed'>, content: ExerciseContent) {
    return new OptionKeys(content, this.secret(), i.seed);
  }

  private async ready() {
    if (!(await hasDbChange(this.prisma, 'trainingArena'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Training Arena needs database changes 007 and 012 (content_versions, arena_session_items, paused_at).');
    }
  }

  // ------------------------------------------------------------------ units

  /**
   * The units of a main (from the curriculum) as Training Arena sees them: whether a run of 15 can be made
   * (`availability`, the same rule as start: Challenge exercises of all the micro lessons of all its lessons,
   * Templates to make up the rest), whether its Shadow was already earned, and the run in progress (one per
   * unit). Any grade of the user's country.
   */
  async units(accountId: bigint, mainId: number) {
    const country = await this.countryOf(this.prisma, accountId);
    const [main] = await this.prisma.$queryRaw<Row[]>`
      SELECT m.id, m.name FROM bx_block_profile_mains m
      WHERE m.id = ${mainId} AND EXISTS (
        SELECT 1 FROM bx_block_profile_units u JOIN bx_block_profile_lessons l ON l.unit_id = u.id
        WHERE u.main_id = m.id AND (${country}::bigint IS NULL OR l.country_id = ${country}))`;
    if (!main) throw notFound('Main');
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT u.id, u.name, u.position,
        EXISTS (SELECT 1 FROM arena_sessions s WHERE s.account_id = ${accountId} AND s.unit_id = u.id AND s.arena_type = ${ARENA_TYPE_TRAINING}
                AND s.campaign_id IS NULL AND s.shadow_unlocked = true) AS shadow_unlocked,
        (SELECT COUNT(*)::int FROM arena_sessions s WHERE s.account_id = ${accountId} AND s.unit_id = u.id AND s.arena_type = ${ARENA_TYPE_TRAINING}
                AND s.campaign_id IS NULL AND s.status = ${ARENA_STATUS.completed}) AS completed_runs
      FROM bx_block_profile_units u
      WHERE u.main_id = ${mainId} AND EXISTS (SELECT 1 FROM bx_block_profile_lessons l WHERE l.unit_id = u.id AND (${country}::bigint IS NULL OR l.country_id = ${country}))
      ORDER BY u.position NULLS LAST, u.id`;
    const [account] = await this.prisma.$queryRaw<{ app_language_id: bigint | null }[]>`SELECT app_language_id FROM accounts WHERE id = ${accountId}`;
    const pools = await Promise.all(
      rows.map(async (u) => (await this.unitPool(this.prisma, BigInt(u.id), country, account?.app_language_id ?? null)).pool),
    );
    // Several units can each have a run in progress (one per unit).
    const active = (await hasDbChange(this.prisma, 'trainingArena'))
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT id, unit_id FROM arena_sessions WHERE account_id = ${accountId} AND ${TRAINING} AND status = ${ARENA_STATUS.started}
            AND flow_version = ${TRAINING_FLOW_VERSION} AND unit_id = ANY(${rows.map((u) => BigInt(u.id))}::bigint[])`
      : [];
    const activeOf = new Map(active.map((a) => [String(a.unit_id), Number(a.id)]));
    return {
      main: { id: Number(main.id), name: main.name },
      exerciseCount: TRAINING_QUESTION_COUNT,
      units: rows.map((u, i) => ({
        id: Number(u.id),
        name: u.name,
        position: u.position ?? null,
        ...this.availability(pools[i]),
        shadowUnlocked: !!u.shadow_unlocked,
        completedRuns: u.completed_runs,
        activeSessionId: activeOf.get(String(u.id)) ?? null,
      })),
    };
  }

  // ------------------------------------------------------------------ sessions

  /**
   * Resumes the user's run of this unit, or starts one with its 15 questions planned and frozen (Challenge
   * exercises of all the micro lessons of all its lessons, shuffled; Templates make up the rest). One run in
   * progress per unit (runs of other units are left as they are, each resumable): starting the unit again
   * resumes it, whenever it was left, even if the unit's exercises changed since (its questions are frozen),
   * with the active time it had left: the time away is never counted (paused or not). A run whose 5 minutes
   * are used up is not resumed: it is ended as timeout and a new run starts. A new run ends an old Rails run of the unit still
   * started (no frozen questions, `replaced`) and, with `restart`, the 2.0 one (`restarted`), and gives the
   * joining XP (20, twice a day at most, as Rails; the account lock keeps the limit across units).
   * A unit where no run can be made is not an error: `availability.availability` says why, `session` is null,
   * and nothing is changed (a run in progress is kept, even with `restart`).
   */
  async start(accountId: bigint, unitId: bigint, restart: boolean) {
    await this.ready();
    this.secret();
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`training-arena:${accountId}`}))`;
        const open = await tx.$queryRaw<SessionRow[]>`
          SELECT ${SESSION_COLUMNS} FROM arena_sessions WHERE account_id = ${accountId} AND unit_id = ${unitId} AND ${TRAINING} AND status = ${ARENA_STATUS.started}
          ORDER BY id DESC FOR UPDATE`;
        let resumable = restart ? undefined : open.find((s) => s.flow_version === TRAINING_FLOW_VERSION);
        if (resumable && creditOnResume(clockOf(resumable, await this.items(tx, resumable.id))).limitReached) {
          // Its 5 minutes are used up (a run left right at the limit): it ends, and never resumes.
          await this.timeOut(tx, resumable.id);
          resumable = undefined;
        }
        if (resumable) {
          await tx.$executeRaw`UPDATE arena_sessions SET paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${resumable.id}`;
          return { sessionId: resumable.id, resumed: true, availability: { unitId: Number(unitId), ...this.availability(null) } };
        }

        const [account] = await tx.$queryRaw<{ app_language_id: bigint | null; country_id: bigint | null }[]>`
          SELECT a.app_language_id, p.country_id FROM accounts a
          LEFT JOIN LATERAL (SELECT country_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
          WHERE a.id = ${accountId}`;
        if (!account) throw new AppError(401, 'SESSION_REVOKED');
        const languageId = account.app_language_id;
        const [unit] = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT u.id FROM bx_block_profile_units u
          WHERE u.id = ${unitId} AND EXISTS (SELECT 1 FROM bx_block_profile_lessons l WHERE l.unit_id = u.id
            AND (${account.country_id}::bigint IS NULL OR l.country_id = ${account.country_id}))`;
        // Units of another country are not offered by the curriculum and answer like a missing unit.
        if (!unit) throw notFound('Unit');
        const { pool, lessonOf } = await this.unitPool(tx, unitId, account.country_id, languageId);
        const availability = { unitId: Number(unitId), ...this.availability(pool) };
        if (availability.availability !== 'AVAILABLE') return { sessionId: null, resumed: false, availability };

        for (const s of open) {
          const reason = s.flow_version === TRAINING_FLOW_VERSION ? 'restarted' : 'replaced';
          await tx.$executeRaw`
            UPDATE arena_sessions SET status = ${ARENA_STATUS.exited}, completed_at = ${NOW}, ended_reason = ${reason}, paused_at = NULL, updated_at = ${NOW}
            WHERE id = ${s.id} AND status = ${ARENA_STATUS.started}`;
        }
        const plan = planRun(pool, rngOf(randomInt(1, 2 ** 31 - 1)), TRAINING_QUESTION_COUNT);
        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO arena_sessions (account_id, unit_id, arena_type, status, started_at, total_questions, shadow_unlocked,
                                      created_at, updated_at, flow_version, language_id, last_activity_at)
          VALUES (${accountId}, ${unitId}, ${ARENA_TYPE_TRAINING}, ${ARENA_STATUS.started}, ${NOW}, 0, false,
                  ${NOW}, ${NOW}, ${TRAINING_FLOW_VERSION}, ${languageId}, ${NOW})
          RETURNING id`;
        for (const [index, q] of plan.entries()) {
          const versionId = await this.versions.idFor(tx, 'exercise', q.content.exerciseId, languageId ?? 0n, q.content);
          await tx.$executeRaw`
            INSERT INTO arena_session_items (arena_session_id, position, lesson_id, micro_lesson_id, exercise_id, content_version_id, seed, generated)
            VALUES (${session.id}, ${index + 1}, ${lessonOf.get(q.content.microLessonId)!}, ${q.content.microLessonId}, ${q.content.exerciseId},
                    ${versionId}, ${q.seed}, ${q.generated ? JSON.stringify(q.generated) : null}::jsonb)`;
        }
        await this.awardEntryXp(tx, accountId, session.id, unitId);
        return { sessionId: session.id, resumed: false, availability };
      },
      { timeout: 30_000 },
    );
    const { availability } = outcome;
    if (outcome.sessionId == null) return { availability, session: null, exercises: [] };
    return { availability, ...(await this.view(accountId, outcome.sessionId, outcome.resumed)) };
  }

  /**
   * The availability of a unit for Training Arena (`pool` null: a run in progress is resumed, nothing counted).
   * `challengeExercises`: usable Challenge exercises of all its lessons (each asked once); `fillTemplates`: the
   * Templates that make the rest of the 15 (`fillFrom`: Challenge Templates, or the unit's other Templates).
   */
  private availability(pool: RunPool | null) {
    const availability: RunAvailability = pool ? availabilityOf(pool, TRAINING_QUESTION_COUNT) : 'AVAILABLE';
    return {
      availability,
      available: availability === 'AVAILABLE',
      challengeExercises: pool ? pool.exercises.length : null,
      fillTemplates: pool ? pool.fillTemplates.length : null,
      fillFrom: pool ? pool.fillFrom : null,
    };
  }

  /** The user's latest training run (any status); null when there is none. */
  async current(accountId: bigint) {
    await this.ready();
    const [row] = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM arena_sessions WHERE account_id = ${accountId} AND ${TRAINING} AND flow_version = ${TRAINING_FLOW_VERSION} ORDER BY id DESC LIMIT 1`;
    return row ? this.view(accountId, row.id) : null;
  }

  /** The run with its questions (public content only) and each question's state. */
  async view(accountId: bigint, sessionId: bigint, resumed = false) {
    await this.ready();
    const session = await this.ownSession(this.prisma, accountId, sessionId);
    const items = await this.items(this.prisma, sessionId);
    const contents = await this.contents(items);
    const images = await this.imageLinks([...contents.values()]);
    const unitShadow = await this.unitShadowUnlocked(this.prisma, session);
    return {
      session: { ...this.summary(session, items, unitShadow), resumed },
      exercises: items.map((i) => this.itemView(i, contents.get(String(i.id))!, images)),
    };
  }

  /** Leave the run early. XP already earned stays; the Shadow can't be claimed (Rails session_exit). */
  async exit(accountId: bigint, sessionId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      if (session.status !== ARENA_STATUS.started) throw sessionClosed(session);
      const credit = creditForCall(clockOf(session, await this.items(tx, sessionId)));
      await this.creditCurrent(tx, sessionId, credit.seconds);
      if (credit.limitReached) await this.timeOut(tx, sessionId);
      else {
        await tx.$executeRaw`
          UPDATE arena_sessions SET status = ${ARENA_STATUS.exited}, completed_at = ${NOW}, ended_reason = 'exited', paused_at = NULL, last_activity_at = ${NOW},
            updated_at = ${NOW} WHERE id = ${sessionId}`;
      }
      const done = await this.ownSession(tx, accountId, sessionId);
      return this.summary(done, await this.items(tx, sessionId), await this.unitShadowUnlocked(tx, done));
    });
  }

  /**
   * Pause (the app went to the background, or the Training Arena screen was left): the time since the last call
   * is counted to the current question, then the clock stops and the remaining time is kept. When that time
   * uses up the 5 minutes, the run ends as timeout instead. Never an error for a paused or ended run.
   */
  async pause(accountId: bigint, sessionId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      if (session.status === ARENA_STATUS.started && !session.paused_at) {
        const credit = creditForCall(clockOf(session, await this.items(tx, sessionId)));
        await this.creditCurrent(tx, sessionId, credit.seconds);
        if (credit.limitReached) await this.timeOut(tx, sessionId);
        else await tx.$executeRaw`UPDATE arena_sessions SET paused_at = ${NOW}, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      }
      const now = await this.ownSession(tx, accountId, sessionId);
      return this.summary(now, await this.items(tx, sessionId), await this.unitShadowUnlocked(tx, now));
    });
  }

  /** The 5 minutes are used up: Rails timeout (as FinalizeStaleSessionsWorker writes it), ended_reason time_limit. */
  private async timeOut(tx: Tx, sessionId: bigint) {
    await tx.$executeRaw`
      UPDATE arena_sessions SET status = ${ARENA_STATUS.timeout}, completed_at = ${NOW}, ended_reason = 'time_limit', paused_at = NULL, last_activity_at = ${NOW},
        updated_at = ${NOW} WHERE id = ${sessionId} AND status = ${ARENA_STATUS.started}`;
  }

  /** Adds server-counted seconds to the current question (the first not finished). */
  private async creditCurrent(tx: Tx, sessionId: bigint, seconds: number) {
    if (seconds <= 0) return;
    await tx.$executeRaw`
      UPDATE arena_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM arena_session_items WHERE arena_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped') ORDER BY position LIMIT 1)`;
  }

  // ------------------------------------------------------------------ questions

  /**
   * One action on the current question of the run (the first not finished), named by its `exerciseId`
   * (a Template can come back later in the run with other values: the id always means the current one). `answer` is graded here; a wrong answer adds a retry; Hint,
   * Solution and Skip only after a wrong answer. Closing a question writes its Rails arena_attempts row and
   * the XP; the 15th finished question completes the run. When the time since the last call uses up the 5
   * minutes, the action is not taken: the result is `time_up` and the run ends as timeout. A repeated requestId
   * returns the first response without acting again.
   */
  async act(accountId: bigint, sessionId: bigint, exerciseId: number, action: TrainingAction, body: { requestId: string; answer?: unknown; timeSpentSeconds?: number }) {
    await this.ready();
    const fingerprint = createHash('sha256').update(JSON.stringify([action, body.answer ?? null])).digest('hex');
    const outcome = await this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      // A Template can be asked more than once in a run, with other values: exerciseId names the current
      // question (the first not finished); a repeated requestId finds the question it was sent for.
      const rows = await tx.$queryRaw<ItemRow[]>`
        SELECT ${ITEM_COLUMNS} FROM arena_session_items WHERE arena_session_id = ${sessionId} AND exercise_id = ${exerciseId} ORDER BY position FOR UPDATE`;
      if (!rows.length) throw notFound('Exercise in this Training Arena');
      const replay = rows.find((i) => i.last_request_id === body.requestId && i.last_response);
      if (replay) {
        if (replay.last_response!.fingerprint !== fingerprint) throw new AppError(409, 'REQUEST_ID_REUSED', 'This requestId was already used for a different action.');
        return replay.last_response!.response;
      }
      if (session.status !== ARENA_STATUS.started) throw sessionClosed(session);
      if (session.paused_at) throw sessionPaused();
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
      const credit = creditForCall(clockOf(session, all));
      const seconds = credit.seconds;
      const next: ItemRow = { ...item, time_spent_seconds: item.time_spent_seconds + seconds };
      if (credit.limitReached) {
        // The 5 minutes ran out before this action: it is not taken, and the run ends.
        await this.timeOut(tx, sessionId);
        const merged = all.map((i) => (i.id === item.id ? next : i));
        const ended: SessionRow = { ...session, status: ARENA_STATUS.timeout, ended_reason: 'time_limit', completed_at: new Date(), paused_at: null, gap_seconds: 0 };
        const response: Row = {
          result: 'time_up',
          exercise: this.state(next, keys),
          xpAwarded: 0,
          xpCredited: 0,
          session: this.summary(ended, merged, await this.unitShadowUnlocked(tx, ended)),
        };
        await tx.$executeRaw`
          UPDATE arena_session_items SET time_spent_seconds = ${next.time_spent_seconds},
            last_request_id = ${body.requestId}::uuid, last_response = ${JSON.stringify({ fingerprint, response })}::jsonb, updated_at = now()
          WHERE id = ${item.id}`;
        return response;
      }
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
          next.state === 'correct' ? (next.hint_used ? ARENA_ATTEMPT_STATUS.hint : ARENA_ATTEMPT_STATUS.attempted) : next.state === 'solution' ? ARENA_ATTEMPT_STATUS.solution : ARENA_ATTEMPT_STATUS.skipped;
        attemptId = await this.writeAttempt(tx, session, item, content, status, next);
        if (next.state === 'correct') {
          const isRetry = next.retry_count > 0;
          // Rails CampaignsController#process_correct_answer metadata, plus what 2.0 adds.
          award = await this.xp.award(
            tx,
            accountId,
            isRetry ? XP_KEYS.competitionCorrectAfterRetry : XP_KEYS.competitionCorrectFirstAttempt,
            {
              source_type: 'ArenaSession',
              source_id: Number(sessionId),
              competition_type: COMPETITION_TYPE,
              unit_id: Number(session.unit_id),
              attempt_id: Number(attemptId),
              is_retry: isRetry,
              source: 'app_v2',
              lesson_id: Number(item.lesson_id),
              exercise_id: Number(item.exercise_id),
              position: item.position,
            },
            null,
          );
          if (award.accountsEventPointId != null) {
            await tx.$executeRaw`UPDATE arena_attempts SET xp_earned = ${award.baseXp}, updated_at = ${NOW} WHERE id = ${attemptId}`;
          }
        }
        next.xp_awarded = award.baseXp;
      }

      // The run completes when its last question is finished (all 15 are asked, whatever the score).
      const merged = all.map((i) => (i.id === item.id ? next : i));
      let ended: SessionRow = session;
      if (CLOSED.has(next.state) && merged.every((i) => CLOSED.has(i.state))) {
        await tx.$executeRaw`
          UPDATE arena_sessions SET status = ${ARENA_STATUS.completed}, completed_at = ${NOW}, ended_reason = 'completed', paused_at = NULL, updated_at = ${NOW} WHERE id = ${sessionId}`;
        ended = { ...session, status: ARENA_STATUS.completed, ended_reason: 'completed', completed_at: new Date() };
      }
      if (attemptId != null) ended = { ...ended, total_questions: (session.total_questions ?? 0) + 1 };
      // The time since the last call is now counted (in merged): nothing is open on the clock any more.
      ended = { ...ended, gap_seconds: 0 };

      const response: Row = {
        result,
        exercise: this.state(next, keys),
        xpAwarded: award.baseXp,
        xpCredited: award.creditedXp,
        ...extra,
        session: this.summary(ended, merged, await this.unitShadowUnlocked(tx, ended)),
      };
      await tx.$executeRaw`
        UPDATE arena_session_items SET
          state = ${next.state}, attempts = ${next.attempts}, retry_count = ${next.retry_count}, hint_used = ${next.hint_used},
          step_progress = ${next.step_progress ? JSON.stringify(next.step_progress) : null}::jsonb,
          final_answer = ${next.final_answer === undefined || next.final_answer === null ? null : JSON.stringify(next.final_answer)}::jsonb,
          final_correct = ${next.final_correct}, xp_awarded = ${next.xp_awarded},
          accounts_event_point_id = COALESCE(${award.accountsEventPointId}, accounts_event_point_id),
          arena_attempt_id = COALESCE(${attemptId}, arena_attempt_id),
          time_spent_seconds = ${next.time_spent_seconds},
          first_answered_at = CASE WHEN ${action === 'answer'} THEN COALESCE(first_answered_at, now()) ELSE first_answered_at END,
          closed_at = CASE WHEN ${CLOSED.has(next.state)} THEN now() ELSE closed_at END,
          last_request_id = ${body.requestId}::uuid, last_response = ${JSON.stringify({ fingerprint, response })}::jsonb, updated_at = now()
        WHERE id = ${item.id}`;
      await tx.$executeRaw`UPDATE arena_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return response;
    });
    return outcome;
  }

  // ------------------------------------------------------------------ shadow

  /**
   * The reward of a completed run with at least 10 correct answers: the next Shadow (or 50 XP when every
   * Shadow is already unlocked), as Rails ShadowsController#unlock. Once per unit per user, however many
   * runs of the unit are completed (Rails training runs included): a later run answers SHADOW_ALREADY_UNLOCKED.
   */
  async claimShadow(accountId: bigint, sessionId: bigint) {
    await this.ready();
    const out = await this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      // Serialises claims of the same unit (two runs completed on two devices).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`training-arena-shadow:${accountId}:${session.unit_id}`}))`;
      if (session.status !== ARENA_STATUS.completed) {
        throw new AppError(409, 'SESSION_NOT_COMPLETED', 'Finish the 15 questions of the Training Arena first.');
      }
      const correct = (await this.items(tx, sessionId)).filter((i) => i.state === 'correct').length;
      if (correct < TRAINING_TARGET_CORRECT) {
        throw new AppError(409, 'SHADOW_NOT_EARNED', `The Shadow needs ${TRAINING_TARGET_CORRECT} correct answers; this run has ${correct}.`, {
          correct: [`${correct} of ${TRAINING_TARGET_CORRECT}`],
        });
      }
      if (session.shadow_unlocked) throw new AppError(409, 'SHADOW_ALREADY_UNLOCKED', 'The Shadow of this Training Arena was already claimed.', { reason: ['session'] });
      if (await this.unitShadowUnlocked(tx, session)) {
        throw new AppError(409, 'SHADOW_ALREADY_UNLOCKED', 'The Shadow of this unit was already earned in an earlier Training Arena.', { reason: ['unit'] });
      }
      const unlock = await this.shadows.unlockNext(tx, accountId);
      await tx.$executeRaw`UPDATE arena_sessions SET shadow_unlocked = true, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return unlock;
    });
    return this.shadows.present(out);
  }

  // ------------------------------------------------------------------ helpers

  /**
   * The joining XP of a new run (Rails CampaignsController#award_entry_xp): training_competition_joined,
   * at most TRAINING_ENTRY_XP_DAILY_LIMIT times a Rails day, with the session in the metadata (where Rails
   * ArenaSession#entry_xp_earned looks for it). The summary reads it back from that event (no column needed).
   */
  private async awardEntryXp(tx: Tx, accountId: bigint, sessionId: bigint, unitId: bigint) {
    const [today] = await tx.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points ap
      JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE ap.account_id = ${accountId} AND e.key = ${XP_KEYS.trainingCompetitionJoined} AND ap.created_at >= ${RAILS_DAY_START}`;
    if ((today?.n ?? 0) >= TRAINING_ENTRY_XP_DAILY_LIMIT) return;
    await this.xp.award(
      tx,
      accountId,
      XP_KEYS.trainingCompetitionJoined,
      { source_type: 'ArenaSession', source_id: Number(sessionId), competition_type: COMPETITION_TYPE, unit_id: Number(unitId), source: 'app_v2' },
      null,
    );
  }

  /** The run pool of a unit: every lesson of the user's country, in curriculum order (see loadRunPool). */
  private async unitPool(db: Db, unitId: bigint, countryId: bigint | null, languageId: bigint | null) {
    const lessons = await db.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM bx_block_profile_lessons WHERE unit_id = ${unitId} AND (${countryId}::bigint IS NULL OR country_id = ${countryId})
      ORDER BY position NULLS LAST, id`;
    return loadRunPool(db, lessons.map((l) => BigInt(l.id)), languageId, TRAINING_QUESTION_COUNT);
  }

  /**
   * The Rails arena_attempts row of a finished question (what Rails reports, monthly winners, the profile
   * report and the subject tier worker read). The snapshot is built from the frozen content, never sent by
   * the app; sub_category_id (of the exercise's lesson) is in `attributes`, where SessionTierUpdateService reads it.
   */
  private async writeAttempt(tx: Tx, session: SessionRow, item: ItemRow, c: ExerciseContent, status: number, next: ItemRow): Promise<bigint> {
    const [lesson] = await tx.$queryRaw<{ sub_category_id: bigint | null }[]>`SELECT sub_category_id FROM bx_block_profile_lessons WHERE id = ${item.lesson_id}`;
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
        lesson_id: Number(item.lesson_id),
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
      INSERT INTO arena_attempts (arena_session_id, time_taken_in_seconds, status, is_retry, retry_count, xp_earned, question_bank_snapshot, created_at, updated_at)
      VALUES (${session.id}, ${seconds}, ${status}, ${next.retry_count > 0}, ${next.retry_count}, 0, ${JSON.stringify(snapshot)}::jsonb, ${NOW}, ${NOW})
      RETURNING id`;
    await tx.$executeRaw`UPDATE arena_sessions SET total_questions = COALESCE(total_questions, 0) + 1, updated_at = ${NOW} WHERE id = ${session.id}`;
    return row.id;
  }

  private summary(session: SessionRow, items: ItemRow[], unitShadowUnlocked: boolean) {
    const progress = progressOf(items);
    const target = TRAINING_TARGET_CORRECT;
    const started = session.status === ARENA_STATUS.started;
    const earned = session.status === ARENA_STATUS.completed && progress.correct >= target;
    const answersXp = items.reduce((s, i) => s + (i.xp_awarded ?? 0), 0);
    const entryXp = session.entry_xp;
    return {
      ...sessionFields(
        {
          id: session.id,
          status: ARENA_STATUS_NAME[session.status] ?? 'exited',
          started: session.status === ARENA_STATUS.started,
          ended_reason: session.ended_reason,
          paused_at: session.paused_at,
          started_at: session.started_at,
          completed_at: session.completed_at,
          language_id: session.language_id,
        },
        items,
      ),
      unitId: Number(session.unit_id),
      xpEarned: entryXp + answersXp,
      targetCorrect: target,
      progress: { ...progress, stillPossible: progress.correct + progress.remaining >= target },
      timeLimitSeconds: TRAINING_TIME_LIMIT_SECONDS,
      remainingSeconds: started ? remainingSeconds(clockOf(session, items)) : 0,
      xp: { entry: entryXp, answers: answersXp, total: entryXp + answersXp },
      shadow: {
        earned,
        unlocked: !!session.shadow_unlocked,
        unitUnlocked: unitShadowUnlocked || !!session.shadow_unlocked,
        canClaim: earned && !session.shadow_unlocked && !unitShadowUnlocked,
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
      lessonId: Number(i.lesson_id),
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
      ? await db.$queryRaw<SessionRow[]>`SELECT ${SESSION_COLUMNS} FROM arena_sessions WHERE id = ${sessionId} AND account_id = ${accountId} AND ${TRAINING} FOR UPDATE`
      : await db.$queryRaw<SessionRow[]>`SELECT ${SESSION_COLUMNS} FROM arena_sessions WHERE id = ${sessionId} AND account_id = ${accountId} AND ${TRAINING}`;
    // Another user's run, other arenas and Rails runs (no frozen questions) answer like a missing one.
    if (!rows[0] || rows[0].flow_version !== TRAINING_FLOW_VERSION) throw notFound('Training Arena session');
    return rows[0];
  }

  /** Another training run of this unit (2.0 or Rails) already gave the Shadow. */
  private async unitShadowUnlocked(db: Db, session: SessionRow): Promise<boolean> {
    const [row] = await db.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM arena_sessions WHERE account_id = ${session.account_id} AND unit_id = ${session.unit_id} AND ${TRAINING}
                     AND shadow_unlocked = true AND id <> ${session.id}) AS found`;
    return !!row?.found;
  }

  private items(db: Db, sessionId: bigint) {
    return db.$queryRaw<ItemRow[]>`SELECT ${ITEM_COLUMNS} FROM arena_session_items WHERE arena_session_id = ${sessionId} ORDER BY position`;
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
