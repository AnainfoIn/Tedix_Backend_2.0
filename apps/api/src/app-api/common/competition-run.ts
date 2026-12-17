import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { EXERCISE_TYPES, ExerciseContent } from '../lesson/exercise-content';
import { AnswerShapeError, correctAnswerOf, grade, StepProgress } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, withImages } from '../lesson/public-view';
import { XP_KEYS, XpAward, XpService } from '../xp/xp.service';
import { AppError } from './app-error';
import { RAILS_ATTEMPT_MAX_SECONDS } from './session-clock';

/**
 * What the competition runs (Puzzle Mix, Training Arena, Weekly Challenge) do the same way when the student acts on
 * an exercise: find the exercise (a repeated requestId answers its first response), check it is the current one,
 * grade the answer or take Hint / Solution / Skip, write the Rails attempt row of a finished exercise, award the XP
 * of a correct answer (10 first try, 5 after a retry) and save the exercise's new state with the response.
 * Each flow keeps its own rules around it: its session checks, its clock, when its run ends, its summary.
 * Every statement is the one the flows wrote before (same SQL, same values), only the table names differ.
 */

type Tx = Prisma.TransactionClient;
type Row = Record<string, any>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

export type ExerciseAction = 'answer' | 'hint' | 'solution' | 'skip';

/** States that finish an exercise in a competition run (no memory cards here). */
export const CLOSED_STATES = new Set(['correct', 'solution', 'skipped']);

/** The Rails *_attempts.status enum, the same in arena_attempts, puzzle_mix_attempts and weekly_challenge_attempts. */
export const RAILS_ATTEMPT_STATUS = { attempted: 0, hint: 1, solution: 2, skipped: 3 } as const;

/** The tables of one flow. Fixed names from the code, never from a request. */
export interface RunTables {
  sessions: 'arena_sessions' | 'puzzle_mix_sessions' | 'weekly_challenge_sessions';
  items: 'arena_session_items' | 'puzzle_mix_session_items' | 'weekly_challenge_session_items';
  attempts: 'arena_attempts' | 'puzzle_mix_attempts' | 'weekly_challenge_attempts';
  /** The session column of the attempts table (Rails) and of the items table (2.0). */
  sessionColumn: 'arena_session_id' | 'puzzle_mix_session_id' | 'weekly_challenge_session_id';
  /** The attempt column of the items table. */
  attemptColumn: 'arena_attempt_id' | 'puzzle_mix_attempt_id' | 'weekly_challenge_attempt_id';
}

