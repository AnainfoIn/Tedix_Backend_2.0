import { exerciseExample, exerciseListExample, progressExample, sessionFieldsExample, shadowClaimExample } from '../common/exercise-session.examples';

/** Swagger examples of Training Arena (checked against the schemas in exercise-session.examples.spec.ts). */

const shadow = (o: Record<string, boolean> = {}) => ({ earned: false, unlocked: false, canClaim: false, unitUnlocked: false, ...o });
const progress = (o: Record<string, number> = {}) => ({ ...progressExample({ total: 15, remaining: 14, ...o }), stillPossible: true });
export const trainingSession = (o: Record<string, unknown> = {}) => ({
  ...sessionFieldsExample({ sessionId: 3001 }),
  unitId: 7,
  xpEarned: 30,
  targetCorrect: 10,
  progress: progress(),
  timeLimitSeconds: 300,
  remainingSeconds: 279,
  xp: { entry: 20, answers: 10, total: 30 },
  shadow: shadow(),
  ...o,
});
const exercises = exerciseListExample({ lessonId: 41 });
const pool = { availability: 'AVAILABLE', available: true, challengeExercises: 9, fillTemplates: 3, fillFrom: 'challenge' };
const availability = { unitId: 7, ...pool };

export const TRAINING_EXAMPLES = {
  units: {
    main: { id: 5, name: 'Mathematics' },
    exerciseCount: 15,
    units: [
      { id: 7, name: 'Numbers', position: 1, ...pool, shadowUnlocked: false, completedRuns: 1, activeSessionId: 3001 },
      { id: 8, name: 'Geometry', position: 2, availability: 'CHALLENGE_EXERCISES_NOT_AVAILABLE', available: false, challengeExercises: 0, fillTemplates: 0, fillFrom: null, shadowUnlocked: false, completedRuns: 0, activeSessionId: null },
    ],
  },
  start: { availability, session: trainingSession({ resumed: true }), exercises },
  view: { session: trainingSession(), exercises },
  answer: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 14, position: 2 }),
    xpAwarded: 10,
    xpCredited: 10,
    goals: null,
    session: trainingSession({
      nextExerciseId: 815,
      nextPosition: 3,
      timeSpentSeconds: 35,
      timeSpent: '0m 35s',
      remainingSeconds: 265,
      xpEarned: 40,
      xp: { entry: 20, answers: 20, total: 40 },
      progress: progress({ answered: 2, remaining: 13, correct: 2, correctFirstTry: 2 }),
    }),
  },
  timeUp: {
    result: 'time_up',
    exercise: exerciseExample({ position: 9, timeSpentSeconds: 41 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: trainingSession({
      status: 'timeout',
      endedReason: 'time_limit',
      completedAt: '2026-12-09T10:09:12.000Z',
      nextExerciseId: null,
      nextPosition: null,
      timeSpentSeconds: 300,
      timeSpent: '5m 0s',
      remainingSeconds: 0,
      xpEarned: 90,
      xp: { entry: 20, answers: 70, total: 90 },
      progress: progress({ answered: 8, remaining: 7, correct: 7, correctFirstTry: 7, skipped: 1 }),
    }),
  },
  hint: {
    result: 'hint',
    exercise: exerciseExample({ state: 'retrying', attempts: 1, retryCount: 1, hintUsed: true, timeSpentSeconds: 18, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    hint: 'A prime has exactly two divisors.',
    session: trainingSession({ timeSpentSeconds: 39, timeSpent: '0m 39s', remainingSeconds: 261 }),
  },
  solution: {
    result: 'solution',
    exercise: exerciseExample({ state: 'solution', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    solution: '7 has no divisor but 1 and itself.',
    correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] },
    session: trainingSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', remainingSeconds: 254, progress: progress({ answered: 2, remaining: 13, solutionViewed: 1 }) }),
  },
  skip: {
    result: 'skipped',
    exercise: exerciseExample({ state: 'skipped', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: trainingSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', remainingSeconds: 254, progress: progress({ answered: 2, remaining: 13, skipped: 1 }) }),
  },
  pause: trainingSession({ paused: true, pausedAt: '2026-12-09T10:04:05.000Z' }),
  exit: trainingSession({ status: 'exited', endedReason: 'exited', completedAt: '2026-12-09T10:05:40.000Z', nextExerciseId: null, nextPosition: null, remainingSeconds: 0 }),
  shadow: { ...shadowClaimExample },
};
