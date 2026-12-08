import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { ANSWER_SCHEMAS } from '../lesson/grading';

const id = (name: string) => z.coerce.number({ error: `${name} must be a number` }).int().positive(`${name} must be a number`);
export const sessionParam = z.object({ sessionId: id('sessionId') });
export const lessonParam = z.object({ lessonId: id('lessonId') });
export const exerciseParam = sessionParam.extend({ exerciseId: id('exerciseId') });
export const lessonsQuery = z.object({ unitId: id('unitId').meta({ description: 'Unit id from the curriculum (GET /curriculum)' }) });

const requestId = z.uuid('requestId must be a UUID').meta({
  description: 'A new UUID per tap. Send the same one again when retrying after a network error: the first result comes back and nothing happens twice.',
  example: '3f1c6a8e-2b4d-4c1a-9e7f-5d2a1b0c9e84',
});
const timeSpentSeconds = z
  .number()
  .int()
  .min(0)
  .max(86_400)
  .optional()
  .meta({ description: 'Seconds spent on this question since the last call (at most 300 are counted per call). The count-up clock itself is shown by the app.', example: 14 });

export const startSchema = z.object({
  restart: z.boolean().optional().default(false).meta({ description: 'true: end the run of this lesson in progress and start a new one with new questions' }),
});
export const answerSchema = z.object({
  requestId,
  answer: z.union(Object.values(ANSWER_SCHEMAS) as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]).meta({
    description: 'The user\'s answer, in the form of the question kind (`content.type.kind`), with the opaque option keys of `content` (same forms as the lesson flow).',
  }),
  timeSpentSeconds,
});
export const actionSchema = z.object({ requestId, timeSpentSeconds });

// ---------- responses (documentation) ----------

