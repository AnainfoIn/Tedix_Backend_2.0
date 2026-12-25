import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { claimSchema } from '../tip-competitions/tip-competitions.schemas';
import { MAX_ATTEMPTS } from './campaign-arena.rules';
import { actionResultFields, actionSchema, answerSchema, exerciseParam, exerciseViewSchema, idParam, progressSchema, sessionFields, sessionParam } from '../common/exercise-session.schemas';

// Requests: the same as the other exercise flows; the gift claim as TIP Competitions.
export { actionSchema, answerSchema, claimSchema, exerciseParam, sessionParam };
export const startSchema = z.object({
  attemptNumber: z.number().int().min(1, 'attemptNumber is 1, 2 or 3').max(MAX_ATTEMPTS, 'attemptNumber is 1, 2 or 3').optional().meta({
    description: 'The attempt to start. Not needed for the first one or to resume; 2 or 3 starts the next attempt (`attempts.next`)',
    example: 2,
  }),
});
export const resultsQuery = z.object({
  page: z.coerce.number().int().min(1, 'page starts at 1').default(1),
  perPage: z.coerce.number().int().min(1).max(50, 'perPage is at most 50').default(10),
});
export const campaignParam = z.object({ campaignId: idParam('campaignId') });

// ---------- responses (documentation) ----------

const ENDED_REASONS = ['completed', 'exited', 'time_limit', 'campaign_ended', 'campaign_closed'] as const;
const endedReason = z.enum(ENDED_REASONS).nullable().meta({
  description:
    '`completed`: every question finished (status completed); `exited`: the student left (status exited); `time_limit`: its 5 minutes of active time ran out; ' +
    '`campaign_ended`: the campaign ended first; `campaign_closed`: an admin closed it (status timeout for these three). Answers, XP and time are kept in every case',
  example: null,
});
const status = z.enum(['started', 'completed', 'timeout', 'exited']).meta({ description: 'Rails arena_sessions.status (see endedReason)' });

