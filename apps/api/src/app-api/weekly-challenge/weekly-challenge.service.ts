import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import {
  actionFingerprint,
  applyAction,
  awardCorrect,
  CLOSED_STATES,
  currentOf,
  ExerciseAction,
  replayOf,
  RunItemRow,
  RunTables,
  saveItem,
  saveNotTaken,
  writeRailsAttempt,
} from '../common/competition-run';
import { exerciseState, progressOf, sessionFields } from '../common/exercise-session';
import { planFixed, rngOf, usableExercises } from '../common/question-plan';
import { ContentVersionsService } from '../lesson/content-versions.service';
import { ExerciseContent, loadExercisesByIds } from '../lesson/exercise-content';
import { correctAnswerOf } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, toPublic, withImages } from '../lesson/public-view';
import { ShadowDisplayService } from '../shadow-display/shadow-display.service';
import { ShadowRewardService } from '../rewards/shadow-reward.service';
import { XpService } from '../xp/xp.service';
import { ChallengeClock, ClockEnd, clockCredit, clockRemaining, CreditMode } from '../common/challenge-clock';
import {
  CHALLENGE_STATUS,
  COMPETITION_TYPE,
  EndedReason,
  WEEKLY_CHALLENGES_PER_SHADOW,
  WEEKLY_FLOW_VERSION,
  WEEKLY_RECENT_RESULTS,
  WEEKLY_STATUS,
  WEEKLY_STATUS_NAME,
  WEEKLY_TIME_LIMIT_SECONDS,
  WEEKLY_TIME_ZONE,
  allCorrect,
  shadowRuleFrom,
  streakOf,
  weekResultOf,
} from './weekly-challenge.rules';
import { endSession } from './weekly-challenge.sessions';
import { afterLearningCompleted, CompletionGoals } from '../streak/streak.service';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Row = Record<string, any>;

export type WeeklyAction = ExerciseAction;

const TABLES: RunTables = {
  sessions: 'weekly_challenge_sessions',
  items: 'weekly_challenge_session_items',
  attempts: 'weekly_challenge_attempts',
  sessionColumn: 'weekly_challenge_session_id',
  attemptColumn: 'weekly_challenge_attempt_id',
};
const CLOSED = CLOSED_STATES;
const FLOW = 'weekly_challenge';
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/**
 * A session that counts for the monthly progress: completed, with its exercises answered. An old Rails session (one
 * question, flow_version NULL) counts only with its attempt row: Rails could mark a session completed without an answer
 * (session_complete), and its own progress (WeeklyChallengeSession.progress_for) did not count those either.
 */
const COUNTED = Prisma.sql`status = ${WEEKLY_STATUS.completed} AND completed_at IS NOT NULL
  AND (flow_version = ${WEEKLY_FLOW_VERSION} OR EXISTS (SELECT 1 FROM weekly_challenge_attempts a WHERE a.weekly_challenge_session_id = weekly_challenge_sessions.id))`;
/** The month of a UTC timestamp in India time, as YYYY-MM. */
const monthOf = (column: Prisma.Sql) => Prisma.sql`to_char((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${WEEKLY_TIME_ZONE}, 'YYYY-MM')`;

interface SessionRow {
  id: bigint;
  account_id: bigint;
  weekly_challenge_id: bigint;
  status: number;
  started_at: Date | null;
  completed_at: Date | null;
  shadow_unlocked: boolean | null;
  flow_version: number | null;
  language_id: bigint | null;
  ended_reason: string | null;
  paused_at: Date | null;
  /** Seconds since the time mark (last_activity_at), by the database clock. */
  gap_seconds: number;
  /** Active seconds used of the 5 minutes: the sum of its exercises' time. */
  used_seconds: number;
  /** Seconds left of the live window, by the database clock (negative once past). */
  window_left: number;
  challenge_status: number;
  title: string;
  lesson_id: bigint;
  week_end_date: Date;
}
/** An exercise of the session: the shared row (common/competition-run) and the challenge's lesson. */
interface ItemRow extends RunItemRow {
  lesson_id: bigint;
}

const SESSION_COLUMNS = Prisma.sql`s.id, s.account_id, s.weekly_challenge_id, s.status, s.started_at, s.completed_at, s.shadow_unlocked, s.flow_version,
  s.language_id, s.ended_reason, s.paused_at,
  GREATEST(0, EXTRACT(EPOCH FROM (${NOW} - COALESCE(s.last_activity_at, s.started_at, ${NOW}))))::int AS gap_seconds,
  (SELECT COALESCE(SUM(i.time_spent_seconds), 0) FROM weekly_challenge_session_items i WHERE i.weekly_challenge_session_id = s.id)::int AS used_seconds,
  FLOOR(EXTRACT(EPOCH FROM (w.week_end_date - ${NOW})))::int AS window_left,
  w.status AS challenge_status, w.title, w.lesson_id, w.week_end_date`;
