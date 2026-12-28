import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { APP_TIME_ZONE } from '../../common/time-zone';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { ActivitySession, findActivitySession, findSessionExercise } from '../common/activity-session';
import { AppError } from '../common/app-error';
import { XpService } from '../xp/xp.service';
import { FEEDBACK_XP_KEYS, parseProblem, problemText, REPORT_XP_DAILY_LIMIT } from './student-feedback.rules';
import { FeedbackRequest, RatingRequest, ReportQuery, ReportRequest } from './student-feedback.schemas';

type Tx = Prisma.TransactionClient;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/** The start of today, India time, as the UTC wall clock of created_at. */
const DAY_START = Prisma.sql`((date_trunc('day', now() AT TIME ZONE ${APP_TIME_ZONE}) AT TIME ZONE ${APP_TIME_ZONE}) AT TIME ZONE 'UTC')`;
const REPORTS = Prisma.raw('bx_block_request_management_report_problems');

interface SavedRow {
  id: bigint;
  account_event_point_id: bigint | null;
}

/** What a report is about, whatever the session or flow it was sent from. */
interface ReportItem {
  /** In the XP history (`metadata.item`): an item never earns twice, also after Admin deleted the report. */
  key: string;
  exerciseId: bigint | null;
  microLessonId: bigint | null;
  lessonId: bigint | null;
}

/**
 * What students send about an activity (student-feedback.rules.ts), in Rails' tables with change 037's columns:
 * - a report of an exercise or a summary: one per student and item; sending it again replaces the choice;
 * - a rating and a feedback text of a finished session: one per student and session; sending it again replaces it.
 * XP is given only when a row is created: once per item (reports, at most 5 a day) or once per activity (rating, feedback).
 * The XP history is what remembers it, so deleting a row in Admin never lets the XP be earned again. One student's calls run
 * one after another (advisory lock): two taps or two devices never save or earn twice.
 */
