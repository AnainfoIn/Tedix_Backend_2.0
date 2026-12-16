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
import { PUZZLE_MAX_LESSONS } from './puzzle-mix.rules';

// Requests: the same as the Lesson flow and Training Arena (common/exercise-session.schemas).
export { actionSchema, answerSchema, exerciseParam, sessionParam, shadowSchema, startSchema };
export const lessonParam = z.object({ lessonId: idParam('lessonId') });
/** The number of different lessons is checked by the service (the same id twice counts once). */
export const startMixSchema = startSchema.extend({
  lessonIds: z
    .array(z.number({ error: 'lessonIds must be lesson ids' }).int('lessonIds must be lesson ids').positive('lessonIds must be lesson ids'), { error: 'lessonIds must be a list of lesson ids' })
    .min(1, 'Choose at least one lesson')
    .max(100, `Choose at most ${PUZZLE_MAX_LESSONS} lessons`)
    .meta({ description: `1 to ${PUZZLE_MAX_LESSONS} different lessons of one unit, in any order (the same selection resumes its open run)`, example: [42, 43, 44] }),
});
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
  lessonId: z.number().int().meta({ description: 'The first lesson of the run with a question in it (the only one of a single-lesson run)', example: 42 }),
  lessonIds: z.array(z.number().int()).meta({ description: 'The selected lessons, in curriculum order', example: [42] }),
  lessons: z
    .array(
      z.object({
        lessonId: z.number().int(),
        name: z.string(),
        planned: z.number().int().meta({ description: 'Its questions in the run; 0: it had none to ask, the other lessons took its share' }),
        answered: z.number().int().meta({ description: 'Finished: correct, Solution or Skip' }),
        correct: z.number().int(),
      }),
    )
    .meta({ description: 'The result per lesson' }),
  targetCorrect: z.number().int().meta({ description: 'Correct answers that complete the run: always 5', example: 5 }),
  progress: progressSchema.extend({ stillPossible: z.boolean().meta({ description: 'false: the remaining exercises can no longer reach targetCorrect', example: true }) }),
  shadow: z.object({
    ...shadowStateFields,
    canClaim: z.boolean().meta({ description: 'Completed, and a lesson of the run with a correct answer has not given a Shadow that day: POST .../shadow', example: true }),
    lessonUnlocked: z.boolean().meta({ description: 'Every lesson of the run already gave a Shadow that day, in this run or another one', example: false }),
    blockedReason: z.enum(['session', 'lesson_today', 'no_correct_answer', 'daily_xp']).nullable().meta({
      description:
        'Why a completed run cannot claim: `session` (already claimed), `lesson_today` (its lessons gave a Shadow that day), `no_correct_answer` (no correct answer in a lesson still unused that day), ' +
        '`daily_xp` (every Shadow is unlocked and the 50 XP of that day were claimed). null while it can, or while not completed',
      example: null,
    }),
    lessonsUsedToday: z.array(z.number().int()).meta({
      description: 'Lessons of the run that already gave a Shadow on its day: the day it was completed (Romania time), today while it is in progress',
      example: [],
    }),
    availableAt: z.string().nullable().meta({ description: 'When these lessons can give a Shadow again (midnight in Romania), when they are all used today', example: null }),
  }),
});
const puzzleExerciseSchema = exerciseViewSchema.extend({ lessonId: z.number().int().meta({ description: 'The lesson the exercise comes from', example: 42 }) });
export const viewSchema = z.object({ session: summarySchema, exercises: z.array(puzzleExerciseSchema) });
const availabilitySchema = z.object({
  lessonId: z.number().int().meta({ description: 'The first selected lesson' }),
  availability: runAvailability,
  available: z.boolean().meta({ description: 'availability AVAILABLE' }),
  ...runPoolFields,
  lessons: z
    .array(z.object({ lessonId: z.number().int(), planned: z.number().int().meta({ description: 'Its questions in the run; 0 when nothing was started' }), ...runPoolFields }))
    .meta({ description: 'The same per selected lesson, in curriculum order (the fields above are the totals)' }),
});
export const startResultSchema = z.object({
  availability: availabilitySchema,
  session: summarySchema.nullable().meta({ description: 'null when the lesson is not available (`availability`): nothing was started or ended' }),
  exercises: z.array(puzzleExerciseSchema).meta({ description: 'Empty when the lesson is not available' }),
});
export const actionResultSchema = z.object({
  ...actionResultFields,
  session: summarySchema.meta({ description: 'After this action. `status` completed: show the result and the Shadow claim; exited (out_of_questions): the "Incomplete" screen' }),
});
export const lessonsSchema = z.object({
  unit: z.object({ id: z.number().int(), name: z.string() }),
  exerciseCount: z.number().int().meta({ description: 'Exercises in every Puzzle Mix run', example: 10 }),
  maxLessons: z.number().int().meta({ description: 'Lessons a run can mix', example: 5 }),
  lessons: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      position: z.number().int().nullable(),
      availability: runAvailability,
      available: z.boolean().meta({ description: 'availability AVAILABLE. false: show the message for `availability` (starting it gives the same status, never an error)' }),
      ...runPoolFields,
      selectable: z.boolean().meta({ description: 'Can be picked in a mix: at least one usable question. `available` says whether it can make a run alone' }),
      shadowUnlocked: z.boolean().meta({ description: 'This lesson already gave a Shadow, on any day' }),
      shadowUsedToday: z.boolean().meta({ description: 'It gave a Shadow today (Romania time): playing it still gives XP' }),
      shadowAvailableAt: z.string().nullable().meta({ description: 'When it can give a Shadow again; null when it can today' }),
      completedRuns: z.number().int(),
      activeSessionId: z.number().int().nullable().meta({ description: 'The run in progress of this lesson alone, to resume' }),
    }),
  ),
  activeSessions: z
    .array(z.object({ sessionId: z.number().int(), lessonIds: z.array(z.number().int()) }))
    .meta({ description: 'Every run in progress of the unit, newest first, with its lessons: start the same selection to resume it' }),
});

const PARAM_TEXT: Record<string, string> = {
  lessonId: 'Lesson id (from the curriculum, or GET /puzzle-mix/lessons)',
  sessionId: 'Puzzle Mix session id (`session.sessionId` from start)',
  exerciseId: 'Exercise id (`session.nextExerciseId`, or `exercises[].exerciseId`)',
};
const EXAMPLE: Record<string, number> = { lessonId: 42, sessionId: 2001, exerciseId: 812 };
export const ApiPuzzleIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: EXAMPLE[name] })));
