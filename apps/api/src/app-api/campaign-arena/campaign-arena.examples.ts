import { leagueOf } from './campaign-arena.rules';
import { exerciseExample, exerciseListExample, progressExample, sessionFieldsExample } from '../common/exercise-session.examples';

/** Swagger examples of Periodic Arena and Special Arena (checked against the schemas in exercise-session.examples.spec.ts). */

export const arenaSession = (o: Record<string, unknown> = {}) => ({
  ...sessionFieldsExample({ sessionId: 9001 }),
  campaignId: 21,
  campaignName: 'December Math Arena',
  attemptNumber: 1,
  attemptsLeft: 2,
  score: 10,
  bestScore: 10,
  league: null,
  xpEarned: 60,
  xp: { entry: 50, answers: 10, credited: 10, total: 60 },
  progress: progressExample({ total: 20, remaining: 19 }),
  timeLimitSeconds: 300,
  remainingSeconds: 279,
  endsAt: '2026-12-14T10:07:11.000Z',
  campaignEndsAt: '2026-12-20T18:29:00.000Z',
  ...o,
});
const exercises = exerciseListExample({ lessonId: 41 });
const league = (score: number) => ({ ...leagueOf(score, 20), official: false });
const ended = (endedReason: string, status: string, o: Record<string, unknown> = {}) =>
  arenaSession({ league: league(Number(o.score ?? 10)), status, endedReason, completedAt: '2026-12-14T10:07:11.000Z', nextExerciseId: null, nextPosition: null, remainingSeconds: 0, ...o });
const access = {
  canEnter: true,
  reason: 'FREE_ENTRY',
  subscription: { active: false, paid: false, learning: false, learningProgress: { xp: 640, xpNeeded: 1000, shadows: 3, shadowsNeeded: 0 } },
  freeEntries: { limit: 3, used: 1, left: 2 },
  usesFreeEntry: true,
  profile: { complete: true, missing: [] },
};
export const sponsorExample = {
  id: 3,
  name: 'Acme Books',
  typeOfSponsor: 'Corporate',
  message: 'Read more, learn more',
  messageDescription: null,
  ctaLink: 'https://example.com',
  bannerUrl: 'https://cdn.example.com/banners/acme.png',
  transparentBackground: false,
  countryId: 1,
  cityId: null,
  contractEndsOn: '2027-03-31',
  placements: { puzzle_mix: false, weekly_challenge: false, training_arena: false, periodic_arena: true, special_arena: false, global: false, selected_page: false, general_logo: true, dedicated_logo: false, notification: false },
};

const liveCampaign = {
  id: 21, name: 'December Math Arena', state: 'live', fromDate: '2026-12-10T00:00:00.000Z', toDate: '2026-12-20T18:29:00.000Z', startsInSeconds: 0,
  windowRemainingSeconds: 518400, questionCount: 20, timeLimitSeconds: 300, sponsors: [sponsorExample],
};
const attempt1 = {
  sessionId: 9001, attemptNumber: 1, status: 'completed', endedReason: 'completed', completed: true, score: 140, timeSeconds: 251,
  startedAt: '2026-12-14T10:02:11.000Z', completedAt: '2026-12-14T10:06:22.000Z',
};
const attempt2 = {
  sessionId: 9044, attemptNumber: 2, status: 'timeout', endedReason: 'time_limit', completed: false, score: 120, timeSeconds: 288,
  startedAt: '2026-12-14T11:00:00.000Z', completedAt: '2026-12-14T11:05:00.000Z',
};
const best1 = { sessionId: 9001, attemptNumber: 1, score: 140, timeSeconds: 251 };
const notPlayed = {
  attempts: { max: 3, used: 0, left: 3, next: 1, nextSeconds: 300, list: [] }, attempt: null, bestAttempt: null, league: null, resultStatus: 'NONE', result: null, canStart: true, canResume: false,
};
const played = {
  ...liveCampaign,
  attempts: { max: 3, used: 2, left: 1, next: 3, nextSeconds: 300, list: [{ ...attempt1, best: true }, { ...attempt2, best: false }] },
  attempt: attempt2, bestAttempt: best1, league: { name: 'ELITE', official: false, next: 'LEGEND', pointsToNext: 20 }, resultStatus: 'PROVISIONAL', result: null, canStart: true, canResume: false,
};
const upcoming = {
  id: 22, name: 'New Year Arena', state: 'upcoming', fromDate: '2027-01-01T00:00:00.000Z', toDate: '2027-01-07T18:29:00.000Z', startsInSeconds: 1641600,
  windowRemainingSeconds: 2246400, questionCount: 20, timeLimitSeconds: 300, sponsors: [], ...notPlayed, attempts: { ...notPlayed.attempts, nextSeconds: null }, canStart: false,
};
const gift = { prizeId: 'periodic-55', rewardType: 'XP_RANKING', type: 'PHYSICAL', name: 'Wireless headphones', imageUrl: 'https://cdn.example.com/gifts/headphones.png', xpAmount: null, status: 'pending', canClaim: true, trackingNumber: null };
const closed = {
  ...liveCampaign, id: 18, name: 'November Arena', state: 'ended', fromDate: '2026-11-20T00:00:00.000Z', toDate: '2026-11-30T18:29:00.000Z', windowRemainingSeconds: 0, sponsors: [],
  attempts: { max: 3, used: 2, left: 0, next: null, nextSeconds: null, list: [{ ...attempt1, best: true }, { ...attempt2, best: false }] },
  attempt: attempt2, bestAttempt: best1, league: { name: 'ELITE', official: true, next: null, pointsToNext: null }, resultStatus: 'FINAL',
  result: { rank: 4, participants: 42, league: 'ELITE', score: 140, timeSeconds: 251, attemptsUsed: 2, bestAttemptNumber: 1, prize: gift },
  canStart: false, canResume: false,
};