@Injectable()
export class StudentFeedbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly xp: XpService,
  ) {}

  // ------------------------------------------------------------------ reports

  async report(accountId: bigint, body: ReportRequest) {
    return this.locked(accountId, async (tx) => {
      const session = await findActivitySession(tx, accountId, body.flow, BigInt(body.sessionId));
      const item = await this.reportItem(tx, session, body);
      const problem = problemText(body.target, body.reasons, body.otherText);
      const saved = await this.savedReport(tx, accountId, item);
      if (saved) {
        // Another reason or text reopens it for Admin; the same choice again only moves it to the latest session.
        await tx.$executeRaw`
          UPDATE ${REPORTS} SET problem = ${problem}, flow = ${body.flow}, session_id = ${session.id},
            status = CASE WHEN problem IS DISTINCT FROM ${problem} THEN 'new' ELSE status END, updated_at = ${NOW}
          WHERE id = ${saved.id} AND (problem, flow, session_id) IS DISTINCT FROM (${problem}, ${body.flow}, ${session.id}::bigint)`;
        return { id: Number(saved.id), created: false, xpAwarded: 0, alreadyRewarded: saved.account_event_point_id !== null, dailyLimitReached: false };
      }
      const [row] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO ${REPORTS} (user_id, problem, lesson_id, micro_lesson_id, exercise_id, flow, session_id, created_at, updated_at)
        VALUES (${accountId}, ${problem}, ${item.lessonId}, ${item.microLessonId}, ${item.exerciseId}, ${body.flow}, ${session.id}, ${NOW}, ${NOW})
        RETURNING id`;
      const result = { id: Number(row.id), created: true, xpAwarded: 0, alreadyRewarded: false, dailyLimitReached: false };
      if (await this.xp.hasAward(tx, accountId, FEEDBACK_XP_KEYS.report, { item: item.key })) return { ...result, alreadyRewarded: true };
      const [today] = await tx.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points ap
        JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
        WHERE ap.account_id = ${accountId} AND e.key = ${FEEDBACK_XP_KEYS.report} AND ap.created_at >= ${DAY_START}`;
      if (today.n >= REPORT_XP_DAILY_LIMIT) return { ...result, dailyLimitReached: true };
      const award = await this.xp.award(tx, accountId, FEEDBACK_XP_KEYS.report, this.source('ReportProblem', row.id, session, { item: item.key }), null);
      await tx.$executeRaw`UPDATE ${REPORTS} SET account_event_point_id = ${award.accountsEventPointId} WHERE id = ${row.id}`;
      return { ...result, xpAwarded: award.creditedXp };
    });
  }

  /** The student's saved choice for an item, to show it again; null when it was not reported. */
  async getReport(accountId: bigint, query: ReportQuery) {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      const session = await findActivitySession(tx, accountId, query.flow, BigInt(query.sessionId));
      const saved = await this.savedReport(tx, accountId, await this.reportItem(tx, session, query));
      return saved ? { id: Number(saved.id), ...parseProblem(query.target, saved.problem) } : null;
    });
  }

  private async reportItem(tx: Tx, session: ActivitySession, b: Pick<ReportRequest, 'target' | 'exerciseId' | 'microLessonId'>): Promise<ReportItem> {
    if (b.target === 'EXERCISE') {
      const exerciseId = BigInt(b.exerciseId!);
      return { key: `exercise:${exerciseId}`, exerciseId, ...(await findSessionExercise(tx, session, exerciseId)) };
    }
    if (b.target === 'LESSON_SUMMARY') return { key: `lesson_summary:${session.activityId}`, exerciseId: null, microLessonId: null, lessonId: session.activityId };
    const microLessonId = BigInt(b.microLessonId!);
    const [found] = await tx.$queryRaw<{ ok: boolean }[]>`
      SELECT COALESCE(jsonb_exists(micro_lesson_versions, ${String(microLessonId)}), false) AS ok FROM lesson_sessions WHERE id = ${session.id}`;
    if (!found?.ok) throw new AppError(404, 'NOT_FOUND', 'This micro lesson is not in the session');
    return { key: `micro_lesson_summary:${microLessonId}`, exerciseId: null, microLessonId, lessonId: session.activityId };
  }

  private async savedReport(tx: Tx, accountId: bigint, item: ReportItem) {
    const same =
      item.exerciseId !== null
        ? Prisma.sql`exercise_id = ${item.exerciseId}`
        : item.microLessonId !== null
          ? Prisma.sql`exercise_id IS NULL AND micro_lesson_id = ${item.microLessonId}`
          : Prisma.sql`exercise_id IS NULL AND micro_lesson_id IS NULL AND lesson_id = ${item.lessonId}`;
    const [row] = await tx.$queryRaw<(SavedRow & { problem: string | null })[]>`
      SELECT id, account_event_point_id, problem FROM ${REPORTS} WHERE user_id = ${accountId} AND flow IS NOT NULL AND ${same}`;
    return row ?? null;
  }

  // ------------------------------------------------------------------ rating and feedback

  rate(accountId: bigint, body: RatingRequest) {
    return this.saveForSession(accountId, body, { table: 'ratings', column: 'rate', value: body.rate, xpKey: FEEDBACK_XP_KEYS.rating, sourceType: 'Rating' });
  }

  feedback(accountId: bigint, body: FeedbackRequest) {
    return this.saveForSession(accountId, body, { table: 'feedback_records', column: 'opinion_matter', value: body.text, xpKey: FEEDBACK_XP_KEYS.feedback, sourceType: 'FeedbackRecord' });
  }

  private saveForSession(
    accountId: bigint,
    body: Pick<RatingRequest, 'flow' | 'sessionId'>,
    t: { table: 'ratings' | 'feedback_records'; column: 'rate' | 'opinion_matter'; value: number | string; xpKey: string; sourceType: string },
  ) {
    const table = Prisma.raw(t.table);
    const column = Prisma.raw(t.column);
    return this.locked(accountId, async (tx) => {
      const session = await findActivitySession(tx, accountId, body.flow, BigInt(body.sessionId));
      if (!session.finished) throw new AppError(409, 'SESSION_NOT_COMPLETED', 'This can be sent once the session is finished');
      const [saved] = await tx.$queryRaw<SavedRow[]>`
        SELECT id, account_event_point_id FROM ${table} WHERE account_id = ${accountId} AND flow = ${body.flow} AND session_id = ${session.id}`;
      const activity = `${body.flow}:${session.activityId}`;
      // Per activity: another session of it, a row Admin deleted (the XP history), or the previous app (lessons, by the row).
      const earned = async () => {
        if (await this.xp.hasAward(tx, accountId, t.xpKey, { activity })) return true;
        if (session.lessonId === null) return false;
        const [row] = await tx.$queryRaw<{ found: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM ${table} WHERE account_id = ${accountId} AND lesson_id = ${session.lessonId} AND account_event_point_id IS NOT NULL) AS found`;
        return !!row?.found;
      };
      if (saved) {
        await tx.$executeRaw`UPDATE ${table} SET ${column} = ${t.value}, updated_at = ${NOW} WHERE id = ${saved.id} AND ${column} IS DISTINCT FROM ${t.value}`;
        return { id: Number(saved.id), created: false, xpAwarded: 0, alreadyRewarded: await earned() };
      }
      const alreadyRewarded = await earned();
      const [row] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO ${table} (account_id, ${column}, lesson_id, lesson_session_id, flow, session_id, created_at, updated_at)
        VALUES (${accountId}, ${t.value}, ${session.lessonId}, ${session.lessonId === null ? null : session.id}, ${body.flow}, ${session.id}, ${NOW}, ${NOW})
        RETURNING id`;
      const result = { id: Number(row.id), created: true, xpAwarded: 0, alreadyRewarded };
      if (alreadyRewarded) return result;
      const award = await this.xp.award(tx, accountId, t.xpKey, this.source(t.sourceType, row.id, session, { activity }), null);
      await tx.$executeRaw`UPDATE ${table} SET account_event_point_id = ${award.accountsEventPointId} WHERE id = ${row.id}`;
      return { ...result, xpAwarded: award.creditedXp };
    });
  }

  // ------------------------------------------------------------------ shared

  private source(type: string, id: bigint, session: ActivitySession, what: { item: string } | { activity: string }) {
    return { source_type: type, source_id: Number(id), ...what, flow: session.flow, session_id: Number(session.id), source: 'app_v2' };
  }

  private async ready() {
    if (!(await hasDbChange(this.prisma, 'studentFeedback'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Reports, ratings and feedback need database change 037 (flow, session_id...).');
    }
  }

  private async locked<T>(accountId: bigint, work: (tx: Tx) => Promise<T>): Promise<T> {
    await this.ready();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`student-feedback:${accountId}`}))`;
      return work(tx);
    });
  }
}