const ITEM_COLUMNS = Prisma.sql`id, position, lesson_id, micro_lesson_id, exercise_id, content_version_id, seed, generated, state, attempts, retry_count,
  hint_used, step_progress, final_answer, final_correct, xp_awarded, time_spent_seconds, last_request_id, last_response`;

/** The session's clock: 5 minutes of active time, and the challenge's live window (common/challenge-clock.ts). */
const clockOf = (s: SessionRow): ChallengeClock => ({
  closed: s.challenge_status === CHALLENGE_STATUS.closed,
  usedSeconds: s.used_seconds,
  limitSeconds: WEEKLY_TIME_LIMIT_SECONDS,
  windowLeft: s.window_left,
  gapSeconds: s.gap_seconds,
  paused: !!s.paused_at,
});
const REASON: Record<ClockEnd, EndedReason> = { time_limit: 'time_limit', window: 'window_ended', closed: 'challenge_closed' };
const creditOf = (s: SessionRow, mode: CreditMode) => {
  const c = clockCredit(clockOf(s), mode);
  return { seconds: c.seconds, end: c.end ? REASON[c.end] : null };
};

/**
 * When the session ends at the latest if the student keeps going now: now + the active time left, never past the live
 * window; paused, the window's end (its active time is kept).
 */
const endsAtOf = (s: SessionRow) => {
  const windowEnd = s.week_end_date.getTime();
  const left = clockRemaining(clockOf(s));
  if (s.paused_at || left >= s.window_left) return new Date(windowEnd).toISOString();
  return new Date(Math.min(windowEnd, Date.now() + left * 1000)).toISOString();
};

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const ENDED_MESSAGE: Record<string, string> = {
  completed: 'This Weekly Challenge is completed.',
  exited: 'This Weekly Challenge was left: it can be attempted only once.',
  time_limit: 'The 5 minutes of this Weekly Challenge are over.',
  window_ended: 'This Weekly Challenge has ended (its week is over).',
  challenge_closed: 'This Weekly Challenge was closed.',
};
const sessionClosed = (s: SessionRow) =>
  new AppError(409, 'SESSION_CLOSED', ENDED_MESSAGE[s.ended_reason ?? ''] ?? 'This Weekly Challenge has ended.', { endedReason: [s.ended_reason ?? 'ended'] });

/**
 * Weekly Challenge: the exercises an admin picked for a challenge, asked in their order, once per student. Same building
 * blocks as Puzzle Mix and Training Arena (frozen content versions, opaque option keys, grading on the server, retries,
 * requestId idempotency, the shared exercise actions and Rails attempt rows, XP service, Shadow reward), with its own
 * rules (weekly-challenge.rules.ts): 5 minutes of active time (paused time never counts) and the live window (real time),
 * checked on every call (a session past either one, or of a challenge closed meanwhile, is ended before anything else); one
 * session per student and challenge; completed when every exercise is finished; the monthly progress and its Shadows.
 */
