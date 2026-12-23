import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { bananaRewardSchema } from '../banana-rewards/banana-rewards.schemas';
import {
  actionResultFields,
  completionGoalsSchema,
  actionSchema,
  answerSchema,
  exerciseParam,
  exerciseViewSchema,
  idParam,
  progressSchema,
  sessionFields,
  sessionParam,
  startSchema,
} from '../common/exercise-session.schemas';

// Requests: the same as Puzzle Mix and Training Arena (common/exercise-session.schemas), plus pause's exerciseId.
export { actionSchema, answerSchema, exerciseParam, sessionParam };
export const startSessionSchema = startSchema;
export const lessonParam = z.object({ lessonId: idParam('lessonId') });
export const microLessonParam = sessionParam.extend({ microLessonId: idParam('microLessonId') });
export const pauseSchema = z.object({
  exerciseId: z.number().int().positive().optional().meta({
    description: 'The exercise on screen: the time since the last call is counted to it. Leave it out on theory, a video or the summary (not timed)',
    example: 812,
  }),
});

// ---------- responses (documentation) ----------

export const sessionSummarySchema = z.object({
  ...sessionFields,
  status: z.enum(['started', 'completed', 'exited']).meta({ description: 'Rails lesson_sessions.status' }),
  endedReason: z.enum(['completed', 'exited', 'restarted', 'replaced', 'expired']).nullable().meta({
    description: '`restarted`: started again with restart; `replaced`: an old Rails session of the lesson; `expired`: sessions ended by the former 24-hour expiry',
    example: null,
  }),
  lessonId: z.number().int().meta({ example: 42 }),
  progress: progressSchema.extend({ completion: z.number().int().meta({ description: 'Finished graded exercises, in percent', example: 40 }) }),
  maxXp: z.number().int().optional().meta({ description: '10 per graded exercise + 50 per micro lesson with a summary video (start and GET)', example: 150 }),
  grade: z.number().nullable().meta({ description: 'Result screen: Rails grade 1 to 10 (10 x correct first try / graded exercises); null until completed', example: null }),
  minutes: z.number().int().meta({ description: 'Whole minutes of active time (Rails daily goals)', example: 0 }),
  bananaReward: bananaRewardSchema,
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
      exercises: z.array(exerciseViewSchema),
    }),
  ).meta({ description: 'A Lesson groups its exercises by micro lesson (theory and video between them)' }),
});
export const shownSchema = z.object({
  exerciseId: z.number().int().meta({ example: 812 }),
  timeSpentSeconds: z.number().int().meta({ description: 'Active seconds on this exercise so far', example: 0 }),
});
export const actionResultSchema = z.object({
  ...actionResultFields,
  back: z.string().nullable().optional().meta({ description: 'Memory card (reveal): the back of the card' }),
  session: sessionSummarySchema,
});
/** Exit answers the session, as in Puzzle Mix and Training Arena. */
export const exitSchema = sessionSummarySchema;
export const openedSchema = z.object({
  microLessonId: z.number().int(),
  firstTime: z.boolean(),
  goals: completionGoalsSchema.meta({ description: 'A lesson without exercises completes when its last micro lesson is opened: then the streak and goal XP, else null' }),
  bananaReward: bananaRewardSchema,
});
export const summaryViewedSchema = z.object({
  microLessonId: z.number().int(),
  alreadyViewed: z.boolean(),
  xpAwarded: z.number().int().meta({ example: 50 }),
  xpCredited: z.number().int(),
});

const PARAM_TEXT: Record<string, string> = {
  lessonId: 'Lesson id (from the curriculum)',
  sessionId: 'Lesson session id (`session.sessionId` from start)',
  exerciseId: 'Exercise id (`exercises[].exerciseId`, or `session.nextExerciseId`)',
  microLessonId: 'Micro lesson id (from the session)',
};
const EXAMPLE: Record<string, number> = { lessonId: 42, sessionId: 1001, exerciseId: 812, microLessonId: 77 };
/** Documents path parameters (the routes read them through zod, so Swagger cannot see them otherwise). */
export const ApiIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: EXAMPLE[name] })));
