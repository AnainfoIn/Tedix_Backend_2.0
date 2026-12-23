import { exerciseExample, exerciseListExample, exerciseViewExample, progressExample, sessionFieldsExample } from '../common/exercise-session.examples';

/** Swagger examples of the Lesson (checked against the schemas in exercise-session.examples.spec.ts). */

const progress = (o: Record<string, number> = {}, completion = 20) => ({ ...progressExample({ total: 5, remaining: 4, ...o }), completion });
export const lessonSession = (o: Record<string, unknown> = {}) => ({
  ...sessionFieldsExample(),
  lessonId: 42,
  xpEarned: 10,
  progress: progress(),
  grade: null,
  minutes: 0,
  bananaReward: null,
  ...o,
});
const completed = lessonSession({
  status: 'completed',
  endedReason: 'completed',
  completedAt: '2026-12-09T10:20:02.000Z',
  nextExerciseId: null,
  nextPosition: null,
  timeSpentSeconds: 192,
  timeSpent: '3m 12s',
  xpEarned: 90,
  progress: progress({ answered: 5, remaining: 0, correct: 5, correctFirstTry: 4, correctAfterRetry: 1 }, 100),
  grade: 8,
  minutes: 3,
  bananaReward: { id: 51 },
});

export const LESSON_EXAMPLES = {
  view: {
    session: lessonSession({ resumed: false, maxXp: 100 }),
    microLessons: [
      {
        id: 77,
        name: 'Prime numbers',
        description: null,
        type: 1,
        summaryVideoUrl: 'https://cdn.example.com/summary-77.mp4',
        summaryPdfUrl: null,
        cheatsheetPdfUrl: null,
        summaryViewed: false,
        exercises: exerciseListExample(),
      },
    ],
  },
  shown: { exerciseId: 812, timeSpentSeconds: 0 },
  answer: {
    result: 'correct',
    exercise: exerciseExample({ state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 14, position: 2 }),
    xpAwarded: 10,
    xpCredited: 10,
    goals: null,
    session: lessonSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 35, timeSpent: '0m 35s', xpEarned: 20, progress: progress({ answered: 2, remaining: 3, correct: 2, correctFirstTry: 2 }, 40) }),
  },
  answerCompletes: {
    result: 'correct',
    exercise: exerciseExample({ exerciseId: 840, state: 'correct', attempts: 2, retryCount: 1, xpAwarded: 5, timeSpentSeconds: 31, position: 5 }),
    xpAwarded: 5,
    xpCredited: 5,
    goals: { currentStreak: 3, streakExtended: true, dailyGoalXp: 10, streakGoalXp: 0 },
    session: completed,
  },
  answerMemoryCard: {
    result: 'revealed',
    exercise: exerciseExample({ exerciseId: 830, state: 'revealed', position: 3, timeSpentSeconds: 8 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    back: 'A prime number has exactly two divisors.',
    session: lessonSession({ nextExerciseId: 815, nextPosition: 4, timeSpentSeconds: 29, timeSpent: '0m 29s' }),
  },
  hint: {
    result: 'hint',
    exercise: exerciseExample({ state: 'retrying', attempts: 1, retryCount: 1, hintUsed: true, timeSpentSeconds: 18, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    hint: 'A prime has exactly two divisors.',
    session: lessonSession({ timeSpentSeconds: 39, timeSpent: '0m 39s' }),
  },
  solution: {
    result: 'solution',
    exercise: exerciseExample({ state: 'solution', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    solution: '7 has no divisor but 1 and itself.',
    correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] },
    session: lessonSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', progress: progress({ answered: 2, remaining: 3, solutionViewed: 1 }, 40) }),
  },
  skip: {
    result: 'skipped',
    exercise: exerciseExample({ state: 'skipped', attempts: 1, retryCount: 1, timeSpentSeconds: 25, position: 2 }),
    xpAwarded: 0,
    xpCredited: 0,
    goals: null,
    session: lessonSession({ nextExerciseId: 815, nextPosition: 3, timeSpentSeconds: 46, timeSpent: '0m 46s', progress: progress({ answered: 2, remaining: 3, skipped: 1 }, 40) }),
  },
  pause: lessonSession({ paused: true, pausedAt: '2026-12-09T10:14:05.000Z' }),
  exit: lessonSession({ status: 'exited', endedReason: 'exited', completedAt: '2026-12-09T10:15:40.000Z', nextExerciseId: null, nextPosition: null }),
  view_exercise: exerciseViewExample(),
};
