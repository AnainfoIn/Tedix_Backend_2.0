import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { ANSWER_SCHEMAS } from './grading';

const id = (name: string) => z.coerce.number({ error: `${name} must be a number` }).int().positive(`${name} must be a number`);
export const lessonParam = z.object({ lessonId: id('lessonId') });
export const sessionParam = z.object({ sessionId: id('sessionId') });
export const exerciseParam = sessionParam.extend({ exerciseId: id('exerciseId') });
export const microLessonParam = sessionParam.extend({ microLessonId: id('microLessonId') });

const requestId = z.uuid('requestId must be a UUID').meta({
  description: 'A new UUID per tap. Send the same one again when retrying after a network error: the first result comes back and nothing happens twice.',
  example: '3f1c6a8e-2b4d-4c1a-9e7f-5d2a1b0c9e84',
});
const timeSpentSeconds = z.number().int().min(0).max(86_400).optional().meta({ description: 'Seconds spent since the last call on this exercise (at most 600 are counted per call)', example: 14 });

export const startSessionSchema = z.object({ restart: z.boolean().optional().default(false).meta({ description: 'true: end the open session of this lesson and start a new one' }) });
export const answerSchema = z.object({
  requestId,
  answer: z.union(Object.values(ANSWER_SCHEMAS) as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]).meta({
    description:
      'The user\'s answer, in the form of the exercise kind (`content.type.kind`). Option keys are the opaque `key` values of `content` ' +
      '(they differ per session and say nothing about the answer); any other key is refused with 422.',
  }),
  timeSpentSeconds,
});
export const actionSchema = z.object({ requestId, timeSpentSeconds });

// ---------- responses (documentation) ----------

