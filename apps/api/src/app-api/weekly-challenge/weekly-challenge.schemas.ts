import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { shadowDisplaySchema } from '../shadow-display/shadow-display.schemas';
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
} from '../common/exercise-session.schemas';

// Requests: the same as the other exercise flows (common/exercise-session.schemas). Start takes no body: a challenge is attempted once.
export { actionSchema, answerSchema, exerciseParam, sessionParam };
export const challengeParam = z.object({ challengeId: idParam('challengeId') });

// ---------- responses (documentation) ----------

const ENDED_REASONS = ['completed', 'exited', 'time_limit', 'window_ended', 'challenge_closed'] as const;
const endedReason = z.enum(ENDED_REASONS).nullable().meta({
  description:
    '`completed`: every exercise finished (status completed, counts for the monthly progress); `exited`: the student left (exit); ' +
    '`time_limit`: its 5 minutes of active time ran out (status timeout); `window_ended`: the challenge\'s live window ended first (status timeout); ' +
    '`challenge_closed`: an admin closed the challenge (status timeout). Only `completed` counts; answers, XP and time are kept in every case',
  example: null,
});

export const summarySchema = z.object({
  ...sessionFields,
  status: z.enum(['started', 'completed', 'timeout', 'exited']).meta({ description: 'Rails weekly_challenge_sessions.status (see endedReason)' }),
  endedReason,
  paused: sessionFields.paused.meta({ description: 'The app was away (pause): call start to continue. Paused time never counts; the live window keeps running', example: false }),
  challengeId: z.number().int().meta({ example: 12 }),
  title: z.string().meta({ example: 'Fractions · week of 14 Dec' }),
  lessonId: z.number().int().meta({ description: 'The challenge\'s lesson (its exercises come from it)', example: 41 }),
  xpEarned: sessionFields.xpEarned.meta({ description: 'Base XP of this session: 10 per first-try correct answer, 5 after a wrong answer (no joining XP)', example: 25 }),
  progress: progressSchema,
  timeLimitSeconds: z.number().int().meta({ description: 'Active seconds a session has: always 300', example: 300 }),
  remainingSeconds: z.number().int().meta({
    description:
      'Seconds left: the active time left of the 5 minutes, never past the end of the challenge\'s live window, counted by the server (0 once ended). ' +
      'Paused time never counts. The app runs its countdown from it while the session is on screen',
    example: 214,
  }),
  endsAt: z.string().nullable().meta({ description: 'When the session ends at the latest if the student keeps going now (UTC): now + remainingSeconds, never past windowEndsAt; paused, windowEndsAt. null once ended', example: '2026-12-14T10:07:11.000Z' }),
  windowEndsAt: z.string().meta({ description: 'End of the challenge\'s live window (UTC)', example: '2026-12-20T18:29:00.000Z' }),
  countsForProgress: z.boolean().meta({ description: 'true once completed with every exercise right (after a retry too): it counts toward the Weekly Shadow (two consecutive ones)', example: false }),
});
export const viewSchema = z.object({
  session: summarySchema,
  shadowDisplay: shadowDisplaySchema,
  exercises: z.array(exerciseViewSchema.extend({ lessonId: z.number().int().meta({ description: 'The challenge\'s lesson', example: 41 }) })),
});
const availability = z.enum(['AVAILABLE', 'NO_EXERCISES']).meta({
  description: '`AVAILABLE`: the challenge has exercises to ask. `NO_EXERCISES`: none of its exercises can be asked (none picked, or none with a right answer): show a message. Never an error',
  example: 'AVAILABLE',
});
export const startResultSchema = z.object({
  availability: z.object({ challengeId: z.number().int(), availability, available: z.boolean() }),
  session: summarySchema.nullable().meta({ description: 'null when availability is NO_EXERCISES: nothing was created' }),
  shadowDisplay: shadowDisplaySchema,
  exercises: viewSchema.shape.exercises.meta({ description: 'Empty when not available' }),
});
export const actionResultSchema = z.object({
  ...actionResultFields,
  result: z.enum(['correct', 'wrong', 'step_correct', 'hint', 'solution', 'skipped', 'time_up', 'challenge_ended']).meta({
    description:
      '`correct` (finished, XP awarded), `wrong` (show Retry), `step_correct` (Tap and Pair, Find the Mistake: keep going), `hint`, `solution`, `skipped`; ' +
      '`time_up`: the 5 minutes of active time ran out before this action, which was not taken; `challenge_ended`: the live window ended or the challenge was closed first, the action not taken. ' +
      'After time_up and challenge_ended the session is ended (see session.endedReason)',
    example: 'correct',
  }),
  session: summarySchema.meta({ description: 'After this action. `status` completed: show the result (1 for the monthly progress); timeout or exited: ended without completing' }),
});
export const listSchema = z.object({
  challenges: z.array(
    z.object({
      id: z.number().int().meta({ example: 12 }),
      title: z.string(),
      lessonId: z.number().int(),
      lessonName: z.string().nullable(),
      weekStartDate: z.string().meta({ description: 'Start of the live window (UTC)' }),
      weekEndDate: z.string().meta({ description: 'End of the live window (UTC): the challenge disappears then' }),
      windowRemainingSeconds: z.number().int().meta({ description: 'Seconds left of the live window', example: 431000 }),
      exerciseCount: z.number().int().meta({ description: 'Exercises a session asks', example: 6 }),
      timeLimitSeconds: z.number().int().meta({ example: 300 }),
      availability,
      attempt: z
        .object({
          sessionId: z.number().int(),
          status: z.enum(['started', 'completed', 'timeout', 'exited']),
          endedReason: endedReason,
          completed: z.boolean().meta({ description: 'Counts for the monthly progress' }),
        })
        .nullable()
        .meta({ description: 'The student\'s one session of this challenge; null: not attempted yet' }),
      canStart: z.boolean().meta({ description: 'Not attempted and available: POST /weekly-challenges/{id}/sessions creates the session' }),
      canResume: z.boolean().meta({ description: 'The session is in progress: the same call resumes it' }),
      shadowDisplay: shadowDisplaySchema,
    }),
  ),
});
const weekResult = z.enum(['CORRECT', 'INCORRECT', 'MISSED', 'PENDING']).meta({
  description:
    '`CORRECT`: completed with every exercise\'s final answer right (a right answer after a retry counts); `INCORRECT`: done otherwise ' +
    '(Solution, Skip, time out, exit, window end or close); `MISSED`: its week ended (or it was closed) and it was not played; `PENDING`: live now, not done yet',
  example: 'CORRECT',
});
export const progressResultSchema = z.object({
  rule: z.literal('TWO_CONSECUTIVE_CORRECT').meta({ description: 'Two consecutive Weekly Challenges completed correctly = 1 Shadow' }),
  timeZone: z.string().meta({ example: 'Asia/Kolkata' }),
  challengesPerShadow: z.number().int().meta({ description: 'Consecutive correct challenges per Shadow: 2', example: 2 }),
  progressToNextShadow: z.number().int().meta({ description: 'Consecutive correct challenges so far toward the next Shadow: 0 or 1 (a missed or incorrect one resets it to 0)', example: 1 }),
  recent: z
    .array(z.object({ challengeId: z.number().int(), title: z.string(), weekStartDate: z.string(), weekEndDate: z.string(), result: weekResult }))
    .meta({ description: 'The latest challenges of the rule (6 at most), oldest first: of the student\'s country and grade, in week order. A week with no challenge for the grade is no gap' }),
  shadowsEarned: z.number().int().meta({ description: 'Shadows earned in all (old monthly rule included)', example: 2 }),
  shadowsClaimed: z.number().int().meta({ description: 'Of those, already claimed', example: 1 }),
  unclaimedShadows: z.number().int().meta({ description: 'Shadows earned and not claimed yet (never lost)', example: 1 }),
  canClaim: z.boolean().meta({ description: 'unclaimedShadows > 0: POST /weekly-challenges/shadow', example: true }),
  month: z.string().meta({ description: 'The current month, India time (YYYY-MM)', example: '2026-12', deprecated: true }),
  completedChallenges: z.number().int().meta({ description: 'Weekly Challenges completed this month, whatever the result (no longer what earns a Shadow)', example: 3, deprecated: true }),
});
export const claimSchema = shadowSchema.extend({ progress: progressResultSchema.meta({ description: 'The progress after the claim' }) });

const PARAM_TEXT: Record<string, string> = {
  challengeId: 'Weekly Challenge id (GET /weekly-challenges)',
  sessionId: 'Weekly Challenge session id (`session.sessionId` from start)',
  exerciseId: 'Exercise id (`session.nextExerciseId`, or `exercises[].exerciseId`)',
};
const EXAMPLE: Record<string, number> = { challengeId: 12, sessionId: 4001, exerciseId: 812 };
export const ApiWeeklyIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: EXAMPLE[name] })));
