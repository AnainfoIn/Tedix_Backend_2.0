import { exerciseExample, exerciseListExample, progressExample, sessionFieldsExample, shadowClaimExample } from '../common/exercise-session.examples';

/** Swagger examples of Puzzle Mix (checked against the schemas in exercise-session.examples.spec.ts). */

const shadow = (o: Record<string, boolean> = {}) => ({
  earned: false,
  unlocked: false,
  canClaim: false,
  lessonUnlocked: false,
  blockedReason: null as string | null,
  lessonsUsedToday: [] as number[],
  availableAt: null as string | null,
  ...o,
});
const lesson = (lessonId: number, name: string, planned: number, answered: number, correct: number) => ({ lessonId, name, planned, answered, correct });
const exercises = exerciseListExample({ lessonId: 42 });
const progress = (o: Record<string, number> = {}) => ({ ...progressExample(o), stillPossible: true });
export const puzzleSession = (o: Record<string, unknown> = {}) => ({
  ...sessionFieldsExample({ sessionId: 2001 }),
  lessonId: 42,
  lessonIds: [42],
  lessons: [lesson(42, 'Prime numbers', 10, 1, 1)],
  xpEarned: 10,
  targetCorrect: 5,
  progress: progress(),
  shadow: shadow(),
  ...o,
});
const pool = { availability: 'AVAILABLE', available: true, challengeExercises: 6, fillTemplates: 2, fillFrom: 'challenge' };
const poolOnly = { challengeExercises: 6, fillTemplates: 2, fillFrom: 'challenge' };
const availability = { lessonId: 42, ...pool, lessons: [{ lessonId: 42, planned: 10, ...poolOnly }] };
/** Three lessons: 42 has only 2 Regular exercises, so the others take the rest of its share (2, 4, 4). */
const mixAvailability = {
  lessonId: 42,
  availability: 'AVAILABLE',
  available: true,
  challengeExercises: 16,
  fillTemplates: 1,
  fillFrom: 'challenge',
  lessons: [
    { lessonId: 42, planned: 2, challengeExercises: 2, fillTemplates: 0, fillFrom: null },
    { lessonId: 43, planned: 4, challengeExercises: 12, fillTemplates: 0, fillFrom: null },
    { lessonId: 44, planned: 4, challengeExercises: 2, fillTemplates: 1, fillFrom: 'challenge' },
  ],
};
const completed = puzzleSession({
  status: 'completed',
  endedReason: 'completed',
  completedAt: '2026-12-09T10:09:30.000Z',
  nextExerciseId: null,
  nextPosition: null,
  timeSpentSeconds: 170,
  timeSpent: '2m 50s',
  xpEarned: 50,
  lessons: [lesson(42, 'Prime numbers', 10, 5, 5)],
  progress: progress({ answered: 5, remaining: 5, correct: 5, correctFirstTry: 5 }),
  shadow: shadow({ earned: true, canClaim: true }),
});

export const PUZZLE_EXAMPLES = {
  lessons: {
    unit: { id: 7, name: 'Numbers' },
    exerciseCount: 10,
    maxLessons: 5,
    lessons: [
      { id: 42, name: 'Prime numbers', position: 1, ...pool, selectable: true, shadowUnlocked: true, shadowUsedToday: true, shadowAvailableAt: '2026-12-09T22:00:00.000Z', completedRuns: 1, activeSessionId: 2001 },
      { id: 43, name: 'Fractions', position: 2, availability: 'NOT_ENOUGH_EXERCISES', available: false, challengeExercises: 4, fillTemplates: 0, fillFrom: null, selectable: true, shadowUnlocked: false, shadowUsedToday: false, shadowAvailableAt: null, completedRuns: 0, activeSessionId: null },
    ],
    activeSessions: [{ sessionId: 2002, lessonIds: [42, 43] }, { sessionId: 2001, lessonIds: [42] }],
  },
  start: { availability, session: puzzleSession({ resumed: false }), exercises },
  startMix: {
    availability: mixAvailability,
    session: puzzleSession({
      resumed: false,
      lessonIds: [42, 43, 44],
      lessons: [lesson(42, 'Prime numbers', 2, 1, 1), lesson(43, 'Fractions', 4, 0, 0), lesson(44, 'Percentages', 4, 0, 0)],
    }),
    exercises: [exercises[0], { ...exercises[1], lessonId: 43 }],
  },
  view: { session: puzzleSession(), exercises },
  answer: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 14, position: 5 }),
    xpAwarded: 10,
    xpCredited: 10,
    goals: null,
    session: completed,
  },
  hint: {
    result: 'hint',
    exercise: exerciseExample({ state: 'retrying', attempts: 1, retryCount: 1, hintUsed: true, timeSpentSeconds: 18, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    hint: 'A prime has exactly two divisors.',
    session: puzzleSession({ timeSpentSeconds: 39, timeSpent: '0m 39s' }),
  },
  solution: {
    result: 'solution',
    exercise: exerciseExample({ state: 'solution', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    solution: '7 has no divisor but 1 and itself.',
    correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] },
    session: puzzleSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', progress: progress({ answered: 2, remaining: 8, solutionViewed: 1 }) }),
  },
  skip: {
    result: 'skipped',
    exercise: exerciseExample({ state: 'skipped', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: puzzleSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', progress: progress({ answered: 2, remaining: 8, skipped: 1 }) }),
  },
  pause: puzzleSession({ paused: true, pausedAt: '2026-12-09T10:04:05.000Z' }),
  exit: puzzleSession({ status: 'exited', endedReason: 'exited', completedAt: '2026-12-09T10:05:40.000Z', nextExerciseId: null, nextPosition: null }),
  shadow: shadowClaimExample,
};