export const ARENA_EXAMPLES = {
  access,
  list: {
    serverTime: '2026-12-14T12:00:00.000Z',
    access,
    featuredCampaignId: 21,
    sections: { liveNotAttempted: [{ ...liveCampaign, id: 23, name: 'Algebra Arena', ...notPlayed }], liveAttempted: [played], upcoming: [upcoming], closed: [closed] },
    closedTotal: 7,
    campaigns: [played, { ...liveCampaign, id: 23, name: 'Algebra Arena', ...notPlayed }, upcoming],
  },
  campaign: played,
  results: { results: [closed], page: 1, perPage: 10, total: 7 },
  claimed: { ...closed, result: { ...closed.result, prize: { ...gift, status: 'claimed', canClaim: false } } },
  start: { availability: { campaignId: 21, availability: 'AVAILABLE', available: true }, session: arenaSession({ resumed: false, score: 0, bestScore: 0, xpEarned: 50, xp: { entry: 50, answers: 0, credited: 0, total: 50 } }), exercises },
  view: { session: arenaSession(), exercises },
  answer: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 9, position: 2 }),
    xpAwarded: 10,
    xpCredited: 10,
    goals: null,
    session: arenaSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 21, timeSpent: '0m 21s', remainingSeconds: 268, score: 20, bestScore: 20, xpEarned: 70, xp: { entry: 50, answers: 20, credited: 20, total: 70 }, progress: progressExample({ total: 20, answered: 2, remaining: 18, correct: 2, correctFirstTry: 2 }) }),
  },
  completed: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 8, position: 20 }),
    xpAwarded: 10,
    xpCredited: 10,
    goals: null,
    session: ended('completed', 'completed', { timeSpentSeconds: 251, timeSpent: '4m 11s', score: 180, bestScore: 180, xpEarned: 230, xp: { entry: 50, answers: 180, credited: 180, total: 230 }, progress: progressExample({ total: 20, answered: 20, remaining: 0, correct: 18, correctFirstTry: 17, correctAfterRetry: 1, skipped: 2 }) }),
  },
  timeUp: {
    result: 'time_up',
    exercise: exerciseExample({ position: 16, timeSpentSeconds: 12 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: ended('time_limit', 'timeout', { timeSpentSeconds: 300, timeSpent: '5m 0s', score: 150, bestScore: 150, xpEarned: 200, xp: { entry: 50, answers: 150, credited: 150, total: 200 }, progress: progressExample({ total: 20, answered: 15, remaining: 5, correct: 15, correctFirstTry: 15 }) }),
  },
  campaignEnded: {
    result: 'campaign_ended',
    exercise: exerciseExample({ position: 4, timeSpentSeconds: 5 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: ended('campaign_closed', 'timeout', { timeSpentSeconds: 52, timeSpent: '0m 52s', score: 30, bestScore: 30, xpEarned: 80, xp: { entry: 50, answers: 30, credited: 30, total: 80 }, progress: progressExample({ total: 20, answered: 3, remaining: 17, correct: 3, correctFirstTry: 3 }) }),
  },
  hint: {
    result: 'hint',
    exercise: exerciseExample({ state: 'retrying', attempts: 1, retryCount: 1, hintUsed: true, timeSpentSeconds: 18, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    hint: 'A prime has exactly two divisors.',
    session: arenaSession({ timeSpentSeconds: 30, timeSpent: '0m 30s', remainingSeconds: 270 }),
  },
  solution: {
    result: 'solution',
    exercise: exerciseExample({ state: 'solution', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    solution: '7 has no divisor but 1 and itself.',
    correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] },
    session: arenaSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 37, timeSpent: '0m 37s', remainingSeconds: 263, progress: progressExample({ total: 20, answered: 2, remaining: 18, correct: 1, correctFirstTry: 1, solutionViewed: 1 }) }),
  },
  skip: {
    result: 'skipped',
    exercise: exerciseExample({ state: 'skipped', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: arenaSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 37, timeSpent: '0m 37s', remainingSeconds: 263, progress: progressExample({ total: 20, answered: 2, remaining: 18, correct: 1, correctFirstTry: 1, skipped: 1 }) }),
  },
  pause: arenaSession({ paused: true, pausedAt: '2026-12-14T10:04:05.000Z', remainingSeconds: 186 }),
  exit: ended('exited', 'exited'),
  leaderboard: {
    campaignId: 21,
    name: 'December Math Arena',
    state: 'live',
    finalized: false,
    participants: 2,
    entries: [
      { rank: 1, accountId: 501, userName: 'mira', displayName: 'Mira P', xp: 180, timeSeconds: 212, time: '3m 32s', league: 'LEGEND', me: false },
      { rank: 2, accountId: 777, userName: 'arun', displayName: 'Arun K', xp: 150, timeSeconds: 260, time: '4m 20s', league: 'ELITE', me: true },
    ],
    me: { rank: 2, accountId: 777, userName: 'arun', displayName: 'Arun K', xp: 150, timeSeconds: 260, time: '4m 20s', league: 'ELITE', me: true },
  },
  sponsors: { sponsors: [sponsorExample] },
};