/** One exercise of a run, as every flow stores it. */
export interface RunItemRow {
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

const raw = (name: string) => Prisma.raw(name);

/** The fingerprint of an action, to tell a repeated requestId from a reused one. */
export const actionFingerprint = (action: ExerciseAction, answer: unknown) => createHash('sha256').update(JSON.stringify([action, answer ?? null])).digest('hex');

/** The first response of a repeated requestId (undefined when it is new); a requestId reused for another action is refused. */
export function replayOf<I extends RunItemRow>(rows: I[], requestId: string, fingerprint: string): Row | undefined {
  const replay = rows.find((i) => i.last_request_id === requestId && i.last_response);
  if (!replay) return undefined;
  if (replay.last_response!.fingerprint !== fingerprint) throw new AppError(409, 'REQUEST_ID_REUSED', 'This requestId was already used for a different action.');
  return replay.last_response!.response;
}

/**
 * The exercise the action is for: the current one (the first not finished) among the rows of `exerciseId` (a Template
 * can be asked more than once in a run, with other values; the id always means the current one).
 */
export function currentOf<I extends RunItemRow>(all: I[], rows: I[]): I {
  const current = all.find((i) => !CLOSED_STATES.has(i.state));
  const item = current && rows.find((i) => i.id === current.id);
  if (item) return item;
  if (rows.every((i) => CLOSED_STATES.has(i.state))) throw new AppError(409, 'EXERCISE_CLOSED', 'This question is already finished.');
  throw new AppError(409, 'NOT_CURRENT_EXERCISE', `Answer the exercises in order: exercise ${current!.exercise_id} (position ${current!.position}) comes first.`, {
    exerciseId: [`Current exercise: ${current!.exercise_id}`],
  });
}

/**
 * The action itself, on a copy of the exercise (`next`, with the time already credited): `answer` is graded here (a
 * wrong answer adds a retry); Hint, Solution and Skip only after a wrong answer. Returns the result and what the
 * response adds (the hint, or the solution with the correct answer).
 */
export async function applyAction<I extends RunItemRow>(
  item: I,
  next: I,
  action: ExerciseAction,
  answer: unknown,
  content: ExerciseContent,
  keys: OptionKeys,
  imageLinks: (contents: ExerciseContent[]) => Promise<ImageLinks>,
): Promise<{ result: string; extra: Row }> {
  const extra: Row = {};
  if (action === 'answer') {
    let g;
    try {
      g = grade(content, keys.answerIn(answer), item.step_progress);
    } catch (e) {
      if (e instanceof AnswerShapeError) throw new AppError(422, 'VALIDATION_FAILED', e.message, { answer: [e.message] });
      throw e;
    }
    next.attempts = item.attempts + 1;
    next.step_progress = g.progress;
    if (g.outcome === 'wrong') {
      next.retry_count = item.retry_count + 1;
      next.state = 'retrying';
    } else if (g.outcome === 'correct') {
      next.state = 'correct';
      next.final_answer = g.answer;
      next.final_correct = true;
    }
    return { result: g.outcome, extra };
  }
  if (item.state !== 'retrying') throw new AppError(409, 'RETRY_REQUIRED', 'Hint, Solution and Skip are available after a wrong answer.');
  if (action === 'hint') {
    next.hint_used = true;
    extra.hint = withImages(content.hint, content, await imageLinks([content]));
    return { result: 'hint', extra };
  }
  next.state = action === 'solution' ? 'solution' : 'skipped';
  next.final_correct = false;
  if (action === 'solution') {
    extra.solution = withImages(content.solution, content, await imageLinks([content]));
    extra.correctAnswer = keys.answerOut(correctAnswerOf(content));
  }
  return { result: next.state, extra };
}

/** The Rails attempt status of a finished exercise. */
export const attemptStatusOf = (next: RunItemRow) =>
  next.state === 'correct'
    ? next.hint_used
      ? RAILS_ATTEMPT_STATUS.hint
      : RAILS_ATTEMPT_STATUS.attempted
    : next.state === 'solution'
      ? RAILS_ATTEMPT_STATUS.solution
      : RAILS_ATTEMPT_STATUS.skipped;

/**
 * The Rails attempt row of a finished exercise (what Rails reports, monthly winners, the profile report and the subject
 * tier worker read). The snapshot is built from the frozen content, never sent by the app; sub_category_id (of
 * `lessonId`) is in `attributes`, where SessionTierUpdateService reads it. `lessonInAttributes`: the run mixes lessons
 * (Training Arena, Weekly Challenge), so each snapshot says its lesson. Also counts it in the session's
 * total_questions when the session has that column.
 */
export async function writeRailsAttempt(
  tx: Tx,
  t: RunTables,
  sessionId: bigint,
  lessonId: bigint,
  lessonInAttributes: boolean,
  item: RunItemRow,
  c: ExerciseContent,
  next: RunItemRow,
  countTotalQuestions = true,
): Promise<bigint> {
  const [lesson] = await tx.$queryRaw<{ sub_category_id: bigint | null }[]>`SELECT sub_category_id FROM bx_block_profile_lessons WHERE id = ${lessonId}`;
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
      ...(lessonInAttributes ? { lesson_id: Number(lessonId) } : {}),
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
    INSERT INTO ${raw(t.attempts)} (${raw(t.sessionColumn)}, time_taken_in_seconds, status, is_retry, retry_count, xp_earned, question_bank_snapshot, created_at, updated_at)
    VALUES (${sessionId}, ${seconds}, ${attemptStatusOf(next)}, ${next.retry_count > 0}, ${next.retry_count}, 0, ${JSON.stringify(snapshot)}::jsonb, ${NOW}, ${NOW})
    RETURNING id`;
  if (countTotalQuestions) {
    await tx.$executeRaw`UPDATE ${raw(t.sessions)} SET total_questions = COALESCE(total_questions, 0) + 1, updated_at = ${NOW} WHERE id = ${sessionId}`;
  }
  return row.id;
}

/**
 * The XP of a correct answer (Rails competition keys: 10 first try, 5 after a retry), with the flow's metadata, then
 * the attempt's xp_earned (as Rails). `metadata` gets `is_retry`; nothing for a finished exercise that is not correct.
 */
export async function awardCorrect(
  tx: Tx,
  xp: XpService,
  t: RunTables,
  accountId: bigint,
  attemptId: bigint,
  next: RunItemRow,
  metadata: (isRetry: boolean) => Record<string, unknown>,
  creditOf?: (baseXp: number) => number,
): Promise<XpAward> {
  if (next.state !== 'correct') return { baseXp: 0, creditedXp: 0, accountsEventPointId: null };
  const isRetry = next.retry_count > 0;
  const award = await xp.award(tx, accountId, isRetry ? XP_KEYS.competitionCorrectAfterRetry : XP_KEYS.competitionCorrectFirstAttempt, metadata(isRetry), null, creditOf);
  if (award.accountsEventPointId != null || award.baseXp > 0) {
    await tx.$executeRaw`UPDATE ${raw(t.attempts)} SET xp_earned = ${award.baseXp}, updated_at = ${NOW} WHERE id = ${attemptId}`;
  }
  return award;
}

/** Saves the exercise after an action, with the response kept for a repeated requestId. */
export async function saveItem(
  tx: Tx,
  t: RunTables,
  item: RunItemRow,
  next: RunItemRow,
  award: XpAward,
  attemptId: bigint | null,
  action: ExerciseAction,
  requestId: string,
  fingerprint: string,
  response: Row,
) {
  await tx.$executeRaw`
    UPDATE ${raw(t.items)} SET
      state = ${next.state}, attempts = ${next.attempts}, retry_count = ${next.retry_count}, hint_used = ${next.hint_used},
      step_progress = ${next.step_progress ? JSON.stringify(next.step_progress) : null}::jsonb,
      final_answer = ${next.final_answer === undefined || next.final_answer === null ? null : JSON.stringify(next.final_answer)}::jsonb,
      final_correct = ${next.final_correct}, xp_awarded = ${next.xp_awarded},
      accounts_event_point_id = COALESCE(${award.accountsEventPointId}, accounts_event_point_id),
      ${raw(t.attemptColumn)} = COALESCE(${attemptId}, ${raw(t.attemptColumn)}),
      time_spent_seconds = ${next.time_spent_seconds},
      first_answered_at = CASE WHEN ${action === 'answer'} THEN COALESCE(first_answered_at, now()) ELSE first_answered_at END,
      closed_at = CASE WHEN ${CLOSED_STATES.has(next.state)} THEN now() ELSE closed_at END,
      last_request_id = ${requestId}::uuid, last_response = ${JSON.stringify({ fingerprint, response })}::jsonb, updated_at = now()
    WHERE id = ${item.id}`;
}

/** Saves only the time and the response of an action that was not taken (the run ended first: time_up...). */
export async function saveNotTaken(tx: Tx, t: RunTables, item: RunItemRow, seconds: number, requestId: string, fingerprint: string, response: Row) {
  await tx.$executeRaw`
    UPDATE ${raw(t.items)} SET time_spent_seconds = ${seconds},
      last_request_id = ${requestId}::uuid, last_response = ${JSON.stringify({ fingerprint, response })}::jsonb, updated_at = now()
    WHERE id = ${item.id}`;
}
