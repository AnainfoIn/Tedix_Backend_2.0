import { z } from 'zod';
import { ANSWER_SCHEMAS } from '../lesson/grading';

/**
 * Request and response schemas shared by the three exercise flows (Lesson, Puzzle Mix, Training Arena):
 * the same names and shapes wherever the flows do the same thing (exercise-session.ts builds the values).
 * Each flow's schemas file extends these with what is its own.
 */

// ---------------------------------------------------------------- requests

const id = (name: string) => z.coerce.number({ error: `${name} must be a number` }).int().positive(`${name} must be a number`);
export const idParam = id;
export const sessionParam = z.object({ sessionId: id('sessionId') });
export const exerciseParam = sessionParam.extend({ exerciseId: id('exerciseId') });

const requestId = z.uuid('requestId must be a UUID').meta({
  description: 'A new UUID per tap. Send the same one again when retrying after a network error: the first result comes back and nothing happens twice.',
  example: '3f1c6a8e-2b4d-4c1a-9e7f-5d2a1b0c9e84',
});
const timeSpentSeconds = z
  .number()
  .int()
  .min(0)
  .max(86_400)
  .optional()
  .meta({ description: 'Not used: the server counts the time from its own clock. Accepted (and ignored) for older app builds.', deprecated: true });

export const startSchema = z.object({
  restart: z.boolean().optional().default(false).meta({ description: 'true: end the open session of this lesson (unit) and start a new one' }),
});
/** Lesson memory cards (`content.type.kind` memory, not graded): answering turns the card over. */
const revealAnswer = z.object({ reveal: z.literal(true) }).meta({ description: 'Memory card (Lesson only): turn the card over; not graded, 0 XP', example: { reveal: true } });
export const answerSchema = z.object({
  requestId,
  answer: z.union([...Object.values(ANSWER_SCHEMAS), revealAnswer] as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]).meta({
    description:
      'The user\'s answer, in the form of the exercise kind (`content.type.kind`); a Lesson memory card: `{ reveal: true }`. Option keys are the opaque `key` values of `content` ' +
      '(they differ per session and say nothing about the answer); any other key is refused with 422.',
    example: { optionKeys: ['kR4tVb8QmZ2'] },
  }),
  timeSpentSeconds,
});
export const actionSchema = z.object({ requestId, timeSpentSeconds });

// ---------------------------------------------------------------- responses (documentation)

export const SESSION_STATUSES = ['started', 'completed', 'timeout', 'exited'] as const;

export const progressSchema = z.object({
  total: z.number().int().meta({ description: 'Graded exercises in the session (Lesson memory cards left out)', example: 10 }),
  answered: z.number().int().meta({ description: 'Exercises finished: correct, Solution or Skip', example: 4 }),
  remaining: z.number().int().meta({ example: 6 }),
  correct: z.number().int().meta({ description: 'Exercises answered correctly (after retries included), each once', example: 3 }),
  correctFirstTry: z.number().int().meta({ example: 2 }),
  correctAfterRetry: z.number().int().meta({ example: 1 }),
  solutionViewed: z.number().int().meta({ example: 1 }),
  skipped: z.number().int().meta({ example: 0 }),
});

/** The fields every flow's session has, in this order; a flow adds its scope id and its own fields. */
export const sessionFields = {
  sessionId: z.number().int().meta({ description: 'The session id used in the URLs', example: 1001 }),
  status: z.enum(SESSION_STATUSES).meta({ description: 'Rails status. `timeout`: Training Arena only (its 5 minutes used up)' }),
  endedReason: z.string().nullable().meta({ description: 'Why it ended (see each flow); null while started', example: null }),
  paused: z.boolean().meta({ description: 'Started and paused (app in the background, or the screen left): call start to continue', example: false }),
  pausedAt: z.string().nullable().meta({ example: null }),
  resumed: z.boolean().optional().meta({ description: 'Start only: true when the open session was continued' }),
  startedAt: z.string().nullable().meta({ example: '2026-12-09T10:02:11.000Z' }),
  completedAt: z.string().nullable().meta({ description: 'When it ended (completed or not)', example: null }),
  languageId: z.number().int().nullable().meta({ description: 'Fixed for the whole session', example: 1 }),
  nextExerciseId: z.number().int().nullable().meta({
    description: 'Where to continue: the first exercise not finished; null once ended. A Template can come back later with other values: the id always means the current exercise',
    example: 812,
  }),
  nextPosition: z.number().int().nullable().meta({ description: 'Position of that exercise', example: 5 }),
  xpEarned: z.number().int().meta({ description: 'Base XP of this session (before a Shield multiplies it)', example: 25 }),
  timeSpentSeconds: z.number().int().meta({ description: 'Active time on the exercises, counted by the server (paused time and Lesson theory/video not counted)', example: 192 }),
  timeSpent: z.string().meta({ description: 'The same, formatted as Rails total_time_spent', example: '3m 12s' }),
};

const steps = z
  .object({
    matchedPairs: z.array(z.array(z.string())).optional().meta({ description: 'Tap and Pair: the card keys of each pair already matched', example: [['kW2eR9tY4uI', 'kO6pA1sD3fG']] }),
    targetFound: z.string().optional().meta({ description: 'Find the Mistake: the key of the part found as the mistake', example: 'kJ8kL2zX5cV' }),
  })
  .nullable()
  .meta({ description: 'Tap and Pair, Find the Mistake: steps already right', example: null });

