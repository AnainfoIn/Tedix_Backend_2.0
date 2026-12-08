import { Prisma } from '@prisma/client';
import { EXERCISE_TYPES, ExerciseContent } from './exercise-content';

type Db = Prisma.TransactionClient;

/** lesson_sessions.status, as the Rails enum (started, completed, exited). */
export const SESSION_STATUS = { started: 0, completed: 1, exited: 2 } as const;
/** lesson_attempts.status, as the Rails enum. */
export const ATTEMPT_STATUS = { attempted: 0, hint: 1, solution: 2, skipped: 3 } as const;

/**
 * The lesson_attempts row Rails reports read (LessonFlowReport grades, monthly winners, minutes):
 * one per closed graded exercise. `question_bank_snapshot.id` is the question id, as Rails keys
 * exercises by it; the snapshot is built from the frozen content, never sent by the app.
 */
export async function writeLessonAttempt(
  tx: Db,
  args: {
    sessionId: bigint;
    content: ExerciseContent;
    contentVersionId: bigint;
    status: number;
    retryCount: number;
    xpEarned: number;
    timeSpentSeconds: number;
  },
): Promise<bigint> {
  const c = args.content;
  const snapshot = {
    id: String(c.questionId),
    type: 'questionbank',
    source: 'app_v2',
    content_version_id: String(args.contentVersionId),
    attributes: {
      id: c.questionId,
      exercise_id: c.exerciseId,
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
  const [row] = await tx.$queryRaw<{ id: bigint }[]>`
    INSERT INTO lesson_attempts (lesson_session_id, time_taken_in_seconds, question_bank_snapshot, status, is_retry, retry_count, xp_earned, created_at, updated_at)
    VALUES (${args.sessionId}, ${args.timeSpentSeconds}, ${JSON.stringify(snapshot)}::jsonb, ${args.status}, ${args.retryCount > 0}, ${args.retryCount},
            ${args.xpEarned}, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
    RETURNING id`;
  await tx.$executeRaw`
    UPDATE lesson_sessions SET total_questions = COALESCE(total_questions, 0) + 1, updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${args.sessionId}`;
  return row.id;
}

/**
 * Metadata of an exercise's XP award, as the Rails lessons controller writes it (attempt_metadata):
 * Rails reports (LessonFlowReport.answers_xp_by_session: progress, monthly winners) find a session's
 * answer XP by `source_type = 'LessonAttempt'` and `session_id`. The extra keys are only for us.
 */
export function lessonAttemptXpMetadata(args: {
  lessonAttemptId: bigint;
  sessionId: bigint;
  lessonId: bigint;
  isRetry: boolean;
  microLessonId: bigint;
  exerciseId: number;
}): Record<string, unknown> {
  return {
    source_type: 'LessonAttempt',
    source_id: Number(args.lessonAttemptId),
    session_id: Number(args.sessionId),
    lesson_id: Number(args.lessonId),
    is_retry: args.isRetry,
    source: 'app_v2',
    micro_lesson_id: Number(args.microLessonId),
    exercise_id: args.exerciseId,
  };
}

/** lesson_attempts.xp_earned: the event's base XP, set once it is awarded (as Rails attempt.update!(xp_earned:)). */
export async function setLessonAttemptXp(tx: Db, lessonAttemptId: bigint, xp: number): Promise<void> {
  await tx.$executeRaw`UPDATE lesson_attempts SET xp_earned = ${xp}, updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${lessonAttemptId}`;
}

/** Rails session grade (LessonFlowReport): 10 x first-try correct / exercises, between 1 and 10; null without exercises. */
export function railsGrade(firstTryCorrect: number, totalQuestions: number): number | null {
  if (totalQuestions <= 0) return null;
  return Math.min(10, Math.max(1, (10 * firstTryCorrect) / totalQuestions));
}