const progress = z.object({
  exercises: z.number().int().meta({ description: 'Graded exercises in the session (memory cards excluded)' }),
  closed: z.number().int(),
  correctFirstTry: z.number().int(),
  correctAfterRetry: z.number().int(),
  solutionViewed: z.number().int(),
  skipped: z.number().int(),
  completion: z.number().int().meta({ description: 'Closed graded exercises, in percent' }),
});
export const sessionSummarySchema = z.object({
  id: z.number().int(),
  lessonId: z.number().int(),
  status: z.enum(['started', 'completed', 'exited']),
  resumed: z.boolean().optional().meta({ description: 'Start only: true when an open session (active in the last 24 hours) was continued' }),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  languageId: z.number().int().nullable().meta({ description: 'Fixed for the whole session' }),
  progress,
  xpEarned: z.number().int().meta({ description: 'Base XP of this session: exercises plus summary videos' }),
  maxXp: z.number().int().optional().meta({ description: '10 per graded exercise + 50 per micro lesson with a summary video' }),
  nextExerciseId: z.number().int().nullable().meta({ description: 'Where to continue: the first exercise not finished' }),
});
const exerciseState = z.object({
  exerciseId: z.number().int(),
  state: z.enum(['pending', 'retrying', 'correct', 'solution', 'skipped', 'revealed']),
  attempts: z.number().int(),
  retryCount: z.number().int().meta({ description: 'Wrong answers so far (counted by the server)' }),
  hintUsed: z.boolean(),
  xpAwarded: z.number().int(),
  steps: z
    .object({
      matchedPairs: z.array(z.array(z.string())).optional().meta({ description: 'Tap and Pair: the card keys of each pair already matched', example: [['kW2eR9tY4uI', 'kO6pA1sD3fG']] }),
      targetFound: z.string().optional().meta({ description: 'Find the Mistake: the key of the part found as the mistake', example: 'kJ8kL2zX5cV' }),
    })
    .nullable()
    .meta({ description: 'Tap and Pair, Find the Mistake: steps already right' }),
});
const exerciseView = exerciseState.extend({
  position: z.number().int(),
  gradable: z.boolean().meta({ description: 'false: memory card (reveal it, no XP)' }),
  content: z.record(z.string(), z.unknown()).meta({
    description:
      'What to show, by `type.kind`: choice `options`, `selectMode`; blanks `statement`, `tiles`; match `left`, `right`; pairs `cards`; mistake `parts`, `followUp`; ' +
      'memory `front`; value `terms` / `shapes` / `rows` (hidden cells have value null); numberLine `points`. Never correct answers, hints or solutions.',
    example: { exerciseId: 812, type: { code: 2, name: 'true_false', kind: 'choice' }, question: 'Is 7 a prime number?', instruction: null, selectMode: 'single', options: [{ key: 'kR4tVb8QmZ2', text: 'True' }, { key: 'kT7yU1iO3pA', text: 'False' }] },
  }),
  result: z
    .object({
      finalAnswer: z.unknown().meta({ description: 'The answer that closed the exercise, in the answer form with the same keys as `content` (Tap and Pair: `{ pairs: [[key, key], ...] }`)' }),
      correct: z.boolean().nullable(),
      solution: z.string().nullable(),
      correctAnswer: z.unknown().meta({ description: 'In the answer form, with the same keys as `content`' }),
    })
    .optional()
    .meta({ description: 'Only for finished exercises' }),
});
export const sessionViewSchema = z.object({
  session: sessionSummarySchema,
  microLessons: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      description: z.string().nullable(),
      type: z.number().int(),
      summaryVideoUrl: z.string().nullable(),
      summaryPdfUrl: z.string().nullable(),
      cheatsheetPdfUrl: z.string().nullable(),
      summaryViewed: z.boolean().meta({ description: 'The 50 XP for this summary video were already earned (ever)' }),
      exercises: z.array(exerciseView),
    }),
  ),
});
export const historySchema = z.object({ session: sessionSummarySchema, exercises: z.array(exerciseView.extend({ microLessonId: z.number().int(), timeSpentSeconds: z.number().int() })) });
export const actionResultSchema = z.object({
  result: z.enum(['correct', 'wrong', 'step_correct', 'hint', 'solution', 'skipped', 'revealed']),
  exercise: exerciseState,
  xpAwarded: z.number().int().meta({ description: '10 correct first time, 5 correct after a wrong answer, else 0' }),
  xpCredited: z.number().int().meta({ description: 'XP added to the account after booster and shield' }),
  hint: z.string().optional(),
  solution: z.string().optional(),
  correctAnswer: z.unknown().optional().meta({ description: 'Solution only: the correct answer in the answer form, with the same keys as `content`', example: { optionKeys: ['kR4tVb8QmZ2'] } }),
  back: z.string().nullable().optional().meta({ description: 'Memory card: the back of the card' }),
  session: sessionSummarySchema,
});
export const completeSchema = sessionSummarySchema.extend({
  grade: z.number().nullable().meta({ description: 'Rails grade 1 to 10: 10 x correct first try / graded exercises' }),
  minutes: z.number().int(),
});
export const exitSchema = z.object({ id: z.number().int(), status: z.literal('exited') });
export const openedSchema = z.object({ microLessonId: z.number().int(), firstTime: z.boolean() });
export const summaryViewedSchema = z.object({
  microLessonId: z.number().int(),
  alreadyViewed: z.boolean(),
  xpAwarded: z.number().int().meta({ example: 50 }),
  xpCredited: z.number().int(),
});

const PARAM_TEXT: Record<string, string> = {
  lessonId: 'Lesson id (from the curriculum)',
  sessionId: 'Lesson session id (from start)',
  exerciseId: 'Exercise id (`content.exerciseId` in the session)',
  microLessonId: 'Micro lesson id (from the session)',
};
/** Documents path parameters (the routes read them through zod, so Swagger cannot see them otherwise). */
export const ApiIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: name === 'lessonId' ? 42 : name === 'exerciseId' ? 812 : name === 'microLessonId' ? 77 : 1001 })));