export const exerciseStateSchema = z.object({
  exerciseId: z.number().int().meta({ description: 'Used in the URLs. A Template can appear more than once (other values each time): `position` tells them apart', example: 812 }),
  position: z.number().int().meta({ description: 'Order in the session', example: 5 }),
  state: z.enum(['pending', 'retrying', 'correct', 'solution', 'skipped', 'revealed']).meta({ description: '`revealed`: a Lesson memory card', example: 'correct' }),
  attempts: z.number().int().meta({ example: 1 }),
  retryCount: z.number().int().meta({ description: 'Wrong answers so far (counted by the server)', example: 0 }),
  hintUsed: z.boolean().meta({ example: false }),
  xpAwarded: z.number().int().meta({ example: 10 }),
  timeSpentSeconds: z.number().int().meta({ description: 'Active seconds on this exercise (all retries), counted by the server', example: 21 }),
  steps,
});

export const exerciseViewSchema = exerciseStateSchema.extend({
  microLessonId: z.number().int().meta({ example: 77 }),
  template: z.boolean().meta({ description: 'true: a Template exercise, with values drawn for this session', example: false }),
  gradable: z.boolean().meta({ description: 'false: a Lesson memory card (answer `{ reveal: true }`, no XP); always true in Puzzle Mix and Training Arena', example: true }),
  content: z.record(z.string(), z.unknown()).meta({
    description:
      'What to show, by `type.kind`: choice `options`, `selectMode`; blanks `statement`, `tiles`; match `left`, `right`; pairs `cards`; mistake `parts`, `followUp`; ' +
      'memory `front`; value `terms` / `shapes` / `rows` (hidden cells have value null); numberLine `line` (`min`, `max`: whole numbers, a tick each) and `points` (`label`, `position`: where to draw its marker on the line, null when not set). ' +
      'Never correct answers, hints or solutions; a Number Line `position` is the value the student reads, so draw it and never write it.',
    example: { exerciseId: 812, type: { code: 2, name: 'true_false', kind: 'choice' }, question: 'Is 7 a prime number?', instruction: null, selectMode: 'single', options: [{ key: 'kR4tVb8QmZ2', text: 'True' }, { key: 'kT7yU1iO3pA', text: 'False' }] },
  }),
  result: z
    .object({
      finalAnswer: z.unknown().meta({ description: 'The answer that finished the exercise, in the answer form with the keys of `content`' }),
      correct: z.boolean().nullable(),
      solution: z.string().nullable(),
      correctAnswer: z.unknown().meta({ description: 'In the answer form, with the keys of `content`' }),
    })
    .optional()
    .meta({ description: 'Only for finished exercises' }),
});

/**
 * Every flow: what completing the session did to the student's streak and daily goal (see App - Streak). Only in the answer
 * that completes the session; null in every other answer (and if the check could not run: the session is still completed).
 */
export const completionGoalsSchema = z
  .object({
    currentStreak: z.number().int().meta({ description: 'The streak after this completion (days in a row)', example: 3 }),
    streakExtended: z.boolean().meta({ description: 'This was the first session completed today: the streak started or went up by one now', example: true }),
    dailyGoalXp: z.number().int().meta({ description: 'Daily goal XP given now (Lessons only; once a day), else 0', example: 10 }),
    streakGoalXp: z.number().int().meta({ description: 'Streak goal XP given now (once per streak), else 0', example: 0 }),
  })
  .nullable()
  .meta({ description: 'Only in the answer that completes the session (show streak progress and goal XP on the result screen); null otherwise' });

export const actionResultFields = {
  result: z.enum(['correct', 'wrong', 'step_correct', 'hint', 'solution', 'skipped', 'revealed', 'time_up']).meta({
    description:
      '`correct` (finished, XP awarded), `wrong` (show Retry), `step_correct` (Tap and Pair, Find the Mistake: keep going), `hint`, `solution`, `skipped`; ' +
      '`revealed`: a Lesson memory card answered with `{ reveal: true }`; `time_up`: Training Arena, the 5 minutes ran out before this action, which was not taken',
    example: 'correct',
  }),
  exercise: exerciseStateSchema,
  xpAwarded: z.number().int().meta({ description: '10 correct first time, 5 correct after a wrong answer (with or without Hint), else 0', example: 10 }),
  xpCredited: z.number().int().meta({ description: 'XP added to the account (multiplied while a Shield is active)', example: 10 }),
  goals: completionGoalsSchema,
  hint: z.string().optional().meta({ description: 'Hint only' }),
  solution: z.string().optional().meta({ description: 'Solution only' }),
  correctAnswer: z.unknown().optional().meta({ description: 'Solution only: the correct answer in the answer form, with the keys of `content`' }),
};

/** Puzzle Mix and Training Arena: the Shadow of a completed session. */
export const shadowStateFields = {
  earned: z.boolean().meta({ description: 'Completed with at least targetCorrect correct answers', example: true }),
  unlocked: z.boolean().meta({ description: 'This session gave the Shadow (or its 50 XP)', example: false }),
  canClaim: z.boolean().meta({ description: 'Earned and the Shadow of the lesson (unit) not earned before: POST .../shadow', example: true }),
};

export const shadowSchema = z.object({
  reward: z.enum(['shadow', 'xp']).meta({ description: 'xp: every Shadow is already unlocked, so 50 XP instead (as Rails)', example: 'shadow' }),
  xpAwarded: z.number().int().meta({ example: 0 }),
  totalXp: z.number().int().nullable().meta({ description: 'reward xp: the account total after the 50 XP', example: null }),
  shadow: z
    .object({
      id: z.number().int(),
      name: z.string(),
      tagline: z.string(),
      content: z.string(),
      shadowCategoryId: z.number().int(),
      shadowCategoryName: z.string().nullable(),
      imageUrl: z.string().nullable(),
    })
    .nullable()
    .meta({ example: { id: 301, name: 'Bolt', tagline: 'Quick as lightning', content: 'Bolt never stops.', shadowCategoryId: 9, shadowCategoryName: 'Speed', imageUrl: null } }),
});
