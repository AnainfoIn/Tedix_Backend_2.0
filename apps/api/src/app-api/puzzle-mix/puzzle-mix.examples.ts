import { exerciseExample, exerciseListExample, progressExample, sessionFieldsExample, shadowClaimExample } from '../common/exercise-session.examples';

/** Swagger examples of Puzzle Mix (checked against the schemas in exercise-session.examples.spec.ts). */

const shadow = (o: Record<string, boolean> = {}) => ({ earned: false, unlocked: false, canClaim: false, lessonUnlocked: false, ...o });
const progress = (o: Record<string, number> = {}) => ({ ...progressExample(o), stillPossible: true });
export const puzzleSession = (o: Record<string, unknown> = {}) => ({
  ...sessionFieldsExample({ sessionId: 2001 }),
  lessonId: 42,
  xpEarned: 10,
  targetCorrect: 5,
  progress: progress(),
  shadow: shadow(),
  ...o,
});
const pool = { availability: 'AVAILABLE', available: true, challengeExercises: 6, fillTemplates: 2, fillFrom: 'challenge' };
const availability = { lessonId: 42, ...pool };
const completed = puzzleSession({
  status: 'completed',
  endedReason: 'completed',
  completedAt: '2026-12-09T10:09:30.000Z',
  nextExerciseId: null,
  nextPosition: null,
  timeSpentSeconds: 170,
  timeSpent: '2m 50s',
  xpEarned: 50,
  progress: progress({ answered: 5, remaining: 5, correct: 5, correctFirstTry: 5 }),
  shadow: shadow({ earned: true, canClaim: true }),
});

export const PUZZLE_EXAMPLES = {
  lessons: {
    unit: { id: 7, name: 'Numbers' },
    exerciseCount: 10,
    lessons: [
      { id: 42, name: 'Prime numbers', position: 1, ...pool, shadowUnlocked: false, completedRuns: 0, activeSessionId: 2001 },
      { id: 43, name: 'Fractions', position: 2, availability: 'NOT_ENOUGH_EXERCISES', available: false, challengeExercises: 4, fillTemplates: 0, fillFrom: null, shadowUnlocked: false, completedRuns: 0, activeSessionId: null },
    ],
  },
  start: { availability, session: puzzleSession({ resumed: false }), exercises: exerciseListExample() },
  view: { session: puzzleSession(), exercises: exerciseListExample() },
  answer: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 14, position: 5 }),
    xpAwarded: 10,
    xpCredited: 10,
    session: completed,
  },
  hint: {
    result: 'hint',
    exercise: exerciseExample({ state: 'retrying', attempts: 1, retryCount: 1, hintUsed: true, timeSpentSeconds: 18, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    hint: 'A prime has exactly two divisors.',
    session: puzzleSession({ timeSpentSeconds: 39, timeSpent: '0m 39s' }),
  },
  solution: {
    result: 'solution',
    exercise: exerciseExample({ state: 'solution', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    solution: '7 has no divisor but 1 and itself.',
    correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] },
    session: puzzleSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', progress: progress({ answered: 2, remaining: 8, solutionViewed: 1 }) }),
  },
  skip: {
    result: 'skipped',
    exercise: exerciseExample({ state: 'skipped', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    session: puzzleSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', progress: progress({ answered: 2, remaining: 8, skipped: 1 }) }),
  },
  pause: puzzleSession({ paused: true, pausedAt: '2026-12-09T10:04:05.000Z' }),
  exit: puzzleSession({ status: 'exited', endedReason: 'exited', completedAt: '2026-12-09T10:05:40.000Z', nextExerciseId: null, nextPosition: null }),
  shadow: shadowClaimExample,
};
