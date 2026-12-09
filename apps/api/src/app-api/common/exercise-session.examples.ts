/**
 * Swagger response examples shared by the three exercise flows: one exercise as it is shown and as an action
 * answers it, and the common session fields. Each flow's examples add their own fields
 * (exercise-session.examples.spec.ts checks every example against its schema).
 */

export const contentExample = {
  exerciseId: 812,
  type: { code: 2, name: 'true_false', kind: 'choice' },
  question: 'Is 7 a prime number?',
  instruction: null,
  selectMode: 'single',
  options: [
    { key: 'kR4tVb8QmZ2', text: 'True' },
    { key: 'kT7yU1iO3pA', text: 'False' },
  ],
};

/** An exercise's state (action results). */
export const exerciseExample = (o: Record<string, unknown> = {}) => ({
  exerciseId: 812,
  position: 5,
  state: 'pending',
  attempts: 0,
  retryCount: 0,
  hintUsed: false,
  xpAwarded: 0,
  timeSpentSeconds: 0,
  steps: null,
  ...o,
});

/** An exercise as the session lists it; `finished` adds its result. */
export const exerciseViewExample = (o: Record<string, unknown> = {}, finished = false) => ({
  ...exerciseExample(o),
  microLessonId: 77,
  template: false,
  gradable: true,
  content: { ...contentExample, exerciseId: (o.exerciseId as number) ?? 812 },
  ...(finished
    ? { result: { finalAnswer: { optionKeys: ['kR4tVb8QmZ2'] }, correct: true, solution: '7 has no divisor but 1 and itself.', correctAnswer: { optionKeys: ['kR4tVb8QmZ2'] } } }
    : {}),
});

/** Two exercises: the first finished (correct first try, 21 s), the second current. */
export const exerciseListExample = (extra: Record<string, unknown> = {}) => [
  exerciseViewExample({ exerciseId: 790, position: 1, state: 'correct', attempts: 1, xpAwarded: 10, timeSpentSeconds: 21, ...extra }, true),
  exerciseViewExample({ exerciseId: 812, position: 2, ...extra }),
];

export const progressExample = (o: Record<string, number> = {}) => ({
  total: 10,
  answered: 1,
  remaining: 9,
  correct: 1,
  correctFirstTry: 1,
  correctAfterRetry: 0,
  solutionViewed: 0,
  skipped: 0,
  ...o,
});

/** The common session fields of a session in progress (2nd exercise current, 21 s spent). */
export const sessionFieldsExample = (o: Record<string, unknown> = {}) => ({
  sessionId: 1001,
  status: 'started',
  endedReason: null,
  paused: false,
  pausedAt: null,
  startedAt: '2026-12-09T10:02:11.000Z',
  completedAt: null,
  languageId: 1,
  nextExerciseId: 812,
  nextPosition: 2,
  timeSpentSeconds: 21,
  timeSpent: '0m 21s',
  ...o,
});

export const shadowClaimExample = {
  reward: 'shadow',
  xpAwarded: 0,
  totalXp: null,
  shadow: { id: 301, name: 'Bolt', tagline: 'Quick as lightning', content: 'Bolt never stops.', shadowCategoryId: 9, shadowCategoryName: 'Speed', imageUrl: null },
};
