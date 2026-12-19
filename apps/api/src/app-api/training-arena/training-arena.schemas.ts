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

// Requests: the same as the Lesson flow and Puzzle Mix (common/exercise-session.schemas).
export { actionSchema, answerSchema, exerciseParam, sessionParam, shadowSchema, startSchema };
export const unitParam = z.object({ unitId: idParam('unitId') });
export const unitsQuery = z.object({ mainId: idParam('mainId').meta({ description: 'Main id from the curriculum (GET /curriculum)' }) });

// ---------- responses (documentation) ----------

export const summarySchema = z.object({
  ...sessionFields,
  status: z.enum(['started', 'completed', 'timeout', 'exited']).meta({ description: 'Rails arena_sessions.status. `timeout`: the 5 minutes of active time were used up' }),
  endedReason: z.enum(['completed', 'exited', 'replaced', 'restarted', 'time_limit']).nullable().meta({
    description:
      '`completed`: the 15 exercises were finished; `time_limit`: the 5 minutes were used up (status timeout); `restarted`: started again with restart; `replaced`: an old Rails run of the unit',
    example: null,
  }),
  unitId: z.number().int().meta({ example: 7 }),
  xpEarned: sessionFields.xpEarned.meta({ description: 'Base XP of this run: joining + answers (before a Shield multiplies it)', example: 40 }),
  targetCorrect: z.number().int().meta({ description: 'Correct answers that earn the Shadow: always 10', example: 10 }),
  progress: progressSchema.extend({
    stillPossible: z.boolean().meta({ description: 'false: the remaining exercises can no longer reach targetCorrect (the run goes on, without the Shadow)', example: true }),
  }),
  timeLimitSeconds: z.number().int().meta({ description: 'Active time a run has', example: 300 }),
  remainingSeconds: z.number().int().meta({
    description: 'Active seconds left, counted by the server (0 once ended). The app runs its countdown from it while the run is on screen; paused time never counts',
    example: 214,
  }),
  xp: z
    .object({
      entry: z.number().int().meta({ description: 'Joining XP of this run: 20, or 0 after 2 runs started today (as Rails)', example: 20 }),
      answers: z.number().int().meta({ description: '10 per first-try correct answer, 5 after a wrong answer', example: 20 }),
      total: z.number().int().meta({ example: 40 }),
    })
    .meta({ description: 'xpEarned in parts' }),
  shadow: z.object({
    ...shadowStateFields,
    unitUnlocked: z.boolean().meta({ description: 'The Shadow of this unit was already earned, in this run or an earlier one', example: false }),
  }),
});
export const viewSchema = z.object({
  session: summarySchema,
  exercises: z.array(exerciseViewSchema.extend({ lessonId: z.number().int().meta({ description: 'The lesson of the unit the exercise comes from', example: 41 }) })),
});
const availabilitySchema = z.object({
  unitId: z.number().int(),
  availability: runAvailability,
  available: z.boolean().meta({ description: 'availability AVAILABLE' }),
  ...runPoolFields,
});
export const startResultSchema = z.object({
  availability: availabilitySchema,
  session: summarySchema.nullable().meta({ description: 'null when the unit is not available (`availability`): nothing was started or ended' }),
  exercises: viewSchema.shape.exercises.meta({ description: 'Empty when the unit is not available' }),
});
export const actionResultSchema = z.object({
  ...actionResultFields,
  session: summarySchema.meta({ description: 'After this action. `status` completed: show the result, and the Shadow claim when `shadow.canClaim`; timeout: the time is up' }),
});
export const unitsSchema = z.object({
  main: z.object({ id: z.number().int(), name: z.string() }),
  exerciseCount: z.number().int().meta({ description: 'Exercises in every Training Arena run', example: 15 }),
  units: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      position: z.number().int().nullable(),
      availability: runAvailability,
      available: z.boolean().meta({ description: 'availability AVAILABLE. false: show the message for `availability` (starting it gives the same status, never an error)' }),
      ...runPoolFields,
      shadowUnlocked: z.boolean().meta({ description: 'This unit\'s Shadow was already earned (it cannot be earned again)' }),
      completedRuns: z.number().int(),
      activeSessionId: z.number().int().nullable().meta({ description: 'The run in progress of this unit, to resume' }),
    }),
  ),
});

const PARAM_TEXT: Record<string, string> = {
  unitId: 'Unit id (from the curriculum, or GET /training-arena/units)',
  sessionId: 'Training Arena session id (`session.sessionId` from start)',
  exerciseId: 'Exercise id (`session.nextExerciseId`, or `exercises[].exerciseId`)',
};
const EXAMPLE: Record<string, number> = { unitId: 7, sessionId: 3001, exerciseId: 812 };
export const ApiTrainingIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: EXAMPLE[name] })));
