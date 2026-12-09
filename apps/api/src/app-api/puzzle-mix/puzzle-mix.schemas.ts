import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import {
  actionResultFields,
  actionSchema,
  answerSchema,
  exerciseParam,
  exerciseViewSchema,
  idParam,
  progressSchema,
  sessionFields,
  sessionParam,
  shadowSchema,
  shadowStateFields,
  startSchema,
} from '../common/exercise-session.schemas';
import { runAvailability, runPoolFields } from '../common/run-availability.schema';

// Requests: the same as the Lesson flow and Training Arena (common/exercise-session.schemas).
export { actionSchema, answerSchema, exerciseParam, sessionParam, shadowSchema, startSchema };
export const lessonParam = z.object({ lessonId: idParam('lessonId') });
export const lessonsQuery = z.object({ unitId: idParam('unitId').meta({ description: 'Unit id from the curriculum (GET /curriculum)' }) });

// ---------- responses (documentation) ----------

export const summarySchema = z.object({
  ...sessionFields,
  status: z.enum(['started', 'completed', 'timeout', 'exited']).meta({ description: 'Rails puzzle_mix_sessions.status. `timeout` is never set by 2.0 (no time limit)' }),
  endedReason: z.enum(['completed', 'exited', 'out_of_questions', 'replaced', 'restarted']).nullable().meta({
    description:
      '`out_of_questions`: the 10 exercises finished without reaching `targetCorrect` (the app\'s "Incomplete"); `restarted`: started again with restart; `replaced`: an old Rails run of the lesson',
    example: null,
  }),
  lessonId: z.number().int().meta({ example: 42 }),
  targetCorrect: z.number().int().meta({ description: 'Correct answers that complete the run: always 5', example: 5 }),
  progress: progressSchema.extend({ stillPossible: z.boolean().meta({ description: 'false: the remaining exercises can no longer reach targetCorrect', example: true }) }),
  shadow: z.object({
    ...shadowStateFields,
    lessonUnlocked: z.boolean().meta({ description: 'The Shadow of this lesson was already earned, in this run or an earlier one', example: false }),
  }),
});
export const viewSchema = z.object({ session: summarySchema, exercises: z.array(exerciseViewSchema) });
const availabilitySchema = z.object({
  lessonId: z.number().int(),
  availability: runAvailability,
  available: z.boolean().meta({ description: 'availability AVAILABLE' }),
  ...runPoolFields,
});
export const startResultSchema = z.object({
  availability: availabilitySchema,
  session: summarySchema.nullable().meta({ description: 'null when the lesson is not available (`availability`): nothing was started or ended' }),
  exercises: z.array(exerciseViewSchema).meta({ description: 'Empty when the lesson is not available' }),
});
export const actionResultSchema = z.object({
  ...actionResultFields,
  session: summarySchema.meta({ description: 'After this action. `status` completed: show the result and the Shadow claim; exited (out_of_questions): the "Incomplete" screen' }),
});
export const lessonsSchema = z.object({
  unit: z.object({ id: z.number().int(), name: z.string() }),
  exerciseCount: z.number().int().meta({ description: 'Exercises in every Puzzle Mix run', example: 10 }),
  lessons: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      position: z.number().int().nullable(),
      availability: runAvailability,
      available: z.boolean().meta({ description: 'availability AVAILABLE. false: show the message for `availability` (starting it gives the same status, never an error)' }),
      ...runPoolFields,
      shadowUnlocked: z.boolean().meta({ description: 'This lesson\'s Shadow was already earned' }),
      completedRuns: z.number().int(),
      activeSessionId: z.number().int().nullable().meta({ description: 'The run in progress of this lesson, to resume' }),
    }),
  ),
});

const PARAM_TEXT: Record<string, string> = {
  lessonId: 'Lesson id (from the curriculum, or GET /puzzle-mix/lessons)',
  sessionId: 'Puzzle Mix session id (`session.sessionId` from start)',
  exerciseId: 'Exercise id (`session.nextExerciseId`, or `exercises[].exerciseId`)',
};
const EXAMPLE: Record<string, number> = { lessonId: 42, sessionId: 2001, exerciseId: 812 };
export const ApiPuzzleIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: EXAMPLE[name] })));
