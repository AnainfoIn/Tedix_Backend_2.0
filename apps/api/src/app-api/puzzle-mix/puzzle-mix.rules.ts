import { APP_TIME_ZONE } from '../../common/time-zone';
import { RAILS_ATTEMPT_STATUS } from '../common/competition-run';
import { PlannedQuestion, planQuestions as planShared } from '../common/question-plan';
import { ExerciseContent } from '../lesson/exercise-content';

/**
 * Puzzle Mix rules:
 * - a run asks 10 questions of 1 to 5 lessons of ONE unit: the Challenge exercises of all their micro lessons (a random
 *   10 when there are more); when there are fewer, Templates make up the rest with other values (common/question-plan).
 *   Several lessons share the 10 equally (4, 3, 3), what one cannot fill goes to the others, and they take turns (planMix).
 *   Asked back to back, until 5 are answered correctly (Rails PuzzleMixSession: finalized as completed at
 *   correct_count >= 5). A correct answer after retries counts; each question counts once.
 * - a completed run gives one Shadow when one of its lessons is still unused that day and has a correct answer. Claiming
 *   uses up every lesson of the run for that day. The day is the one the run was completed, India time (PUZZLE_DAY_TIME_ZONE).
 *   When every Shadow is already unlocked the claim gives 50 XP, once a day per student (Puzzle Mix claims only).
 * - the 5 is never lowered. A lesson where 10 cannot be made is not an error: start and GET puzzle-mix/lessons
 *   give its `availability` (CHALLENGE_EXERCISES_NOT_AVAILABLE, NOT_ENOUGH_EXERCISES).
 * - when the 10 questions are used without 5 correct answers the run ends as out_of_questions (as the
 *   app's session_exit, "Incomplete").
 */
export const PUZZLE_TARGET_CORRECT = 5;
export const PUZZLE_QUESTION_COUNT = 10;
/** Lessons in one run, so each has at least 2 of the 10 questions. */
export const PUZZLE_MAX_LESSONS = 5;
/** Where a day starts for the daily Shadow (midnight India time, the application's time zone; change 017 uses the same for the runs made before). */
export const PUZZLE_DAY_TIME_ZONE = APP_TIME_ZONE;

/** puzzle_mix_sessions.status, as the Rails enum. Puzzle Mix has no time limit, so 2.0 never writes timeout. */
export const PUZZLE_STATUS = { started: 0, completed: 1, timeout: 2, exited: 3 } as const;
export const PUZZLE_STATUS_NAME = ['started', 'completed', 'timeout', 'exited'] as const;
/** puzzle_mix_attempts.status, as the Rails enum (timeout is never written: no time limit). */
export const PUZZLE_ATTEMPT_STATUS = RAILS_ATTEMPT_STATUS;

export const PUZZLE_FLOW_VERSION = 2;

/** Picking the questions is shared with Training Arena (common/question-plan); Puzzle Mix asks 10. */
export { rngOf, usableExercises } from '../common/question-plan';
export type { PlannedQuestion } from '../common/question-plan';

/** The questions of one run: at most `count` (10) usable exercises, shuffled, each once. */
export const planQuestions = (exercises: ExerciseContent[], random: () => number, count = PUZZLE_QUESTION_COUNT): PlannedQuestion[] =>
  planShared(exercises, random, count);

/** The ids of a selection, each once, ascending: the same selection in any order is the same run ("41,42,43"). */
export const lessonSetOf = (ids: Array<number | bigint>): bigint[] => [...new Set(ids.map((i) => BigInt(i)))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Why a completed run cannot claim a Shadow (`shadow.blockedReason`, and `errors.reason` of the refused claim). */
export type ShadowBlock = 'session' | 'lesson_today' | 'no_correct_answer' | 'daily_xp';

/** A lesson of a run: its questions there and how many were answered correctly. */
export interface RunLesson {
  lessonId: bigint;
  planned: number;
  correct: number;
}

/**
 * The Shadow of a completed run: the lessons its claim would use up (`free`), or why it cannot be claimed. `used`: the
 * lessons already used by another run on the day this one was completed. A lesson with no question in the run counts
 * for nothing. One unused lesson needs a correct answer: else a student could add an unused lesson, skip its questions
 * and earn the Shadow from a lesson already used.
 */
export function shadowOf(lessons: RunLesson[], used: Set<string>): { free: bigint[]; block: ShadowBlock | null } {
  const free = lessons.filter((l) => l.planned > 0 && !used.has(String(l.lessonId)));
  const block = !free.length ? 'lesson_today' : free.every((l) => l.correct === 0) ? 'no_correct_answer' : null;
  return { free: free.map((l) => l.lessonId), block };
}