@Injectable()
export class WeeklyChallengeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: ContentVersionsService,
    private readonly xp: XpService,
    private readonly storage: StorageService,
    private readonly shadows: ShadowRewardService,
    private readonly display: ShadowDisplayService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  private secret(): string {
    const secret = this.env.app.jwtSecret;
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Weekly Challenge is not configured on the server (APP_JWT_SECRET).');
    return secret;
  }

  private keys(i: Pick<ItemRow, 'seed'>, content: ExerciseContent) {
    return new OptionKeys(content, this.secret(), i.seed);
  }

  private async ready() {
    if (!(await hasDbChange(this.prisma, 'weeklyChallengeFlow'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Weekly Challenge needs database changes 007, 010 and 013 (content_versions, exercise_ids, weekly_challenge_session_items).');
    }
  }

  // ------------------------------------------------------------------ challenges

  /**
   * The challenges live now for the student: published, inside their live window, of the student's country and grade (newest end
   * last). Each with how many exercises it asks, the seconds left of its window, and the student's attempt (the one
   * session: in progress, completed or ended). The student's sessions past a clock are ended first.
   */
  async list(accountId: bigint) {
    await this.ready();
    const { country, grade, language } = await this.accountOf(this.prisma, accountId);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT w.id, w.title, w.lesson_id, l.name AS lesson_name, w.week_start_date, w.week_end_date, w.exercise_ids::text[] AS exercise_ids,
        FLOOR(EXTRACT(EPOCH FROM (w.week_end_date - ${NOW})))::int AS window_left
      FROM weekly_challenges w LEFT JOIN bx_block_profile_lessons l ON l.id = w.lesson_id
      WHERE w.status = ${CHALLENGE_STATUS.published} AND w.week_start_date <= ${NOW} AND w.week_end_date > ${NOW}
        AND (${country}::bigint IS NULL OR w.country_id = ${country}) AND (${grade}::bigint IS NULL OR w.category_id = ${grade})
      ORDER BY w.week_end_date, w.id`;
    const ids = rows.map((r) => BigInt(r.id));
    await this.settleOpen(accountId, ids);
    const sessions = ids.length
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT DISTINCT ON (weekly_challenge_id) id, weekly_challenge_id, status, ended_reason, flow_version
          FROM weekly_challenge_sessions WHERE account_id = ${accountId} AND weekly_challenge_id = ANY(${ids}::bigint[])
          ORDER BY weekly_challenge_id, id DESC`
      : [];
    const sessionOf = new Map(sessions.map((s) => [String(s.weekly_challenge_id), s]));
    const challenges = [];
    for (const r of rows) {
      const usable = usableExercises(await loadExercisesByIds(this.prisma, (r.exercise_ids as string[]).map(BigInt), language)).length;
      const s = sessionOf.get(String(r.id));
      const status = s ? WEEKLY_STATUS_NAME[s.status] ?? 'exited' : null;
      challenges.push({
        id: Number(r.id),
        title: r.title,
        lessonId: Number(r.lesson_id),
        lessonName: r.lesson_name ?? null,
        weekStartDate: r.week_start_date.toISOString(),
        weekEndDate: r.week_end_date.toISOString(),
        windowRemainingSeconds: Math.max(0, r.window_left),
        exerciseCount: usable,
        timeLimitSeconds: WEEKLY_TIME_LIMIT_SECONDS,
        availability: usable > 0 ? 'AVAILABLE' : 'NO_EXERCISES',
        attempt: s ? { sessionId: Number(s.id), status, endedReason: s.ended_reason ?? null, completed: s.status === WEEKLY_STATUS.completed } : null,
        canStart: usable > 0 && !s,
        canResume: !!s && s.status === WEEKLY_STATUS.started && s.flow_version === WEEKLY_FLOW_VERSION,
      });
    }
    // The Shadow each one meets (display only): known before the start, since some show themselves on the intro screen.
    const upcoming = await this.display.upcoming(accountId, FLOW, challenges.filter((c) => c.canStart).map((c) => String(c.id)));
    return {
      challenges: await Promise.all(
        challenges.map(async (c) => ({
          ...c,
          shadowDisplay: c.canStart ? (upcoming.get(String(c.id)) ?? null) : c.canResume ? await this.shadowOf(BigInt(c.attempt!.sessionId), await this.items(this.prisma, BigInt(c.attempt!.sessionId))) : null,
        })),
      ),
    };
  }

  // ------------------------------------------------------------------ sessions

  /**
   * Opens the challenge: resumes the student's session while its live window is open and it has active time left (paused
   * time never counts; a session left without a pause call gets 60 s of the time away at most), or creates the one
   * session with the challenge's exercises
   * frozen in their order. A challenge is attempted once: when the student already has a session that ended
   * (completed, left, timed out, closed), or a Rails one, ALREADY_ATTEMPTED. A challenge that is not live (not
   * published, not begun, ended or closed) answers CHALLENGE_NOT_AVAILABLE and nothing is created; one whose exercises
   * can't be asked answers availability NO_EXERCISES with `session: null`.
   */
  async start(accountId: bigint, challengeId: bigint) {
    await this.ready();
    this.secret();
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        // Two taps or two devices: one session per student and challenge (the unique index backs it).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`weekly-challenge:${accountId}:${challengeId}`}))`;
        const { country, grade, language } = await this.accountOf(tx, accountId);
        const [challenge] = await tx.$queryRaw<Row[]>`
          SELECT w.id, w.status, w.lesson_id, w.exercise_ids::text[] AS exercise_ids,
            (w.week_start_date <= ${NOW}) AS begun, (w.week_end_date > ${NOW}) AS before_end
          FROM weekly_challenges w
          WHERE w.id = ${challengeId} AND w.status <> ${CHALLENGE_STATUS.draft} AND (${country}::bigint IS NULL OR w.country_id = ${country})
            AND (${grade}::bigint IS NULL OR w.category_id = ${grade})`;
        // Drafts and challenges of another country or grade answer like a missing one.
        if (!challenge) throw notFound('Weekly Challenge');

        const [existing] = await tx.$queryRaw<{ id: bigint; flow_version: number | null }[]>`
          SELECT id, flow_version FROM weekly_challenge_sessions WHERE account_id = ${accountId} AND weekly_challenge_id = ${challengeId}
          ORDER BY id DESC LIMIT 1`;
        if (existing) {
          if (existing.flow_version !== WEEKLY_FLOW_VERSION) throw this.alreadyAttempted(existing.id);
          const s = await this.ownSession(tx, accountId, existing.id, true);
          if (s.status === WEEKLY_STATUS.started) {
            // The time away: none when paused, 60 s at most otherwise. It may use up the 5 minutes (or the window ended).
            const credit = creditOf(s, 'away');
            if (credit.end) await endSession(tx, s.id, credit.end, credit.seconds);
            else {
              await this.creditCurrent(tx, s.id, credit.seconds);
              await tx.$executeRaw`UPDATE weekly_challenge_sessions SET paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${s.id}`;
              return { sessionId: s.id, resumed: true, available: true };
            }
          }
          // Answered after the transaction, so a session ended just now (a clock ran out) stays ended.
          const ended = await this.ownSession(tx, accountId, existing.id);
          return { attempted: { id: ended.id, reason: ended.ended_reason } };
          return { sessionId: s.id, resumed: true, available: true };
        }

        const reason =
          challenge.status === CHALLENGE_STATUS.closed ? 'closed' : !challenge.begun ? 'not_started' : !challenge.before_end ? 'ended' : null;
        if (reason) {
          throw new AppError(409, 'CHALLENGE_NOT_AVAILABLE', reason === 'not_started' ? 'This Weekly Challenge has not started yet.' : 'This Weekly Challenge has ended.', {
            reason: [reason],
          });
        }
        const contents = await loadExercisesByIds(tx, (challenge.exercise_ids as string[]).map(BigInt), language);
        const plan = planFixed(contents, rngOf(randomInt(1, 2 ** 31 - 1)));
        if (!plan.length) return { sessionId: null, resumed: false, available: false };

        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO weekly_challenge_sessions (account_id, weekly_challenge_id, status, started_at, shadow_unlocked, created_at, updated_at,
                                                 flow_version, language_id, last_activity_at)
          VALUES (${accountId}, ${challengeId}, ${WEEKLY_STATUS.started}, ${NOW}, false, ${NOW}, ${NOW}, ${WEEKLY_FLOW_VERSION}, ${language}, ${NOW})
          RETURNING id`;
        for (const [index, q] of plan.entries()) {
          const versionId = await this.versions.idFor(tx, 'exercise', q.content.exerciseId, language ?? 0n, q.content);
          await tx.$executeRaw`
            INSERT INTO weekly_challenge_session_items (weekly_challenge_session_id, position, lesson_id, micro_lesson_id, exercise_id, content_version_id, seed, generated)
            VALUES (${session.id}, ${index + 1}, ${challenge.lesson_id}, ${q.content.microLessonId}, ${q.content.exerciseId},
                    ${versionId}, ${q.seed}, ${q.generated ? JSON.stringify(q.generated) : null}::jsonb)`;
        }
        await this.display.freeze(tx, accountId, FLOW, String(challengeId), session.id, plan.map((q) => q.content.exerciseId));
        return { sessionId: session.id, resumed: false, available: true };
      },
      { timeout: 30_000 },
    );
    if ('attempted' in outcome && outcome.attempted) throw this.alreadyAttempted(outcome.attempted.id, outcome.attempted.reason);
    const available = 'available' in outcome && !!outcome.available;
    const availability = { challengeId: Number(challengeId), availability: available ? 'AVAILABLE' : 'NO_EXERCISES', available };
    if (!('sessionId' in outcome) || outcome.sessionId == null) return { availability, session: null, shadowDisplay: null, exercises: [] };
    return { availability, ...(await this.view(accountId, outcome.sessionId, outcome.resumed)) };
  }

  private alreadyAttempted(sessionId: bigint, endedReason?: string | null) {
    return new AppError(409, 'ALREADY_ATTEMPTED', 'You have already attempted this Weekly Challenge: it can be attempted only once.', {
      sessionId: [String(sessionId)],
      ...(endedReason ? { endedReason: [endedReason] } : {}),
    });
  }

  /** The student's latest Weekly Challenge session (any status); null when there is none. */
  async current(accountId: bigint) {
    await this.ready();
    const [row] = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM weekly_challenge_sessions WHERE account_id = ${accountId} AND flow_version = ${WEEKLY_FLOW_VERSION} ORDER BY id DESC LIMIT 1`;
    return row ? this.view(accountId, row.id) : null;
  }

  /** The session with its exercises (public content only) and each exercise's state; ended first when past a clock. */
  async view(accountId: bigint, sessionId: bigint, resumed = false) {
    await this.ready();
    const session = await this.prisma.$transaction((tx) => this.ownSession(tx, accountId, sessionId, true).then((s) => this.settle(tx, s)));
    const items = await this.items(this.prisma, sessionId);
    const contents = await this.contents(items);
    const images = await this.imageLinks([...contents.values()]);
    return {
      session: { ...this.summary(session, items), resumed },
      shadowDisplay: session.status === WEEKLY_STATUS.started ? await this.shadowOf(sessionId, items) : null,
      exercises: items.map((i) => this.itemView(i, contents.get(String(i.id))!, images)),
    };
  }

  /**
   * Pause (the app went to the background, or the screen was left): the stretch since the last call is credited to the
   * exercise on screen and the session is marked paused (start continues it): its active time stops; the live window does
   * not. When that stretch uses up the 5 minutes, the session ends instead. Never an error for a paused or ended session.
   */
  async pause(accountId: bigint, sessionId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.settle(tx, await this.ownSession(tx, accountId, sessionId, true));
      if (session.status === WEEKLY_STATUS.started && !session.paused_at) {
        const credit = creditOf(session, 'call');
        if (credit.end) await endSession(tx, sessionId, credit.end, credit.seconds);
        else {
          await this.creditCurrent(tx, sessionId, credit.seconds);
          await tx.$executeRaw`UPDATE weekly_challenge_sessions SET paused_at = ${NOW}, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
        }
      }
      const now = await this.ownSession(tx, accountId, sessionId);
      return this.summary(now, await this.items(tx, sessionId));
    });
  }

  /** Leave the challenge for good: answers and XP stay; it does not count as completed and can't be attempted again. */
  async exit(accountId: bigint, sessionId: bigint) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      if (session.status !== WEEKLY_STATUS.started) throw sessionClosed(session);
      const credit = creditOf(session, 'call');
      await endSession(tx, sessionId, credit.end ?? 'exited', credit.seconds);
      const done = await this.ownSession(tx, accountId, sessionId);
      return this.summary(done, await this.items(tx, sessionId));
    });
  }

  // ------------------------------------------------------------------ exercises

  /**
   * One action on the current exercise (the first not finished), named by its `exerciseId`. The clocks are checked first:
   * when the stretch since the last call uses up the 5 minutes of active time, the action is not taken (`result: time_up`),
   * past the live window or with the challenge closed
   * neither (`challenge_ended`), and the session is ended. Otherwise as the other competitions (common/competition-run):
   * grading, retries, Hint / Solution / Skip after a wrong answer, the Rails attempt row and the XP of a finished
   * exercise. The last finished exercise completes the session. A repeated requestId returns the first response.
   */
  async act(accountId: bigint, sessionId: bigint, exerciseId: number, action: WeeklyAction, body: { requestId: string; answer?: unknown }) {
    await this.ready();
    const fingerprint = actionFingerprint(action, body.answer);
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, accountId, sessionId, true);
      const rows = await tx.$queryRaw<ItemRow[]>`
        SELECT ${ITEM_COLUMNS} FROM weekly_challenge_session_items WHERE weekly_challenge_session_id = ${sessionId} AND exercise_id = ${exerciseId} ORDER BY position FOR UPDATE`;
      if (!rows.length) throw notFound('Exercise in this Weekly Challenge');
      const replay = replayOf(rows, body.requestId, fingerprint);
      if (replay) return replay;
      if (session.status !== WEEKLY_STATUS.started) throw sessionClosed(session);

      const credit = creditOf(session, 'call');
      const end = credit.end;
      if (end) {
        // A clock ran out (or the challenge was closed) before this action: it is not taken, and the session ends.
        await endSession(tx, sessionId, end, credit.seconds);
        const ended = await this.ownSession(tx, accountId, sessionId);
        const all = await this.items(tx, sessionId);
        const target = all.find((i) => !CLOSED.has(i.state) && rows.some((r) => r.id === i.id)) ?? all.find((i) => i.id === rows[rows.length - 1].id)!;
        const content = target.generated ?? (await this.versions.get<ExerciseContent>(tx, [target.content_version_id])).get(String(target.content_version_id))!;
        const response: Row = {
          result: end === 'time_limit' ? 'time_up' : 'challenge_ended',
          exercise: this.state(target, this.keys(target, content)),
          xpAwarded: 0,
          xpCredited: 0,
          goals: null,
          session: this.summary(ended, all),
        };
        await saveNotTaken(tx, TABLES, target, target.time_spent_seconds, body.requestId, fingerprint, response);
        return response;
      }
      if (session.paused_at) throw new AppError(409, 'SESSION_PAUSED', 'This Weekly Challenge is paused: open it again (start) to continue. Paused time does not count.');
      const all = await this.items(tx, sessionId);
      const item = currentOf(all, rows);

      const content = item.generated ?? (await this.versions.get<ExerciseContent>(tx, [item.content_version_id])).get(String(item.content_version_id))!;
      const keys = this.keys(item, content);
      // The server's clock: the stretch since the last call belongs to this exercise (the app sends no time).
      const next: ItemRow = { ...item, time_spent_seconds: item.time_spent_seconds + credit.seconds };
      const { result, extra } = await applyAction(item, next, action, body.answer, content, keys, (c) => this.imageLinks(c));

      // Closing: the Rails attempt row first, then the XP with its id in the metadata, then xp_earned (as Rails).
      let award = { baseXp: 0, creditedXp: 0, accountsEventPointId: null as bigint | null };
      let attemptId: bigint | null = null;
      if (CLOSED.has(next.state)) {
        attemptId = await writeRailsAttempt(tx, TABLES, session.id, item.lesson_id, true, item, content, next, false);
        award = await awardCorrect(tx, this.xp, TABLES, accountId, attemptId, next, (isRetry) => ({
          source_type: 'WeeklyChallengeSession',
          source_id: Number(sessionId),
          competition_type: COMPETITION_TYPE,
          weekly_challenge_id: Number(session.weekly_challenge_id),
          attempt_id: Number(attemptId),
          is_retry: isRetry,
          source: 'app_v2',
          lesson_id: Number(item.lesson_id),
          exercise_id: Number(item.exercise_id),
          position: item.position,
        }));
        next.xp_awarded = award.baseXp;
      }

      // Completed when its last exercise is finished, whatever the score: one completed challenge for the progress.
      const merged = all.map((i) => (i.id === item.id ? next : i));
      let goals: CompletionGoals | null = null;
      if (CLOSED.has(next.state) && merged.every((i) => CLOSED.has(i.state))) {
        const n = await tx.$executeRaw`
          UPDATE weekly_challenge_sessions SET status = ${WEEKLY_STATUS.completed}, completed_at = ${NOW}, ended_reason = 'completed', paused_at = NULL, updated_at = ${NOW}
          WHERE id = ${sessionId} AND status = ${WEEKLY_STATUS.started}`;
        if (n) goals = await afterLearningCompleted(tx, this.xp, accountId, 'weekly_challenge');
      }
      await tx.$executeRaw`UPDATE weekly_challenge_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      const after = await this.ownSession(tx, accountId, sessionId);

      const response: Row = {
        result,
        exercise: this.state(next, keys),
        xpAwarded: award.baseXp,
        xpCredited: award.creditedXp,
        goals,
        ...extra,
        session: this.summary(after, merged),
      };
      await saveItem(tx, TABLES, item, next, award, attemptId, action, body.requestId, fingerprint, response);
      return response;
    });
  }

  // ------------------------------------------------------------------ Weekly Shadow progress

  /**
   * The student's Weekly Shadow progress: two consecutive challenges completed correctly earn a Shadow (rules:
   * streakOf / weekResultOf). The Shadows earned under the old monthly rule (challenges of the weeks before
   * WEEKLY_SHADOW_RULE_FROM) are added, and every Shadow earned and not claimed yet is kept.
   */
  async progress(accountId: bigint, db: Db = this.prisma) {
    await this.ready();
    const weeks = await this.weeks(db, accountId);
    const results = weeks.map((w) => ({ ...w, result: weekResultOf(w.entry) }));
    const streak = streakOf(results.map((r) => r.result));
    const legacy = (await this.months(db, accountId)).reduce((n, m) => n + Math.floor(m.completed / WEEKLY_CHALLENGES_PER_SHADOW), 0);
    const [{ claimed, month, completed }] = await db.$queryRaw<{ claimed: number; month: string; completed: number }[]>`
      SELECT (SELECT COUNT(*)::int FROM weekly_challenge_sessions WHERE account_id = ${accountId} AND shadow_unlocked = true AND completed_at IS NOT NULL) AS claimed,
        ${monthOf(NOW)} AS month,
        (SELECT COUNT(DISTINCT weekly_challenge_id)::int FROM weekly_challenge_sessions
          WHERE account_id = ${accountId} AND ${COUNTED} AND ${monthOf(Prisma.sql`completed_at`)} = ${monthOf(NOW)}) AS completed`;
    const earned = legacy + streak.earned;
    const unclaimed = Math.max(0, earned - Number(claimed));
    return {
      rule: 'TWO_CONSECUTIVE_CORRECT' as const,
      timeZone: WEEKLY_TIME_ZONE,
      challengesPerShadow: WEEKLY_CHALLENGES_PER_SHADOW,
      progressToNextShadow: streak.current,
      recent: results.slice(-WEEKLY_RECENT_RESULTS).map((r) => ({
        challengeId: r.id, title: r.title, weekStartDate: r.weekStart, weekEndDate: r.weekEnd, result: r.result.toUpperCase(),
      })),
      shadowsEarned: earned,
      shadowsClaimed: Math.min(Number(claimed), earned),
      unclaimedShadows: unclaimed,
      canClaim: unclaimed > 0,
      month,
      completedChallenges: Number(completed),
    };
  }

  /**
   * Claims one Shadow earned and not claimed yet: the next Shadow, or 50 XP when every Shadow is already unlocked (as Rails
   * ShadowsController#unlock). The claim marks one completed session shadow_unlocked (where Rails looks; one per Shadow
   * given, so the old app's claims are never given again). Serialised per student: two taps or two devices never claim twice.
   */
  async claimShadow(accountId: bigint) {
    await this.ready();
    const out = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`weekly-challenge-shadow:${accountId}`}))`;
      const p = await this.progress(accountId, tx);
      if (!p.canClaim) {
        throw new AppError(409, 'SHADOW_NOT_EARNED', `A Shadow needs ${WEEKLY_CHALLENGES_PER_SHADOW} consecutive Weekly Challenges completed correctly; every Shadow earned is already claimed.`);
      }
      const [session] = await tx.$queryRaw<{ id: bigint }[]>`
        SELECT id FROM weekly_challenge_sessions
        WHERE account_id = ${accountId} AND ${COUNTED} AND COALESCE(shadow_unlocked, false) = false
        ORDER BY completed_at DESC, id DESC LIMIT 1`;
      if (!session) throw new AppError(409, 'SHADOW_NOT_EARNED', 'Every Shadow earned is already claimed.');
      const unlock = await this.shadows.unlockNext(tx, accountId, { type: 'WeeklyChallengeSession', id: session.id });
      await tx.$executeRaw`UPDATE weekly_challenge_sessions SET shadow_unlocked = true, updated_at = ${NOW} WHERE id = ${session.id}`;
      return unlock;
    });
    return { ...(await this.shadows.present(out)), progress: await this.progress(accountId) };
  }

  /**
   * The challenges of the consecutive rule, oldest week first: published or closed, of the weeks from WEEKLY_SHADOW_RULE_FROM
   * that have started, of the student's country and grade (or played by the student), each with the student's session.
   * A closed one nobody played (closed before it went live) is left out.
   */
  private async weeks(db: Db, accountId: bigint) {
    const { country, grade } = await this.accountOf(db, accountId);
    const rows = await db.$queryRaw<Row[]>`
      SELECT w.id, w.title, w.week_start_date, w.week_end_date,
        (w.status = ${CHALLENGE_STATUS.closed} OR w.week_end_date <= ${NOW}) AS over,
        s.id AS session_id, s.status AS session_status, s.flow_version,
        COALESCE((SELECT array_agg(i.state::text ORDER BY i.position) FROM weekly_challenge_session_items i WHERE i.weekly_challenge_session_id = s.id), '{}') AS states,
        (s.id IS NOT NULL AND s.status = ${WEEKLY_STATUS.completed} AND s.completed_at IS NOT NULL
          AND (s.flow_version = ${WEEKLY_FLOW_VERSION} OR EXISTS (SELECT 1 FROM weekly_challenge_attempts a WHERE a.weekly_challenge_session_id = s.id))) AS counted
      FROM weekly_challenges w
      LEFT JOIN LATERAL (SELECT x.id, x.status, x.flow_version, x.completed_at FROM weekly_challenge_sessions x
                         WHERE x.weekly_challenge_id = w.id AND x.account_id = ${accountId} ORDER BY x.id LIMIT 1) s ON true
      WHERE w.status IN (${CHALLENGE_STATUS.published}, ${CHALLENGE_STATUS.closed})
        AND w.week_start_date >= ${shadowRuleFrom()}::timestamp AND w.week_start_date <= ${NOW}
        AND (s.id IS NOT NULL OR ((${country}::bigint IS NULL OR w.country_id = ${country}) AND (${grade}::bigint IS NULL OR w.category_id = ${grade})))
        AND (w.status = ${CHALLENGE_STATUS.published} OR s.id IS NOT NULL OR EXISTS (SELECT 1 FROM weekly_challenge_sessions y WHERE y.weekly_challenge_id = w.id))
      ORDER BY w.week_start_date, w.id`;
    return rows.map((r) => ({
      id: Number(r.id),
      title: r.title as string,
      weekStart: (r.week_start_date as Date).toISOString(),
      weekEnd: (r.week_end_date as Date).toISOString(),
      entry: {
        sessionStatus: r.session_id == null ? null : Number(r.session_status),
        flowVersion: r.flow_version == null ? null : Number(r.flow_version),
        itemStates: (r.states as string[]) ?? [],
        counted: !!r.counted,
        over: !!r.over,
      },
    }));
  }

  /**
   * The old monthly rule, for the challenges of the weeks before WEEKLY_SHADOW_RULE_FROM: per month (India time), the
   * challenges completed (COUNTED; each challenge once, at its first counted session). Every 2 in a month earned a Shadow.
   */
  private async months(db: Db, accountId: bigint) {
    const rows = await db.$queryRaw<{ month: string; completed: number }[]>`
      SELECT ${monthOf(Prisma.sql`min(s.completed_at)`)} AS month, 1 AS completed
        FROM weekly_challenge_sessions s JOIN weekly_challenges w ON w.id = s.weekly_challenge_id
       WHERE s.account_id = ${accountId} AND w.week_start_date < ${shadowRuleFrom()}::timestamp
         AND s.status = ${WEEKLY_STATUS.completed} AND s.completed_at IS NOT NULL
         AND (s.flow_version = ${WEEKLY_FLOW_VERSION} OR EXISTS (SELECT 1 FROM weekly_challenge_attempts a WHERE a.weekly_challenge_session_id = s.id))
       GROUP BY s.weekly_challenge_id`;
    const out = new Map<string, number>();
    for (const r of rows) out.set(r.month, (out.get(r.month) ?? 0) + Number(r.completed));
    return [...out].map(([month, completed]) => ({ month, completed }));
  }

  // ------------------------------------------------------------------ helpers

  /**
   * Ends the session when its live window ended, the challenge was closed or its active time is used up (lazy, on reads);
   * the row as it is now. A read counts no time unless it ends the session (then the time away, 60 s at most).
   */
  private async settle(tx: Tx, s: SessionRow): Promise<SessionRow> {
    if (s.status !== WEEKLY_STATUS.started) return s;
    const credit = creditOf(s, 'away');
    if (!credit.end) return s;
    await endSession(tx, s.id, credit.end, credit.seconds);
    return this.ownSession(tx, s.account_id, s.id);
  }

  /** The student's open sessions of these challenges (list): ended when past a clock. */
  private async settleOpen(accountId: bigint, challengeIds: bigint[]) {
    await this.prisma.$transaction(async (tx) => {
      const open = await tx.$queryRaw<SessionRow[]>`
        SELECT ${SESSION_COLUMNS} FROM weekly_challenge_sessions s JOIN weekly_challenges w ON w.id = s.weekly_challenge_id
        WHERE s.account_id = ${accountId} AND s.status = ${WEEKLY_STATUS.started} AND s.flow_version = ${WEEKLY_FLOW_VERSION}
          AND (w.status = ${CHALLENGE_STATUS.closed} OR w.week_end_date <= ${NOW} OR s.weekly_challenge_id = ANY(${challengeIds}::bigint[]))
        FOR UPDATE OF s`;
      for (const s of open) await this.settle(tx, s);
    });
  }

  /** Adds server-counted seconds to the current exercise (the first not finished). */
  private async creditCurrent(tx: Tx, sessionId: bigint, seconds: number) {
    if (seconds <= 0) return;
    await tx.$executeRaw`
      UPDATE weekly_challenge_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM weekly_challenge_session_items WHERE weekly_challenge_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped') ORDER BY position LIMIT 1)`;
  }

  private summary(session: SessionRow, items: ItemRow[]) {
    const started = session.status === WEEKLY_STATUS.started;
    const xp = items.reduce((s, i) => s + (i.xp_awarded ?? 0), 0);
    return {
      ...sessionFields(
        {
          id: session.id,
          status: WEEKLY_STATUS_NAME[session.status] ?? 'exited',
          started,
          ended_reason: session.ended_reason,
          paused_at: session.paused_at,
          started_at: session.started_at,
          completed_at: session.completed_at,
          language_id: session.language_id,
        },
        items,
      ),
      challengeId: Number(session.weekly_challenge_id),
      title: session.title,
      lessonId: Number(session.lesson_id),
      xpEarned: xp,
      progress: progressOf(items),
      timeLimitSeconds: WEEKLY_TIME_LIMIT_SECONDS,
      remainingSeconds: started ? clockRemaining(clockOf(session)) : 0,
      endsAt: started ? endsAtOf(session) : null,
      windowEndsAt: session.week_end_date.toISOString(),
      countsForProgress: session.status === WEEKLY_STATUS.completed && allCorrect(items.map((i) => String(i.state))),
    };
  }

  /** The Shadow the session meets (shadow-display/): never the Shadow it may earn (claimShadow). */
  private shadowOf(sessionId: bigint, items: ItemRow[]) {
    return this.display.ofSession(FLOW, sessionId, items.map((i) => ({ exercise_id: i.exercise_id, attempts: i.attempts, retry_count: i.retry_count, closed: CLOSED.has(i.state) })));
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
      ? await db.$queryRaw<SessionRow[]>`
          SELECT ${SESSION_COLUMNS} FROM weekly_challenge_sessions s JOIN weekly_challenges w ON w.id = s.weekly_challenge_id
          WHERE s.id = ${sessionId} AND s.account_id = ${accountId} FOR UPDATE OF s`
      : await db.$queryRaw<SessionRow[]>`
          SELECT ${SESSION_COLUMNS} FROM weekly_challenge_sessions s JOIN weekly_challenges w ON w.id = s.weekly_challenge_id
          WHERE s.id = ${sessionId} AND s.account_id = ${accountId}`;
    // Another user's session and Rails sessions (no frozen exercises) answer like a missing one.
    if (!rows[0] || rows[0].flow_version !== WEEKLY_FLOW_VERSION) throw notFound('Weekly Challenge session');
    return rows[0];
  }

  private items(db: Db, sessionId: bigint) {
    return db.$queryRaw<ItemRow[]>`SELECT ${ITEM_COLUMNS} FROM weekly_challenge_session_items WHERE weekly_challenge_session_id = ${sessionId} ORDER BY position`;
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

  /** The student's language, and the country and grade of their profile (which challenges they see). */
  private async accountOf(db: Db, accountId: bigint): Promise<{ country: bigint | null; grade: bigint | null; language: bigint | null }> {
    const [a] = await db.$queryRaw<{ app_language_id: bigint | null; country_id: bigint | null; category_id: bigint | null }[]>`
      SELECT a.app_language_id, p.country_id, p.category_id FROM accounts a
      LEFT JOIN LATERAL (SELECT country_id, category_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${accountId}`;
    if (!a) throw new AppError(401, 'SESSION_REVOKED');
    return { country: a.country_id, grade: a.category_id, language: a.app_language_id };
  }
}
