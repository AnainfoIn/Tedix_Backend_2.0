import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { actionResultFields, actionSchema, answerSchema, exerciseParam, exerciseViewSchema, idParam, progressSchema, sessionFields, sessionParam } from '../common/exercise-session.schemas';

// Requests: the same as the other exercise flows. Start takes no body: a campaign is played once.
export { actionSchema, answerSchema, exerciseParam, sessionParam };
export const campaignParam = z.object({ campaignId: idParam('campaignId') });

// ---------- responses (documentation) ----------

const ENDED_REASONS = ['completed', 'exited', 'time_limit', 'campaign_ended', 'campaign_closed'] as const;
const endedReason = z.enum(ENDED_REASONS).nullable().meta({
  description:
    '`completed`: every question finished (status completed); `exited`: the student left (status exited); `time_limit`: the 5 minutes from the start ran out; ' +
    '`campaign_ended`: the campaign ended first; `campaign_closed`: an admin closed it (status timeout for these three). Answers, XP and time are kept in every case',
  example: null,
});
const status = z.enum(['started', 'completed', 'timeout', 'exited']).meta({ description: 'Rails arena_sessions.status (see endedReason)' });

export const accessSchema = z.object({
  canEnter: z.boolean().meta({ description: 'The student can enter a new competition of this arena now', example: true }),
  reason: z.enum(['SUBSCRIBED', 'FREE_ENTRY', 'FREE_ENTRIES_USED', 'SUBSCRIPTION_REQUIRED']).meta({
    description:
      '`SUBSCRIBED`: a Paid or Learning subscription is active (unlimited entries); `FREE_ENTRY`: Periodic Arena, the next entry uses one of the 3 free entries; ' +
      '`FREE_ENTRIES_USED`: Periodic Arena, the 3 free entries are used, a subscription is needed; `SUBSCRIPTION_REQUIRED`: Special Arena, a subscription is needed. Show the paywall for the last two',
    example: 'FREE_ENTRY',
  }),
  subscription: z.object({
    active: z.boolean().meta({ description: 'Paid OR Learning subscription (both count the same)', example: false }),
    paid: z.boolean().meta({ description: 'Paid subscription (accounts.payment_premium)', example: false }),
    learning: z.boolean().meta({ description: 'Learning subscription: 1000 XP or more AND 5 Shadows or more', example: false }),
    learningProgress: z.object({
      xp: z.number().int().meta({ example: 640 }),
      xpNeeded: z.number().int().meta({ example: 1000 }),
      shadows: z.number().int().meta({ example: 3 }),
      shadowsNeeded: z.number().int().meta({ example: 5 }),
    }),
  }),
  freeEntries: z.object({
    limit: z.number().int().meta({ description: 'Free entries per account for life: 3 for Periodic Arena, 0 for Special Arena', example: 3 }),
    used: z.number().int().meta({ example: 1 }),
    left: z.number().int().meta({ example: 2 }),
  }),
  usesFreeEntry: z.boolean().meta({ description: 'Entering a competition now uses a free entry', example: true }),
});

export const sponsorSchema = z.object({
  id: z.number().int().meta({ example: 3 }),
  name: z.string().meta({ example: 'Acme Books' }),
  typeOfSponsor: z.string().meta({ example: 'Corporate' }),
  message: z.string().nullable(),
  messageDescription: z.string().nullable(),
  ctaLink: z.string().nullable(),
  bannerUrl: z.string().nullable().meta({ description: 'Signed link to the banner (about 250×50); null when none' }),
  transparentBackground: z.boolean(),
  countryId: z.number().int().nullable(),
  cityId: z.number().int().nullable(),
  contractEndsOn: z.string().meta({ description: 'Last day of the contract (YYYY-MM-DD)', example: '2027-03-31' }),
  placements: z.record(z.string(), z.boolean()).meta({ description: 'Where the sponsor is placed (puzzle_mix, weekly_challenge, training_arena, periodic_arena, special_arena, global, selected_page, general_logo, dedicated_logo, notification)' }),
});
export const sponsorListSchema = z.object({ sponsors: z.array(sponsorSchema) });

const attemptSchema = z
  .object({ sessionId: z.number().int(), status, endedReason, completed: z.boolean() })
  .nullable()
  .meta({ description: 'The student\'s one session of this competition; null: not played yet' });

export const listSchema = z.object({
  access: accessSchema,
  campaigns: z.array(
    z.object({
      id: z.number().int().meta({ example: 21 }),
      name: z.string(),
      state: z.enum(['live', 'upcoming']).meta({ description: '`upcoming`: published, starts later (show the countdown, not playable yet); `live`: playable now' }),
      fromDate: z.string().meta({ description: 'Start (UTC)' }),
      toDate: z.string().meta({ description: 'End (UTC): the competition disappears then' }),
      startsInSeconds: z.number().int().meta({ description: 'Countdown to the start: seconds until fromDate (0 when live)', example: 0 }),
      windowRemainingSeconds: z.number().int().meta({ description: 'Seconds until the end of the competition', example: 518400 }),
      questionCount: z.number().int().meta({ description: 'Questions of a session: 20', example: 20 }),
      timeLimitSeconds: z.number().int().meta({ example: 300 }),
      sponsors: z.array(sponsorSchema).meta({ description: 'The campaign\'s ACTIVE sponsors (Active switch on and inside their contract): a sponsor switched off disappears at once' }),
      attempt: attemptSchema,
      canStart: z.boolean().meta({ description: 'Live, not played yet, and the student can enter (access.canEnter)' }),
      canResume: z.boolean().meta({ description: 'The session is in progress: the start call resumes it' }),
    }),
  ),
});

