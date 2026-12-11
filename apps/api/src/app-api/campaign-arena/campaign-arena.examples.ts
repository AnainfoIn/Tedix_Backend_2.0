import { exerciseExample, exerciseListExample, progressExample, sessionFieldsExample } from '../common/exercise-session.examples';

/** Swagger examples of Periodic Arena and Special Arena (checked against the schemas in exercise-session.examples.spec.ts). */

export const arenaSession = (o: Record<string, unknown> = {}) => ({
  ...sessionFieldsExample({ sessionId: 9001 }),
  campaignId: 21,
  campaignName: 'December Math Arena',
  xpEarned: 60,
  xp: { entry: 50, answers: 10, total: 60 },
  progress: progressExample({ total: 20, remaining: 19 }),
  timeLimitSeconds: 300,
  remainingSeconds: 279,
  endsAt: '2026-12-14T10:07:11.000Z',
  campaignEndsAt: '2026-12-20T18:29:00.000Z',
  ...o,
});
const exercises = exerciseListExample({ lessonId: 41 });
const ended = (endedReason: string, status: string, o: Record<string, unknown> = {}) =>
  arenaSession({ status, endedReason, completedAt: '2026-12-14T10:07:11.000Z', nextExerciseId: null, nextPosition: null, remainingSeconds: 0, ...o });
const access = {
  canEnter: true,
  reason: 'FREE_ENTRY',
  subscription: { active: false, paid: false, learning: false, learningProgress: { xp: 640, xpNeeded: 1000, shadows: 3, shadowsNeeded: 5 } },
  freeEntries: { limit: 3, used: 1, left: 2 },
  usesFreeEntry: true,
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

export const ARENA_EXAMPLES = {
  access,
  list: {
    access,
    campaigns: [
      {
        id: 21, name: 'December Math Arena', state: 'live', fromDate: '2026-12-10T00:00:00.000Z', toDate: '2026-12-20T18:29:00.000Z', startsInSeconds: 0,
        windowRemainingSeconds: 518400, questionCount: 20, timeLimitSeconds: 300, sponsors: [sponsorExample], attempt: null, canStart: true, canResume: false,
      },
      {
        id: 22, name: 'New Year Arena', state: 'upcoming', fromDate: '2027-01-01T00:00:00.000Z', toDate: '2027-01-07T18:29:00.000Z', startsInSeconds: 1641600,
        windowRemainingSeconds: 2246400, questionCount: 20, timeLimitSeconds: 300, sponsors: [], attempt: null, canStart: false, canResume: false,
      },
    ],
  },
  start: { availability: { campaignId: 21, availability: 'AVAILABLE', available: true }, session: arenaSession({ resumed: false, xpEarned: 50, xp: { entry: 50, answers: 0, total: 50 } }), exercises },
  view: { session: arenaSession(), exercises },
  answer: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 9, position: 2 }),
    xpAwarded: 10,
    xpCredited: 10,
    session: arenaSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 21, timeSpent: '0m 21s', remainingSeconds: 268, xpEarned: 70, xp: { entry: 50, answers: 20, total: 70 }, progress: progressExample({ total: 20, answered: 2, remaining: 18, correct: 2, correctFirstTry: 2 }) }),
  },
  completed: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 8, position: 20 }),
    xpAwarded: 10,
    xpCredited: 10,
    session: ended('completed', 'completed', { timeSpentSeconds: 251, timeSpent: '4m 11s', xpEarned: 230, xp: { entry: 50, answers: 180, total: 230 }, progress: progressExample({ total: 20, answered: 20, remaining: 0, correct: 18, correctFirstTry: 17, correctAfterRetry: 1, skipped: 2 }) }),
  },
  timeUp: {
    result: 'time_up',
    exercise: exerciseExample({ position: 16, timeSpentSeconds: 12 }),
    xpAwarded: 0,
    xpCredited: 0,
    session: ended('time_limit', 'timeout', { timeSpentSeconds: 300, timeSpent: '5m 0s', xpEarned: 200, xp: { entry: 50, answers: 150, total: 200 }, progress: progressExample({ total: 20, answered: 15, remaining: 5, correct: 15, correctFirstTry: 15 }) }),
  },
  campaignEnded: {
    result: 'campaign_ended',
    exercise: exerciseExample({ position: 4, timeSpentSeconds: 5 }),
    xpAwarded: 0,
    xpCredited: 0,
    session: ended('campaign_closed', 'timeout', { timeSpentSeconds: 52, timeSpent: '0m 52s', xpEarned: 80, xp: { entry: 50, answers: 30, total: 80 }, progress: progressExample({ total: 20, answered: 3, remaining: 17, correct: 3, correctFirstTry: 3 }) }),
  },
  hint: {
    result: 'hint',
    exercise: exerciseExample({ state: 'retrying', attempts: 1, retryCount: 1, hintUsed: true, timeSpentSeconds: 18, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    hint: 'A prime has exactly two divisors.',
    session: arenaSession({ timeSpentSeconds: 30, timeSpent: '0m 30s', remainingSeconds: 270 }),
  },
  solution: {
    result: 'solution',
    exercise: exerciseExample({ state: 'solution', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    solution: '7 has no divisor but 1 and itself.',
    correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] },
    session: arenaSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 37, timeSpent: '0m 37s', remainingSeconds: 263, progress: progressExample({ total: 20, answered: 2, remaining: 18, correct: 1, correctFirstTry: 1, solutionViewed: 1 }) }),
  },
  skip: {
    result: 'skipped',
    exercise: exerciseExample({ state: 'skipped', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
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
      { rank: 1, accountId: 501, userName: 'mira', displayName: 'Mira P', xp: 180, timeSeconds: 212, time: '3m 32s', me: false },
      { rank: 2, accountId: 777, userName: 'arun', displayName: 'Arun K', xp: 150, timeSeconds: 260, time: '4m 20s', me: true },
    ],
    me: { rank: 2, accountId: 777, userName: 'arun', displayName: 'Arun K', xp: 150, timeSeconds: 260, time: '4m 20s', me: true },
  },
  sponsors: { sponsors: [sponsorExample] },
};
