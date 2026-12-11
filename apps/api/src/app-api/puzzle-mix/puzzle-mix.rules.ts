import { RAILS_ATTEMPT_STATUS } from '../common/competition-run';
import { PlannedQuestion, planQuestions as planShared } from '../common/question-plan';
import { ExerciseContent } from '../lesson/exercise-content';

/**
 * Puzzle Mix rules:
 * - a run asks 10 questions of ONE lesson: the Challenge exercises of all its micro lessons, shuffled (a random
 *   10 when there are more); when there are fewer, Templates make up the rest with other values (common/question-plan).
 *   Asked back to back, until 5 are answered correctly (Rails PuzzleMixSession: finalized as completed at
 *   correct_count >= 5). A correct answer after retries counts; each question counts once.
 * - the 5 is never lowered. A lesson where 10 cannot be made is not an error: start and GET puzzle-mix/lessons
 *   give its `availability` (CHALLENGE_EXERCISES_NOT_AVAILABLE, NOT_ENOUGH_EXERCISES).
 * - when the 10 questions are used without 5 correct answers the run ends as out_of_questions (as the
 *   app's session_exit, "Incomplete").
 */
export const PUZZLE_TARGET_CORRECT = 5;
export const PUZZLE_QUESTION_COUNT = 10;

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