export const summarySchema = z.object({
  ...sessionFields,
  status,
  endedReason,
  paused: sessionFields.paused.meta({ description: 'The app was away (pause): call start to continue. The clocks do NOT stop while paused', example: false }),
  campaignId: z.number().int().meta({ example: 21 }),
  campaignName: z.string().meta({ example: 'December Math Arena' }),
  xpEarned: sessionFields.xpEarned.meta({ description: 'Joining XP + the answers\' XP (10 per first-try correct answer, 5 after a wrong one)', example: 70 }),
  xp: z.object({
    entry: z.number().int().meta({ description: 'Joining XP, given once when the session was created', example: 50 }),
    answers: z.number().int().meta({ description: 'XP of the answers: what the leaderboard counts', example: 20 }),
    total: z.number().int().meta({ example: 70 }),
  }),
  progress: progressSchema,
  timeLimitSeconds: z.number().int().meta({ description: 'Time a session has from its start: always 300', example: 300 }),
  remainingSeconds: z.number().int().meta({
    description: 'Seconds left: the earlier of 5 minutes from the start and the competition\'s end, by the server clock (0 once ended). Never stops (background, app closed, no network)',
    example: 241,
  }),
  endsAt: z.string().nullable().meta({ description: 'When the session ends at the latest (UTC)', example: '2026-12-14T10:07:11.000Z' }),
  campaignEndsAt: z.string().meta({ description: 'End of the competition (UTC)', example: '2026-12-20T18:29:00.000Z' }),
});
export const viewSchema = z.object({
  session: summarySchema,
  exercises: z.array(exerciseViewSchema.extend({ lessonId: z.number().int().meta({ description: 'The lesson of the question', example: 41 }) })),
});
const availability = z.enum(['AVAILABLE', 'NO_QUESTIONS']).meta({
  description: '`AVAILABLE`: the questions are ready. `NO_QUESTIONS`: the campaign\'s lessons cannot make its questions (an admin must fix it): show a message; nothing was created or used. Never an error',
  example: 'AVAILABLE',
});
export const startResultSchema = z.object({
  availability: z.object({ campaignId: z.number().int(), availability, available: z.boolean() }),
  session: summarySchema.nullable().meta({ description: 'null when availability is NO_QUESTIONS' }),
  exercises: viewSchema.shape.exercises.meta({ description: 'Empty when not available' }),
});
export const actionResultSchema = z.object({
  ...actionResultFields,
  result: z.enum(['correct', 'wrong', 'step_correct', 'hint', 'solution', 'skipped', 'time_up', 'campaign_ended']).meta({
    description:
      '`correct`, `wrong`, `step_correct`, `hint`, `solution`, `skipped` as the other flows; `time_up`: the 5 minutes ran out before this action, which was not taken; ' +
      '`campaign_ended`: the competition ended or was closed first, the action not taken. After those two the session is ended',
    example: 'correct',
  }),
  session: summarySchema,
});
const entrySchema = z.object({
  rank: z.number().int().meta({ example: 1 }),
  accountId: z.number().int(),
  userName: z.string().nullable(),
  displayName: z.string().nullable(),
  xp: z.number().int().meta({ description: 'XP of the answers (joining XP not counted)', example: 180 }),
  timeSeconds: z.number().int().meta({ description: 'Time spent on the answers: lower ranks higher on equal XP', example: 212 }),
  time: z.string().meta({ example: '3m 32s' }),
  me: z.boolean(),
});
export const leaderboardSchema = z.object({
  campaignId: z.number().int(),
  name: z.string(),
  state: z.enum(['live', 'ended']),
  finalized: z.boolean().meta({ description: 'Ranks are final (the competition ended and Rails built its leaderboard and rewards)' }),
  participants: z.number().int(),
  entries: z.array(entrySchema).meta({ description: 'The top 50' }),
  me: entrySchema.nullable().meta({ description: 'The student\'s row (null when they have no answer yet)' }),
});

const PARAM_TEXT: Record<string, string> = {
  campaignId: 'Competition (campaign) id, from the list',
  sessionId: 'Session id (`session.sessionId` from start)',
  exerciseId: 'Exercise id (`session.nextExerciseId`, or `exercises[].exerciseId`)',
};
const EXAMPLE: Record<string, number> = { campaignId: 21, sessionId: 9001, exerciseId: 812 };
export const ApiArenaIds = (...names: Array<keyof typeof PARAM_TEXT>) =>
  applyDecorators(...names.map((name) => ApiParam({ name, type: 'integer', required: true, description: PARAM_TEXT[name], example: EXAMPLE[name] })));
