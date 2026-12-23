import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { exerciseState, progressOf, sessionFields } from '../common/exercise-session';
import { CLOCK_COLUMNS, creditForCall, creditOnResume } from '../common/session-clock';
import { XP_KEYS, XpService } from '../xp/xp.service';
import { ContentVersionsService } from './content-versions.service';
import { ExerciseContent, generateVariant, isGradable, kindOf, loadLessonContent, MicroLessonContent } from './exercise-content';
import { BananaReward, drawBanana, openBanana } from '../banana-rewards/banana-draw';
import { AnswerShapeError, correctAnswerOf, grade, StepProgress } from './grading';
import { OptionKeys } from './option-keys';
import { ImageLinks, toPublic, withImages } from './public-view';
import { ATTEMPT_STATUS, lessonAttemptXpMetadata, railsGrade, SESSION_STATUS, setLessonAttemptXp, writeLessonAttempt } from './rails-compat';
import { afterLearningCompleted, CompletionGoals } from '../streak/streak.service';

type Tx = Prisma.TransactionClient;
type Row = Record<string, any>;

const CLOSED = new Set(['correct', 'solution', 'skipped', 'revealed']);
const STATUS_NAME = ['started', 'completed', 'exited'] as const;
const FLOW_VERSION = 2;

export type ExerciseAction = 'answer' | 'hint' | 'solution' | 'skip';

