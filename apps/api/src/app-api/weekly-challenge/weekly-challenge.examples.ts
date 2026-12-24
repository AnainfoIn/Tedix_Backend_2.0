import { exerciseExample, exerciseListExample, progressExample, sessionFieldsExample, shadowClaimExample } from '../common/exercise-session.examples';

import { SHADOW_DISPLAY_EXAMPLE } from '../shadow-display/shadow-display.schemas';

/** Swagger examples of Weekly Challenge (checked against the schemas in exercise-session.examples.spec.ts). */

export const weeklySession = (o: Record<string, unknown> = {}) => ({
  ...sessionFieldsExample({ sessionId: 4001 }),
  challengeId: 12,
  title: 'Fractions · week of 14 Dec',
  lessonId: 41,
  xpEarned: 10,
  progress: progressExample({ total: 6, remaining: 5 }),
  timeLimitSeconds: 300,
  remainingSeconds: 279,
  endsAt: '2026-12-14T10:07:11.000Z',
  windowEndsAt: '2026-12-20T18:29:00.000Z',
  countsForProgress: false,
  ...o,
});
const exercises = exerciseListExample({ lessonId: 41 });
const progress = {
  rule: 'TWO_CONSECUTIVE_CORRECT',
  timeZone: 'Asia/Kolkata',
  challengesPerShadow: 2,
  progressToNextShadow: 1,
  recent: [
    { challengeId: 10, title: 'Fractions week', weekStartDate: '2026-12-20T18:30:00.000Z', weekEndDate: '2026-12-27T18:29:59.000Z', result: 'CORRECT' },
    { challengeId: 11, title: 'Decimals week', weekStartDate: '2026-12-27T18:30:00.000Z', weekEndDate: '2027-01-03T18:29:59.000Z', result: 'CORRECT' },
    { challengeId: 12, title: 'Ratios week', weekStartDate: '2027-01-03T18:30:00.000Z', weekEndDate: '2027-01-10T18:29:59.000Z', result: 'CORRECT' },
  ],
  shadowsEarned: 1,
  shadowsClaimed: 0,
  unclaimedShadows: 1,
  canClaim: true,
  month: '2027-01',
  completedChallenges: 1,
};
const ended = (endedReason: string, status: string, o: Record<string, unknown> = {}) =>
  weeklySession({ status, endedReason, completedAt: '2026-12-14T10:07:11.000Z', nextExerciseId: null, nextPosition: null, remainingSeconds: 0, ...o });

export const WEEKLY_EXAMPLES = {
  list: {
    challenges: [
      {
        id: 12, title: 'Fractions · week of 14 Dec', lessonId: 41, lessonName: 'Adding fractions', weekStartDate: '2026-12-14T00:00:00.000Z', weekEndDate: '2026-12-20T18:29:00.000Z',
        windowRemainingSeconds: 431000, exerciseCount: 6, timeLimitSeconds: 300, availability: 'AVAILABLE', attempt: null, canStart: true, canResume: false, shadowDisplay: SHADOW_DISPLAY_EXAMPLE,
      },
      {
        id: 13, title: 'Decimals sprint', lessonId: 44, lessonName: 'Decimals', weekStartDate: '2026-12-12T00:00:00.000Z', weekEndDate: '2026-12-18T18:29:00.000Z',
        windowRemainingSeconds: 258000, exerciseCount: 4, timeLimitSeconds: 300, availability: 'AVAILABLE',
        attempt: { sessionId: 3990, status: 'completed', endedReason: 'completed', completed: true }, canStart: false, canResume: false, shadowDisplay: null,
      },
    ],
  },
  start: { availability: { challengeId: 12, availability: 'AVAILABLE', available: true }, session: weeklySession({ resumed: false }), shadowDisplay: { ...SHADOW_DISPLAY_EXAMPLE, exerciseId: 812 }, exercises },
  view: { session: weeklySession(), shadowDisplay: { ...SHADOW_DISPLAY_EXAMPLE, exerciseId: 812 }, exercises },
  answer: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 14, position: 2 }),
    xpAwarded: 10,
    xpCredited: 10,
    goals: null,
    session: weeklySession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 35, timeSpent: '0m 35s', remainingSeconds: 265, xpEarned: 20, progress: progressExample({ total: 6, answered: 2, remaining: 4, correct: 2, correctFirstTry: 2 }) }),
  },
  completed: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 2, retryCount: 1, xpAwarded: 5, timeSpentSeconds: 30, position: 6 }),
    xpAwarded: 5,
    xpCredited: 5,
    goals: null,
    session: ended('completed', 'completed', { timeSpentSeconds: 171, timeSpent: '2m 51s', xpEarned: 45, countsForProgress: true, progress: progressExample({ total: 6, answered: 6, remaining: 0, correct: 5, correctFirstTry: 4, correctAfterRetry: 1, skipped: 1 }) }),
  },
  timeUp: {
    result: 'time_up',
    exercise: exerciseExample({ position: 5, timeSpentSeconds: 41 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: ended('time_limit', 'timeout', { timeSpentSeconds: 300, timeSpent: '5m 0s', xpEarned: 40, progress: progressExample({ total: 6, answered: 4, remaining: 2, correct: 4, correctFirstTry: 4 }) }),
  },
  challengeEnded: {
    result: 'challenge_ended',
    exercise: exerciseExample({ position: 3, timeSpentSeconds: 12 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: ended('window_ended', 'timeout', { timeSpentSeconds: 64, timeSpent: '1m 4s', xpEarned: 20, progress: progressExample({ total: 6, answered: 2, remaining: 4, correct: 2, correctFirstTry: 2 }) }),
  },
  hint: {
    result: 'hint',
    exercise: exerciseExample({ state: 'retrying', attempts: 1, retryCount: 1, hintUsed: true, timeSpentSeconds: 18, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    hint: 'A prime has exactly two divisors.',
    session: weeklySession({ timeSpentSeconds: 39, timeSpent: '0m 39s', remainingSeconds: 261 }),
  },
  solution: {
    result: 'solution',
    exercise: exerciseExample({ state: 'solution', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    solution: '7 has no divisor but 1 and itself.',
    correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] },
    session: weeklySession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', remainingSeconds: 254, progress: progressExample({ total: 6, answered: 2, remaining: 4, solutionViewed: 1 }) }),
  },
  skip: {
    result: 'skipped',
    exercise: exerciseExample({ state: 'skipped', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: weeklySession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', remainingSeconds: 254, progress: progressExample({ total: 6, answered: 2, remaining: 4, skipped: 1 }) }),
  },
  pause: weeklySession({ paused: true, pausedAt: '2026-12-14T10:04:05.000Z', remainingSeconds: 186 }),
  exit: ended('exited', 'exited'),
  progress,
  claim: { ...shadowClaimExample, progress: { ...progress, shadowsClaimed: 1, unclaimedShadows: 0, canClaim: false } },
};