export const summarySchema = z.object({
  id: z.number().int(),
  lessonId: z.number().int(),
  status: z.enum(['started', 'completed', 'timeout', 'exited']).meta({ description: 'Rails puzzle_mix_sessions.status. `timeout` is never set by 2.0 (no time limit)' }),
  endedReason: z
    .enum(['completed', 'exited', 'out_of_questions', 'replaced', 'restarted'])
    .nullable()
    .meta({ description: '`out_of_questions`: every question finished without reaching `targetCorrect` (the app\'s "Incomplete"); `replaced`: another lesson was started' }),
  resumed: z.boolean().optional().meta({ description: 'Start only: true when the run in progress was continued' }),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable().meta({ description: 'When the run ended (completed or not)' }),
  languageId: z.number().int().nullable().meta({ description: 'Fixed for the whole run' }),
  targetCorrect: z.number().int().meta({ description: 'Correct answers that complete the run: 5 (fewer only when the lesson has fewer questions)', example: 5 }),
  questionCount: z.number().int().meta({ description: 'Questions in the run: up to 10', example: 10 }),
  progress: z.object({
    correct: z.number().int().meta({ description: 'Correct answers so far: the 5-step bar' }),
    correctFirstTry: z.number().int(),
    correctAfterRetry: z.number().int(),
    solutionViewed: z.number().int(),
    skipped: z.number().int(),
    answered: z.number().int().meta({ description: 'Questions finished (correct, Solution or Skip)' }),
    remainingQuestions: z.number().int(),
    stillPossible: z.boolean().meta({ description: 'false: the remaining questions can no longer reach targetCorrect' }),
  }),
  nextExerciseId: z.number().int().nullable().meta({ description: 'The exercise to show and act on now (questions are asked in order, as in the lesson flow); null once the run has ended', example: 812 }),
  xpEarned: z.number().int().meta({ description: 'Base XP of this run: 10 per first-try correct answer, 5 after a wrong answer' }),
  timeSpentSeconds: z.number().int().meta({ description: 'Sum of the time sent per question; the app can resume its count-up clock from it' }),
  timeSpent: z.string().meta({ description: 'The same as Rails total_time_spent', example: '3m 12s' }),
  shadow: z.object({
    unlocked: z.boolean().meta({ description: 'This run gave the Shadow (or its 50 XP)' }),
    lessonUnlocked: z.boolean().meta({ description: 'The Shadow of this lesson was already earned, in this run or an earlier one' }),
    canClaim: z.boolean().meta({ description: 'Completed and the lesson\'s Shadow not earned yet: POST .../shadow' }),
  }),
});
const questionState = z.object({
  position: z.number().int().meta({ description: '1 to questionCount: the order of the run (display only)' }),
  exerciseId: z.number().int().meta({ description: 'Identifies the question in the URLs: each exercise is asked at most once per run', example: 812 }),
  state: z.enum(['pending', 'retrying', 'correct', 'solution', 'skipped']),
  attempts: z.number().int(),
  retryCount: z.number().int().meta({ description: 'Wrong answers so far (counted by the server)' }),
  hintUsed: z.boolean(),
  xpAwarded: z.number().int(),
  steps: z.record(z.string(), z.unknown()).nullable().meta({ description: 'Tap and Pair, Find the Mistake: steps already right (as the lesson flow)' }),
});
const questionView = questionState.extend({
  microLessonId: z.number().int(),
  template: z.boolean().meta({ description: 'true: a Template question, with values drawn for this run' }),
  timeSpentSeconds: z.number().int(),
  content: z.record(z.string(), z.unknown()).meta({ description: 'What to show, by `type.kind`, as the lesson flow. Never correct answers, hints or solutions.' }),
  result: z
    .object({ finalAnswer: z.unknown(), correct: z.boolean().nullable(), solution: z.string().nullable(), correctAnswer: z.unknown() })
    .optional()
    .meta({ description: 'Only for finished questions' }),
});
export const viewSchema = z.object({ session: summarySchema, questions: z.array(questionView) });
export const actionResultSchema = z.object({
  result: z.enum(['correct', 'wrong', 'step_correct', 'hint', 'solution', 'skipped']),
  question: questionState,
  xpAwarded: z.number().int().meta({ description: '10 correct first time, 5 correct after a wrong answer (Hint included), else 0' }),
  xpCredited: z.number().int().meta({ description: 'XP added to the account after booster and shield' }),
  hint: z.string().optional(),
  solution: z.string().optional(),
  correctAnswer: z.unknown().optional().meta({ description: 'Solution only: the correct answer in the answer form, with the keys of `content`' }),
  session: summarySchema.meta({ description: 'After this action. `status` completed: show the result and the Shadow claim; exited (out_of_questions): the "Incomplete" screen' }),
});
export const shadowSchema = z.object({
  reward: z.enum(['shadow', 'xp']).meta({ description: 'xp: every Shadow is already unlocked, so 50 XP instead (as Rails)' }),
  xpAwarded: z.number().int().meta({ example: 0 }),
  totalXp: z.number().int().nullable().meta({ description: 'reward xp: the account total after the 50 XP' }),
  shadow: z
    .object({
      id: z.number().int(),
      name: z.string(),
      tagline: z.string(),
      content: z.string(),
      shadowCategoryId: z.number().int(),
      shadowCategoryName: z.string().nullable(),
      imageUrl: z.string().nullable(),
    })
    .nullable(),
});
export const lessonsSchema = z.object({
  unit: z.object({ id: z.number().int(), name: z.string() }),
  lessons: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      position: z.number().int().nullable(),
      challengeExercises: z.number().int().meta({ description: 'Exercises with the Challenge tick in the lesson\'s micro lessons' }),
      available: z.boolean().meta({ description: 'false: no Challenge exercise, Puzzle Mix cannot start' }),
      shadowUnlocked: z.boolean().meta({ description: 'This lesson\'s Shadow was already earned' }),
      completedRuns: z.number().int(),
      activeSessionId: z.number().int().nullable().meta({ description: 'The run in progress of this lesson, to resume' }),
    }),
  ),
});

const PARAM_TEXT: Record<string, string> = {
  lessonId: 'Lesson id (from the curriculum, or GET /puzzle-mix/lessons)',
  sessionId: 'Puzzle Mix session id (from start)',
  exerciseId: 'Exercise id of the question (`session.nextExerciseId`, or `questions[].exerciseId`)',
};
const EXAMPLE: Record<string, number> = { lessonId: 42, sessionId: 2001, exerciseId: 812 };
export const ApiPuzzleIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: EXAMPLE[name] })));