interface SessionRow {
  id: bigint;
  account_id: bigint;
  lesson_id: bigint;
  status: number;
  started_at: Date | null;
  completed_at: Date | null;
  language_id: bigint | null;
  last_activity_at: Date | null;
  flow_version: number | null;
  micro_lesson_versions: Record<string, string> | null;
  summary_video_xp: number | null;
  lesson_total_questions: number | null;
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
  gradable: boolean;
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

const SESSION_COLUMNS = Prisma.sql`id, account_id, lesson_id, status, started_at, completed_at, language_id, last_activity_at, flow_version,
  micro_lesson_versions, summary_video_xp, lesson_total_questions, ended_reason, ${CLOCK_COLUMNS}`;
const ITEM_COLUMNS = Prisma.sql`id, position, micro_lesson_id, exercise_id, content_version_id, seed, generated, gradable, state, attempts, retry_count,
  hint_used, step_progress, final_answer, final_correct, xp_awarded, time_spent_seconds, last_request_id, last_response`;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

const sessionPaused = () => new AppError(409, 'SESSION_PAUSED', 'This lesson session is paused: open the lesson again (start) to continue.');
const sessionClosed = (row: SessionRow) =>
  new AppError(409, 'SESSION_CLOSED', row.status === SESSION_STATUS.completed ? 'This lesson session is completed.' : 'This lesson session has ended. Start the lesson again.');
const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

/**
 * The app lesson flow: sessions with frozen content, backend grading, retries and XP.
 * Every action locks the session row, then the exercise row, and saves the state change, the Rails
 * rows (lesson_attempts, lesson_sessions counters) and the XP award in one transaction.
 * Time is the server's (common/session-clock), and only exercises are timed, as in Puzzle Mix and Training Arena:
 * `shown` starts the clock on an exercise, its actions credit the stretch since the last call to it. Theory,
 * videos and summaries are not timed (opened, summary-viewed and shown move the mark without crediting).
 * Pause stops the clock and only the start call resumes. A session never expires: it ends by complete, exit or restart.
 */
@Injectable()
export class LessonService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: ContentVersionsService,
    private readonly xp: XpService,
    private readonly storage: StorageService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** The app's option keys of a session item (option-keys.ts). */
  private keys(i: Pick<ItemRow, 'seed'>, content: ExerciseContent): OptionKeys {
    const secret = this.env.app.jwtSecret;
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'The Lesson is not configured on the server (APP_JWT_SECRET).');
    return new OptionKeys(content, secret, i.seed);
  }

  private async ready() {
    if (!(await hasDbChange(this.prisma, 'lessonFlow')) || !(await hasDbChange(this.prisma, 'sessionTime'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'The Lesson needs database changes 007 and 011 (lesson_session_items, paused_at).');
    }
  }

  // ------------------------------------------------------------------ sessions

  /**
   * Resumes the user's open session of this lesson (paused or not, however long ago), or starts one with the
   * lesson's content frozen. Resuming clears the pause; the time away is not counted (a session left active
   * because its pause call never arrived gets LOST_PAUSE_CREDIT_SECONDS of the gap at most, on its next open exercise).
   */
  async start(accountId: bigint, lessonId: bigint, restart: boolean) {
    await this.ready();
    const { sessionId, resumed } = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lesson-session:${accountId}:${lessonId}`}))`;
        const open = await tx.$queryRaw<SessionRow[]>`
          SELECT ${SESSION_COLUMNS} FROM lesson_sessions WHERE account_id = ${accountId} AND lesson_id = ${lessonId} AND status = 0 ORDER BY id DESC FOR UPDATE`;
        const resumable = restart ? undefined : open.find((s) => s.flow_version === FLOW_VERSION);
        for (const s of open) {
          if (s === resumable) continue;
          const reason = s.flow_version === FLOW_VERSION ? 'restarted' : 'replaced';
          await tx.$executeRaw`
            UPDATE lesson_sessions SET status = ${SESSION_STATUS.exited}, ended_reason = ${reason}, completed_at = ${NOW}, paused_at = NULL, updated_at = ${NOW}
            WHERE id = ${s.id}`;
        }
        if (resumable) {
          const resumedItems = await this.items(tx, resumable.id);
          if (resumedItems.length && resumedItems.every((i) => CLOSED.has(i.state))) {
            // Every exercise finished before completion became automatic: it completes now (the result screen).
            await this.markCompleted(tx, resumable.id);
            return { sessionId: resumable.id, resumed: true };
          }
          const credit = creditOnResume({ pausedAt: resumable.paused_at, gapSeconds: resumable.gap_seconds });
          await this.creditNextExercise(tx, resumable.id, credit.seconds);
          await tx.$executeRaw`UPDATE lesson_sessions SET paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${resumable.id}`;
          return { sessionId: resumable.id, resumed: true };
        }

        const [account] = await tx.$queryRaw<{ app_language_id: bigint; country_id: bigint | null }[]>`
          SELECT a.app_language_id, p.country_id FROM accounts a
          LEFT JOIN LATERAL (SELECT country_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
          WHERE a.id = ${accountId}`;
        const languageId = account.app_language_id;
        const content = await loadLessonContent(tx, lessonId, languageId);
        // Lessons of another country are not offered by the curriculum and answer like a missing lesson.
        if (!content || (account.country_id != null && content.lesson.countryId !== Number(account.country_id))) throw notFound('Lesson');
        if (!content.microLessons.length) throw new AppError(422, 'LESSON_NOT_AVAILABLE', 'This lesson has no content yet.');

        const mlVersions: Record<string, string> = {};
        for (const ml of content.microLessons) mlVersions[ml.microLessonId] = String(await this.versions.idFor(tx, 'micro_lesson', ml.microLessonId, languageId, ml));
        const items: Array<{ c: ExerciseContent; versionId: bigint; seed: number; generated: ExerciseContent | null }> = [];
        for (const c of content.exercises) {
          const seed = randomInt(1, 2 ** 31 - 1);
          const generated = c.variables?.length ? generateVariant(c, seed) : null;
          if (c.variables?.length && !generated) continue;
          items.push({ c, versionId: await this.versions.idFor(tx, 'exercise', c.exerciseId, languageId, c), seed, generated });
        }
        const graded = items.filter((i) => isGradable(i.c)).length;
        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO lesson_sessions (account_id, lesson_id, total_questions, status, started_at, created_at, updated_at, lesson_total_questions,
                                       summary_video_xp, language_id, last_activity_at, flow_version, micro_lesson_versions)
          VALUES (${accountId}, ${lessonId}, 0, ${SESSION_STATUS.started}, ${NOW}, ${NOW}, ${NOW}, ${graded}, 0, ${languageId}, ${NOW}, ${FLOW_VERSION},
                  ${JSON.stringify(mlVersions)}::jsonb)
          RETURNING id`;
        for (const [position, i] of items.entries()) {
          await tx.$executeRaw`
            INSERT INTO lesson_session_items (lesson_session_id, position, micro_lesson_id, exercise_id, content_version_id, seed, generated, gradable)
            VALUES (${session.id}, ${position + 1}, ${i.c.microLessonId}, ${i.c.exerciseId}, ${i.versionId}, ${i.seed},
                    ${i.generated ? JSON.stringify(i.generated) : null}::jsonb, ${isGradable(i.c)})`;
        }
        return { sessionId: session.id, resumed: false };
      },
      { timeout: 30_000 },
    );
    return this.view(accountId, sessionId, resumed);
  }

  /** The user's latest Lesson session (any status), as Puzzle Mix and Training Arena; null when there is none. */
  async current(accountId: bigint) {
    await this.ready();
    const [row] = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM lesson_sessions WHERE account_id = ${accountId} AND flow_version = ${FLOW_VERSION} ORDER BY id DESC LIMIT 1`;
    return row ? this.view(accountId, row.id) : null;
  }

  /** The session with its frozen micro lessons and exercises (public content only) and each exercise's state. */
  async view(accountId: bigint, sessionId: bigint, resumed = false) {
    await this.ready();
    const session = await this.ownSession(this.prisma, accountId, sessionId);
    const items = await this.items(this.prisma, sessionId);
    const { contents, microLessons } = await this.contents(session, items);
    const links = await this.links([...contents.values()], microLessons);
    const viewed = await this.summariesViewed(accountId, microLessons.map((m) => m.microLessonId));
    return {
      session: { ...this.summary(session, items, microLessons, session.status === SESSION_STATUS.completed ? await openBanana(this.prisma, accountId, sessionId) : null), resumed },
      microLessons: microLessons.map((ml) => ({
        id: ml.microLessonId,
        name: ml.name,
        description: ml.description,
        type: ml.microLessonType,
        summaryVideoUrl: this.fileLink(links, ml.files.summaryVideo),
        summaryPdfUrl: this.fileLink(links, ml.files.summaryPdf),
        cheatsheetPdfUrl: this.fileLink(links, ml.files.cheatsheetPdf),
        summaryViewed: viewed.has(ml.microLessonId),
        exercises: items.filter((i) => Number(i.micro_lesson_id) === ml.microLessonId).map((i) => this.itemView(i, contents.get(String(i.id))!, links.images, true)),
      })),
    };
  }

  /**
   * Completes the session (the Rails status completed counts it for daily goals and the curriculum), then checks the
   * student's daily goal and streak (streak/streak.service.ts) and draws the banana (banana-rewards/banana-draw.ts) when it
   * really changed now. The banana first: it locks the account row, always taken before the streak's lock.
   */
  private async markCompleted(tx: Tx, sessionId: bigint): Promise<{ goals: CompletionGoals | null; bananaReward: BananaReward | null }> {
    const [done] = await tx.$queryRaw<{ account_id: bigint }[]>`
      UPDATE lesson_sessions SET status = ${SESSION_STATUS.completed}, completed_at = ${NOW}, ended_reason = 'completed', paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW}
      WHERE id = ${sessionId} AND status = ${SESSION_STATUS.started}
      RETURNING account_id`;
    if (!done) return { goals: null, bananaReward: null };
    const bananaReward = await drawBanana(tx, done.account_id, sessionId);
    return { goals: await afterLearningCompleted(tx, this.xp, done.account_id, 'lesson'), bananaReward };
  }

  async exit(accountId: bigint, sessionId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, accountId, sessionId);
      if (session.status !== SESSION_STATUS.started) throw sessionClosed(session);
      // Nothing is credited: only exercise actions and pause (naming the exercise on screen) count time.
      await tx.$executeRaw`
        UPDATE lesson_sessions SET status = ${SESSION_STATUS.exited}, ended_reason = 'exited', completed_at = ${NOW}, paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW}
        WHERE id = ${sessionId}`;
      return this.summary(await this.ownSession(tx, accountId, sessionId), await this.items(tx, sessionId), []);
    });
  }

  /**
   * Pause (the app went to the background, or the student left the lesson screen): on an exercise
   * (`exerciseId`), the stretch since the last call is credited to it; on theory, a video or the summary
   * (no `exerciseId`), nothing is credited. Then the clock stops. Never an error for a paused or ended session
   * (it answers its state), so a background event is always safe to send. Only the start call resumes.
   */
  async pause(accountId: bigint, sessionId: bigint, on: { exerciseId?: number } = {}) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, accountId, sessionId);
      if (session.status === SESSION_STATUS.started && !session.paused_at) {
        if (on.exerciseId != null) await this.creditExercise(tx, sessionId, on.exerciseId, creditForCall({ pausedAt: null, gapSeconds: session.gap_seconds }).seconds);
        await tx.$executeRaw`UPDATE lesson_sessions SET paused_at = ${NOW}, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      }
      const now = await this.ownSession(tx, accountId, sessionId);
      return this.summary(now, await this.items(tx, sessionId), []);
    });
  }

  /**
   * An exercise is on screen (first shown, or shown again after going back to theory or a video): the clock
   * starts on it. Nothing is credited: what was on screen before (theory, video, summary) is not timed.
   */
  async shown(accountId: bigint, sessionId: bigint, exerciseId: number) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      await this.activeSession(tx, accountId, sessionId);
      const [item] = await tx.$queryRaw<{ time_spent_seconds: number }[]>`
        SELECT time_spent_seconds FROM lesson_session_items WHERE lesson_session_id = ${sessionId} AND exercise_id = ${exerciseId}`;
      if (!item) throw notFound('Exercise in this session');
      await tx.$executeRaw`UPDATE lesson_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return { exerciseId, timeSpentSeconds: item.time_spent_seconds };
    });
  }

  // ------------------------------------------------------------------ micro lessons

  /** Records the first opening of a micro lesson in this session (lesson_progresses, curriculum "first progress"). */
  async opened(accountId: bigint, sessionId: bigint, microLessonId: number) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.activeSession(tx, accountId, sessionId);
      this.microLessonVersion(session, microLessonId);
      const group = `lesson_session:${sessionId}`;
      const [seen] = await tx.$queryRaw<{ id: bigint }[]>`
        SELECT id FROM bx_block_educational_gamification_lesson_progresses WHERE progress_group = ${group} AND micro_lesson_id = ${microLessonId} LIMIT 1`;
      if (!seen) {
        await tx.$executeRaw`
          INSERT INTO bx_block_educational_gamification_lesson_progresses (progress_group, start_at, account_id, micro_lesson_id, lesson_id, created_at, updated_at)
          VALUES (${group}, ${NOW}, ${accountId}, ${microLessonId}, ${session.lesson_id}, ${NOW}, ${NOW})`;
      }
      // Theory and videos are not timed: the mark moves, nothing is credited.
      await tx.$executeRaw`UPDATE lesson_sessions SET last_activity_at = ${NOW} WHERE id = ${sessionId}`;
      // A lesson without exercises completes when its last micro lesson is opened (with exercises: at the last one).
      let completion: Awaited<ReturnType<LessonService['markCompleted']>> = { goals: null, bananaReward: null };
      if (!(await this.items(tx, sessionId)).length) {
        const [n] = await tx.$queryRaw<{ n: number }[]>`
          SELECT COUNT(DISTINCT micro_lesson_id)::int AS n FROM bx_block_educational_gamification_lesson_progresses WHERE progress_group = ${group}`;
        if ((n?.n ?? 0) >= Object.keys(session.micro_lesson_versions ?? {}).length) completion = await this.markCompleted(tx, sessionId);
      }
      return { microLessonId, firstTime: !seen, ...completion };
    });
  }

  /** 50 XP the first time the user watches this micro lesson's summary video to the end, ever (shared with Rails). */
  async summaryViewed(accountId: bigint, sessionId: bigint, microLessonId: number) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      // Also after the lesson completed: its summary video can come after the last exercise.
      const session = await this.lockSession(tx, accountId, sessionId);
      if (session.status === SESSION_STATUS.exited) throw sessionClosed(session);
      if (session.status === SESSION_STATUS.started && session.paused_at) throw sessionPaused();
      const [ml] = (await this.versions.get<MicroLessonContent>(tx, [BigInt(this.microLessonVersion(session, microLessonId))])).values();
      if (!ml?.files.summaryVideo) throw new AppError(422, 'NO_SUMMARY_VIDEO', 'This micro lesson has no summary video.');
      // Videos are not timed: the mark moves, nothing is credited.
      await tx.$executeRaw`UPDATE lesson_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
      const source = { source_id: microLessonId, source_type: 'MicroLesson' };
      if (await this.xp.hasAward(tx, accountId, XP_KEYS.microLessonSummaryViewed, source)) return { microLessonId, alreadyViewed: true, xpAwarded: 0, xpCredited: 0 };
      const award = await this.xp.award(
        tx,
        accountId,
        XP_KEYS.microLessonSummaryViewed,
        { ...source, source: 'app_v2', lesson_session_id: Number(sessionId) },
        `Viewed summary for MicroLesson #${microLessonId}`,
      );
      await tx.$executeRaw`
        UPDATE lesson_sessions SET summary_video_xp = COALESCE(summary_video_xp, 0) + ${award.baseXp}, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return { microLessonId, alreadyViewed: false, xpAwarded: award.baseXp, xpCredited: award.creditedXp };
    });
  }

  // ------------------------------------------------------------------ exercises

  /**
   * One exercise action. `answer` is graded here against the frozen content; a wrong answer adds a
   * retry; Hint, Solution and Skip are only allowed after a wrong answer. A repeated requestId gets
   * the first response back without acting again.
   */
  async act(accountId: bigint, sessionId: bigint, exerciseId: number, action: ExerciseAction, body: { requestId: string; answer?: unknown; timeSpentSeconds?: number }) {
    await this.ready();
    const fingerprint = createHash('sha256').update(JSON.stringify([action, body.answer ?? null])).digest('hex');
    const outcome = await this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, accountId, sessionId);
      if (session.status !== SESSION_STATUS.started) throw sessionClosed(session);
      const [item] = await tx.$queryRaw<ItemRow[]>`
        SELECT ${ITEM_COLUMNS} FROM lesson_session_items WHERE lesson_session_id = ${sessionId} AND exercise_id = ${exerciseId} FOR UPDATE`;
      if (!item) throw notFound('Exercise in this session');
      if (item.last_request_id === body.requestId && item.last_response) {
        if (item.last_response.fingerprint !== fingerprint) throw new AppError(409, 'REQUEST_ID_REUSED', 'This requestId was already used for a different action.');
        return { response: item.last_response.response };
      }
      if (session.paused_at) throw sessionPaused();
      const content = item.generated ?? (await this.versions.get<ExerciseContent>(tx, [item.content_version_id])).get(String(item.content_version_id))!;
      const keys = this.keys(item, content);
      const closed = CLOSED.has(item.state);
      // The server's clock: the stretch since the last call belongs to this exercise (the app sends no time).
      const { seconds } = creditForCall({ pausedAt: null, gapSeconds: session.gap_seconds });
      const next = { ...item, time_spent_seconds: item.time_spent_seconds + seconds };
      const extra: Row = {};
      let result: string;

      if (action === 'answer' && !item.gradable) {
        // A memory card is not graded: answering it with { reveal: true } turns it over.
        if (closed) throw new AppError(409, 'EXERCISE_CLOSED');
        if ((body.answer as { reveal?: unknown } | undefined)?.reveal !== true) {
          throw new AppError(422, 'VALIDATION_FAILED', 'A memory card is answered with { "reveal": true }.', { answer: ['A memory card is answered with { "reveal": true }'] });
        }
        next.state = 'revealed';
        extra.back = (correctAnswerOf(content) as { back: string | null }).back;
        result = 'revealed';
      } else if (action === 'answer') {
        if (closed) throw new AppError(409, 'EXERCISE_CLOSED');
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
        if (closed) throw new AppError(409, 'EXERCISE_CLOSED');
        if (item.state !== 'retrying') throw new AppError(409, 'RETRY_REQUIRED', 'Hint, Solution and Skip are available after a wrong answer.');
        if (action === 'hint') {
          next.hint_used = true;
          extra.hint = content.hint;
          result = 'hint';
        } else {
          next.state = action === 'solution' ? 'solution' : 'skipped';
          next.final_correct = false;
          if (action === 'solution') {
            extra.solution = content.solution;
            extra.correctAnswer = keys.answerOut(correctAnswerOf(content));
          }
          result = next.state;
        }
      }

      // Closing: the Rails row, the XP, and the micro lesson's end time when it was its last exercise.
      let award = { baseXp: 0, creditedXp: 0, accountsEventPointId: null as bigint | null };
      let lessonAttemptId: bigint | null = null;
      // As Rails: the lesson_attempts row first, then the XP with its id in the metadata, then xp_earned.
      if (!closed && CLOSED.has(next.state) && next.gradable) {
        const status = next.state === 'correct' ? (next.hint_used ? ATTEMPT_STATUS.hint : ATTEMPT_STATUS.attempted) : next.state === 'solution' ? ATTEMPT_STATUS.solution : ATTEMPT_STATUS.skipped;
        lessonAttemptId = await writeLessonAttempt(tx, {
          sessionId,
          content,
          contentVersionId: item.content_version_id,
          status,
          retryCount: next.retry_count,
          xpEarned: 0,
          timeSpentSeconds: next.time_spent_seconds,
        });
        if (next.state === 'correct') {
          const isRetry = next.retry_count > 0;
          award = await this.xp.award(
            tx,
            accountId,
            isRetry ? XP_KEYS.correctAfterRetry : XP_KEYS.correctFirstAttempt,
            lessonAttemptXpMetadata({ lessonAttemptId, sessionId, lessonId: session.lesson_id, isRetry, microLessonId: item.micro_lesson_id, exerciseId }),
            null,
          );
          if (award.accountsEventPointId != null) await setLessonAttemptXp(tx, lessonAttemptId, award.baseXp);
        }
        next.xp_awarded = award.baseXp;
      }

      const all = await this.items(tx, sessionId);
      const merged = all.map((i) => (i.id === item.id ? (next as ItemRow) : i));
      if (CLOSED.has(next.state) && merged.filter((i) => i.micro_lesson_id === item.micro_lesson_id).every((i) => CLOSED.has(i.state))) {
        await tx.$executeRaw`
          UPDATE bx_block_educational_gamification_lesson_progresses SET end_at = ${NOW}, updated_at = ${NOW}
          WHERE progress_group = ${`lesson_session:${sessionId}`} AND micro_lesson_id = ${item.micro_lesson_id} AND end_at IS NULL`;
      }
      // The last exercise finished: the lesson completes (as Puzzle Mix and Training Arena); the session gives the result.
      let ended: SessionRow = session;
      let goals: CompletionGoals | null = null;
      let bananaReward: BananaReward | null = null;
      if (!closed && CLOSED.has(next.state) && merged.every((i) => CLOSED.has(i.state))) {
        ({ goals, bananaReward } = await this.markCompleted(tx, sessionId));
        ended = { ...session, status: SESSION_STATUS.completed, ended_reason: 'completed', completed_at: new Date(), paused_at: null };
      }
      const response: Row = {
        result,
        exercise: this.state(next as ItemRow, keys),
        xpAwarded: award.baseXp,
        xpCredited: award.creditedXp,
        goals,
        ...extra,
        session: this.summary(ended, merged, [], bananaReward),
      };
      await tx.$executeRaw`
        UPDATE lesson_session_items SET
          state = ${next.state}, attempts = ${next.attempts}, retry_count = ${next.retry_count}, hint_used = ${next.hint_used},
          step_progress = ${next.step_progress ? JSON.stringify(next.step_progress) : null}::jsonb,
          final_answer = ${next.final_answer === undefined || next.final_answer === null ? null : JSON.stringify(next.final_answer)}::jsonb,
          final_correct = ${next.final_correct}, xp_awarded = ${next.xp_awarded},
          accounts_event_point_id = COALESCE(${award.accountsEventPointId}, accounts_event_point_id),
          lesson_attempt_id = COALESCE(${lessonAttemptId}, lesson_attempt_id),
          time_spent_seconds = ${next.time_spent_seconds},
          first_answered_at = CASE WHEN ${action === 'answer'} THEN COALESCE(first_answered_at, now()) ELSE first_answered_at END,
          closed_at = CASE WHEN ${CLOSED.has(next.state) && !closed} THEN now() ELSE closed_at END,
          last_request_id = ${body.requestId}::uuid, last_response = ${JSON.stringify({ fingerprint, response })}::jsonb, updated_at = now()
        WHERE id = ${item.id}`;
      await tx.$executeRaw`UPDATE lesson_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      return { response, content };
    });
    return this.withImageLinks(outcome.response, ('content' in outcome ? outcome.content : null) ?? null, exerciseId, sessionId);
  }

  // ------------------------------------------------------------------ helpers

  private summary(session: SessionRow, items: ItemRow[], microLessons: MicroLessonContent[], bananaReward: BananaReward | null = null) {
    const progress = progressOf(items);
    const xpEarned = items.reduce((s, i) => s + (i.xp_awarded ?? 0), 0) + (session.summary_video_xp ?? 0);
    return {
      ...sessionFields(
        {
          id: session.id,
          status: STATUS_NAME[session.status] ?? 'exited',
          started: session.status === SESSION_STATUS.started,
          ended_reason: session.ended_reason,
          paused_at: session.paused_at,
          started_at: session.started_at,
          completed_at: session.completed_at,
          language_id: session.language_id,
        },
        items,
      ),
      lessonId: Number(session.lesson_id),
      xpEarned,
      progress: { ...progress, completion: progress.total ? Math.round((progress.answered / progress.total) * 100) : 100 },
      // The result screen (Rails grade 1 to 10, null until completed) and the minutes counted for daily goals.
      grade: session.status === SESSION_STATUS.completed ? railsGrade(progress.correctFirstTry, session.lesson_total_questions ?? 0) : null,
      minutes: Math.floor(items.reduce((s, i) => s + i.time_spent_seconds, 0) / 60),
      bananaReward,
      ...(microLessons.length ? { maxXp: progress.total * 10 + microLessons.filter((m) => m.files.summaryVideo).length * 50 } : {}),
    };
  }

  private state(i: ItemRow, keys: OptionKeys) {
    return exerciseState(i, keys.steps(i.step_progress));
  }

  private itemView(i: ItemRow, content: ExerciseContent, images: ImageLinks, withResult: boolean) {
    const closed = CLOSED.has(i.state);
    const keys = this.keys(i, content);
    return {
      ...this.state(i, keys),
      microLessonId: Number(i.micro_lesson_id),
      template: !!i.generated,
      gradable: i.gradable,
      content: toPublic(content, i.seed, images, keys),
      ...(withResult && closed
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

  private async ownSession(db: Tx | PrismaService, accountId: bigint, sessionId: bigint, lock = false): Promise<SessionRow> {
    const rows = lock
      ? await db.$queryRaw<SessionRow[]>`SELECT ${SESSION_COLUMNS} FROM lesson_sessions WHERE id = ${sessionId} AND account_id = ${accountId} FOR UPDATE`
      : await db.$queryRaw<SessionRow[]>`SELECT ${SESSION_COLUMNS} FROM lesson_sessions WHERE id = ${sessionId} AND account_id = ${accountId}`;
    // Another user's session and Rails-flow sessions answer like a missing one.
    if (!rows[0] || rows[0].flow_version !== FLOW_VERSION) throw notFound('Lesson session');
    return rows[0];
  }

  private lockSession(tx: Tx, accountId: bigint, sessionId: bigint) {
    return this.ownSession(tx, accountId, sessionId, true);
  }

  private async activeSession(tx: Tx, accountId: bigint, sessionId: bigint) {
    const session = await this.lockSession(tx, accountId, sessionId);
    if (session.status !== SESSION_STATUS.started) throw sessionClosed(session);
    if (session.paused_at) throw sessionPaused();
    return session;
  }

  /** Adds server-counted seconds to an exercise of the session. */
  private async creditExercise(tx: Tx, sessionId: bigint, exerciseId: number, seconds: number) {
    if (seconds <= 0) return;
    await tx.$executeRaw`
      UPDATE lesson_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE lesson_session_id = ${sessionId} AND exercise_id = ${exerciseId}`;
  }

  /** Adds server-counted seconds to the first exercise not finished yet (what is on screen when the app names nothing). */
  private async creditNextExercise(tx: Tx, sessionId: bigint, seconds: number) {
    if (seconds <= 0) return;
    await tx.$executeRaw`
      UPDATE lesson_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM lesson_session_items WHERE lesson_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped', 'revealed') ORDER BY position LIMIT 1)`;
  }

  private microLessonVersion(session: SessionRow, microLessonId: number): string {
    const id = session.micro_lesson_versions?.[String(microLessonId)];
    if (!id) throw notFound('Micro lesson in this session');
    return id;
  }

  private items(db: Tx | PrismaService, sessionId: bigint) {
    return db.$queryRaw<ItemRow[]>`SELECT ${ITEM_COLUMNS} FROM lesson_session_items WHERE lesson_session_id = ${sessionId} ORDER BY position`;
  }

  /** Frozen content of each item (its generated template question, or its version) and of each micro lesson. */
  private async contents(session: SessionRow, items: ItemRow[]) {
    const mlIds = Object.values(session.micro_lesson_versions ?? {}).map((id) => BigInt(id));
    const versions = await this.versions.get<ExerciseContent | MicroLessonContent>(this.prisma, [...items.map((i) => i.content_version_id), ...mlIds]);
    const contents = new Map<string, ExerciseContent>();
    for (const i of items) contents.set(String(i.id), i.generated ?? (versions.get(String(i.content_version_id)) as ExerciseContent));
    const microLessons = mlIds
      .map((id) => versions.get(String(id)) as MicroLessonContent)
      .filter(Boolean)
      .sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) || a.microLessonId - b.microLessonId);
    return { contents, microLessons };
  }

  /** Signed links for the frozen blobs: exercise images (by content image id) and micro lesson files (by blob id). */
  private async links(contents: ExerciseContent[], microLessons: MicroLessonContent[]) {
    const imageBlobs = contents.flatMap((c) => c.images.filter((i) => i.blobId != null).map((i) => ({ id: i.contentImageId, blob: i.blobId! })));
    const fileBlobs = microLessons.flatMap((m) => [m.files.summaryVideo, m.files.summaryPdf, m.files.cheatsheetPdf]).filter((b): b is number => b != null);
    const urls = await this.storage.urlsForBlobs([...imageBlobs.map((i) => i.blob), ...fileBlobs]);
    const images: ImageLinks = new Map(imageBlobs.map((i) => [i.id, urls.get(String(i.blob)) ?? null]));
    return { images, files: urls };
  }

  private fileLink(links: { files: Map<string, string | null> }, blobId: number | null) {
    return blobId == null ? null : (links.files.get(String(blobId)) ?? null);
  }

  /** Micro lessons this user already got the summary XP for (Rails or Node). */
  private async summariesViewed(accountId: bigint, microLessonIds: number[]): Promise<Set<number>> {
    if (!microLessonIds.length) return new Set();
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT ap.metadata->>'source_id' AS id
      FROM bx_block_educational_gamification_accounts_event_points ap
      JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE ap.account_id = ${accountId} AND e.key = ${XP_KEYS.microLessonSummaryViewed} AND ap.metadata->>'source_type' = 'MicroLesson'
        AND ap.metadata->>'source_id' = ANY(${microLessonIds.map(String)}::text[])`;
    return new Set(rows.map((r) => Number(r.id)));
  }

  /** Hint, solution and memory-card backs can hold image keys: replace them with signed links. */
  private async withImageLinks(response: Row, content: ExerciseContent | null, exerciseId: number, sessionId: bigint) {
    let c = content;
    if (!c && (response.hint || response.solution || response.back)) {
      const [item] = await this.prisma.$queryRaw<ItemRow[]>`SELECT ${ITEM_COLUMNS} FROM lesson_session_items WHERE lesson_session_id = ${sessionId} AND exercise_id = ${exerciseId}`;
      c = item?.generated ?? (item ? (await this.versions.get<ExerciseContent>(this.prisma, [item.content_version_id])).get(String(item.content_version_id))! : null);
    }
    if (!c || !(response.hint || response.solution || response.back)) return response;
    const { images } = await this.links([c], []);
    return {
      ...response,
      ...(response.hint ? { hint: withImages(response.hint, c, images) } : {}),
      ...(response.solution ? { solution: withImages(response.solution, c, images) } : {}),
      ...(response.back ? { back: withImages(response.back, c, images) } : {}),
    };
  }
}

export { kindOf };