export const accessSchema = z.object({
  canEnter: z.boolean().meta({ description: 'The student can start a new attempt of a competition of this arena now (for attempt 1: the entry too)', example: true }),
  reason: z.enum(['SUBSCRIBED', 'FREE_ENTRY', 'FREE_ENTRIES_USED', 'SUBSCRIPTION_REQUIRED', 'SHADOWS_REQUIRED', 'PROFILE_REQUIRED']).meta({
    description:
      'Checked in this order. `PROFILE_REQUIRED`: first name, last name, city or school missing (`profile.missing`): show the profile form; ' +
      '`SUBSCRIBED`: Premium (Paid, or Learning: 1000 XP), and for Special Arena 5 Shadows: unlimited entries; `FREE_ENTRY`: Periodic Arena, the next competition uses one of the 3 free ones; ' +
      '`FREE_ENTRIES_USED`: Periodic Arena, the 3 free competitions are used, Premium is needed; `SUBSCRIPTION_REQUIRED`: Special Arena, Premium is needed; ' +
      '`SHADOWS_REQUIRED`: Special Arena, Premium but fewer than 5 Shadows. Show the paywall for FREE_ENTRIES_USED and SUBSCRIPTION_REQUIRED',
    example: 'FREE_ENTRY',
  }),
  subscription: z.object({
    active: z.boolean().meta({ description: 'Premium: Paid OR Learning (both count the same)', example: false }),
    paid: z.boolean().meta({ description: 'Paid Premium: a subscription, a gift or a prize (GET /me/premium)', example: false }),
    learning: z.boolean().meta({ description: 'Learning Premium: 1000 XP or more', example: false }),
    learningProgress: z.object({
      xp: z.number().int().meta({ example: 640 }),
      xpNeeded: z.number().int().meta({ example: 1000 }),
      shadows: z.number().int().meta({ description: 'Unlocked Shadows', example: 3 }),
      shadowsNeeded: z.number().int().meta({ description: 'Shadows needed besides Premium: 5 for Special Arena, 0 for Periodic Arena', example: 0 }),
    }),
  }),
  freeEntries: z.object({
    limit: z.number().int().meta({ description: 'Free competitions per account for life: 3 for Periodic Arena (one per competition, whatever the attempts), 0 for Special Arena', example: 3 }),
    used: z.number().int().meta({ example: 1 }),
    left: z.number().int().meta({ example: 2 }),
  }),
  usesFreeEntry: z.boolean().meta({ description: 'Entering a competition now uses a free entry', example: true }),
  profile: z.object({
    complete: z.boolean().meta({ description: 'First name, last name, city and school are all set: needed for both arenas', example: true }),
    missing: z.array(z.enum(['firstName', 'lastName', 'city', 'school'])).meta({ example: [] }),
  }),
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

const attemptFields = {
  sessionId: z.number().int().meta({ example: 9001 }),
  attemptNumber: z.number().int().meta({ description: '1, 2 or 3', example: 1 }),
  status,
  endedReason,
  completed: z.boolean(),
  score: z.number().int().meta({ description: 'XP of the answers, never boosted: what the league and the leaderboard count', example: 140 }),
  timeSeconds: z.number().int().meta({ description: 'Active time used up to the last finished question (paused time not counted): lower ranks higher on equal scores', example: 251 }),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable().meta({ description: 'When it ended (the time a clock ran out, not when it was noticed)' }),
};
const leagueName = z.enum(['LEGEND', 'ELITE', 'CHALLENGER']);
const leagueSchema = z.object({
  name: leagueName.meta({ description: 'From the student\'s best score: LEGEND 80 % of the maximum or more, ELITE 50 %, CHALLENGER below. Other students never change it, and it never falls', example: 'ELITE' }),
  official: z.boolean().meta({ description: 'false: so far (the campaign runs, or its results are being built); true: final', example: false }),
  next: leagueName.nullable().meta({ description: 'The league above (null in LEGEND, and once official)', example: 'LEGEND' }),
  pointsToNext: z.number().int().nullable().meta({ description: 'Points the best score misses to reach it', example: 20 }),
});
const prizeSchema = z.object({
  prizeId: z.string().meta({ description: 'The prize in Competition Prizes (GET / POST /me/competition-prizes/{prizeId}...)', example: 'periodic-55' }),
  rewardType: z.enum(['XP_RANKING', 'QUICK_SOLVER', 'FIVE_IN_A_ROW', 'BEST_PER_MINUTE']).nullable(),
  type: z.enum(['PHYSICAL', 'XP']),
  name: z.string().nullable().meta({ description: 'The gift (PHYSICAL)', example: 'Wireless headphones' }),
  imageUrl: z.string().nullable(),
  xpAmount: z.number().int().nullable().meta({ description: 'XP prizes: the XP (`credited`: added to the total XP; `pending`: added when the student claims it)' }),
  status: z.enum(['pending', 'claimed', 'shipped', 'delivered', 'credited']).meta({
    description: 'Gift: `pending` (send the address), `claimed`, `shipped`, `delivered`. XP: `credited`, or `pending` (waiting for the claim: POST /me/competition-prizes/{prizeId}/claim)',
  }),
  canClaim: z.boolean().meta({ description: 'Waiting for the student: a gift (POST .../prize/claim with the address, or Competition Prizes), an XP prize (POST /me/competition-prizes/{prizeId}/claim)' }),
  trackingNumber: z.string().nullable(),
});

export const campaignSchema = z.object({
  id: z.number().int().meta({ example: 21 }),
  name: z.string(),
  state: z.enum(['live', 'upcoming', 'ended']).meta({ description: '`upcoming`: published, starts later (show the countdown, not playable yet); `live`: playable now; `ended`: its end passed, or it was closed' }),
  fromDate: z.string().meta({ description: 'Start (UTC)' }),
  toDate: z.string().meta({ description: 'End (UTC)' }),
  startsInSeconds: z.number().int().meta({ description: 'Countdown to the start: seconds until fromDate (0 when live or ended)', example: 0 }),
  windowRemainingSeconds: z.number().int().meta({ description: 'Seconds until the end of the competition (0 when ended)', example: 518400 }),
  questionCount: z.number().int().meta({ description: 'Questions of an attempt: 20', example: 20 }),
  timeLimitSeconds: z.number().int().meta({ example: 300 }),
  sponsors: z.array(sponsorSchema).meta({ description: 'The campaign\'s ACTIVE sponsors (Active switch on and inside their contract): a sponsor switched off disappears at once' }),
  attempts: z.object({
    max: z.number().int().meta({ example: 3 }),
    used: z.number().int().meta({ description: 'Attempts started, the one in progress included', example: 2 }),
    left: z.number().int().meta({ description: 'Attempts that can still be started (0 once ended)', example: 1 }),
    next: z.number().int().nullable().meta({ description: 'The number to send as `attemptNumber` to start the next attempt; null while one is in progress or when none is left', example: 3 }),
    nextSeconds: z.number().int().nullable().meta({ description: 'Time the next attempt would have if started now: 300, or less near the end of the competition (warn the student); null when not live or no next attempt', example: 300 }),
    list: z.array(z.object({ ...attemptFields, best: z.boolean().meta({ description: 'The attempt that counts: highest score, then lowest time' }) })),
  }),
  attempt: z.object(attemptFields).nullable().meta({ description: 'The latest attempt; null: not played yet' }),
  bestAttempt: z
    .object({ sessionId: z.number().int(), attemptNumber: z.number().int(), score: z.number().int(), timeSeconds: z.number().int() })
    .nullable()
    .meta({ description: 'The best attempt that has ended; null until the first one ends' }),
  league: leagueSchema.nullable().meta({ description: 'null until the first attempt ends' }),
  resultStatus: z.enum(['NONE', 'PROVISIONAL', 'WAITING', 'CALCULATING', 'FINAL']).meta({
    description:
      '`NONE`: nothing yet (not played, or the first attempt in progress; also a competition of before 3 attempts whose results were never built); `PROVISIONAL`: attempts left; ' +
      '`WAITING`: all 3 used, the result comes when the competition ends; `CALCULATING`: ended, the results are being built (a minute or so); `FINAL`: `result` is there',
    example: 'PROVISIONAL',
  }),
  result: z
    .object({
      rank: z.number().int().nullable().meta({ description: 'Place on the official leaderboard; null when no question was finished in any attempt', example: 4 }),
      participants: z.number().int().meta({ example: 42 }),
      league: leagueName.nullable(),
      score: z.number().int(),
      timeSeconds: z.number().int(),
      attemptsUsed: z.number().int(),
      bestAttemptNumber: z.number().int().nullable(),
      prize: prizeSchema.nullable().meta({ description: 'null: nothing won. Prizes go by rank and reward type, not by league' }),
    })
    .nullable()
    .meta({ description: 'The official result (resultStatus FINAL)' }),
  canStart: z.boolean().meta({ description: 'A new attempt can be started now: live, one left, none in progress, and for the first one the student can enter (access.canEnter)' }),
  canResume: z.boolean().meta({ description: 'An attempt is in progress: the start call resumes it' }),
});

export const listSchema = z.object({
  serverTime: z.string().meta({ description: 'The server\'s time (UTC), for the countdowns' }),
  access: accessSchema,
  featuredCampaignId: z.number().int().nullable().meta({ description: 'The one for the main card (also in its section): the live one ending soonest that can still be played, else the next upcoming one', example: 21 }),
  sections: z.object({
    liveNotAttempted: z.array(campaignSchema).meta({ description: 'Live, not played yet, ending soonest first' }),
    liveAttempted: z.array(campaignSchema).meta({ description: 'Live, played at least once, ending soonest first' }),
    upcoming: z.array(campaignSchema).meta({ description: 'Published, starting later, the next one first (drafts are never shown)' }),
    closed: z.array(campaignSchema).meta({ description: 'The 5 latest ended ones the student played, with the official result; all of them: GET .../results' }),
  }),
  closedTotal: z.number().int().meta({ description: 'Ended competitions the student played', example: 7 }),
  campaigns: z.array(campaignSchema).meta({ description: 'The live and upcoming ones in one list, live first (as before `sections`)', deprecated: true }),
});
export const resultsSchema = z.object({ results: z.array(campaignSchema), page: z.number().int(), perPage: z.number().int(), total: z.number().int() });

export const summarySchema = z.object({
  ...sessionFields,
  status,
  endedReason,
  paused: sessionFields.paused.meta({ description: 'The app was away (pause): call start to continue. Paused time never counts; the competition\'s end keeps running', example: false }),
  campaignId: z.number().int().meta({ example: 21 }),
  campaignName: z.string().meta({ example: 'December Math Arena' }),
  attemptNumber: z.number().int().meta({ description: '1, 2 or 3', example: 1 }),
  attemptsLeft: z.number().int().meta({ description: 'Attempts that can still be started after this one (0 once the competition ended)', example: 2 }),
  score: z.number().int().meta({ description: 'Score of this attempt: 10 per first-try correct answer, 5 after a wrong one, never boosted', example: 20 }),
  bestScore: z.number().int().meta({ description: 'The best score of the student\'s attempts, this one included', example: 20 }),
  league: leagueSchema.nullable().meta({ description: 'The student\'s league from `bestScore`, as soon as the attempt ends; null while it runs' }),
  xpEarned: sessionFields.xpEarned.meta({ description: 'XP this attempt gave the account, before boosts: the joining XP (attempt 1) + the answers\' XP past the best earlier attempt', example: 70 }),
  xp: z.object({
    entry: z.number().int().meta({ description: 'Joining XP, given once per competition, with attempt 1', example: 50 }),
    answers: z.number().int().meta({ description: 'XP of the answers (= score): what the leaderboard counts', example: 20 }),
    credited: z.number().int().meta({ description: 'The part of it added to the account: what goes past the best earlier attempt (all of it in attempt 1)', example: 20 }),
    total: z.number().int().meta({ description: 'entry + credited', example: 70 }),
  }),
  progress: progressSchema,
  timeLimitSeconds: z.number().int().meta({ description: 'Active seconds a session has: always 300', example: 300 }),
  remainingSeconds: z.number().int().meta({
    description: 'Seconds left: the active time left of the 5 minutes, never past the competition\'s end, counted by the server (0 once ended). Paused time never counts',
    example: 241,
  }),
  endsAt: z.string().nullable().meta({ description: 'When the session ends at the latest if the student keeps going now (UTC): now + remainingSeconds, never past campaignEndsAt; paused, campaignEndsAt. null once ended', example: '2026-12-14T10:07:11.000Z' }),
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
      '`correct`, `wrong`, `step_correct`, `hint`, `solution`, `skipped` as the other flows; `time_up`: the 5 minutes of active time ran out before this action, which was not taken; ' +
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
  xp: z.number().int().meta({ description: 'Score of the student\'s best attempt (joining XP not counted)', example: 180 }),
  timeSeconds: z.number().int().meta({ description: 'Active time used up to the last finished question (paused time not counted): lower ranks higher on equal XP', example: 212 }),
  time: z.string().meta({ example: '3m 32s' }),
  league: leagueName,
  me: z.boolean(),
});
export const leaderboardSchema = z.object({
  campaignId: z.number().int(),
  name: z.string(),
  state: z.enum(['live', 'ended']),
  finalized: z.boolean().meta({ description: 'Ranks are final (the competition ended and its results are built)' }),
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
