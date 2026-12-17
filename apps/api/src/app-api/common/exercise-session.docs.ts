import { ErrorCode } from './app-error';

/**
 * Swagger wording shared by the three exercise flows (Lesson, Puzzle Mix, Training Arena), so a route that does the
 * same thing is described the same way in each. A flow appends its own sentence where it differs.
 */
type E = [number, ErrorCode, string];

export const EXERCISE_ERRORS = {
  notFound: [404, 'NOT_FOUND', 'No such session for this user, or the exercise is not in it'] as E,
  closed: [409, 'SESSION_CLOSED', 'The session is completed or ended'] as E,
  paused: [409, 'SESSION_PAUSED', 'The session is paused: call start (the student opened it again), then retry the same requestId'] as E,
  exerciseClosed: [409, 'EXERCISE_CLOSED', 'The exercise is already finished'] as E,
  notCurrent: [409, 'NOT_CURRENT_EXERCISE', 'Exercises are asked in order: act on `session.nextExerciseId`'] as E,
  requestIdReused: [409, 'REQUEST_ID_REUSED', 'This requestId was used for a different action'] as E,
  afterRetry: [409, 'RETRY_REQUIRED', 'Only after a wrong answer (the Retry screen)'] as E,
};

/** The errors of every exercise action (answer, hint, solution, skip). */
export const exerciseActionErrors = (notReady: E, ...flow: E[]): E[] => [
  EXERCISE_ERRORS.notFound,
  EXERCISE_ERRORS.closed,
  EXERCISE_ERRORS.paused,
  EXERCISE_ERRORS.exerciseClosed,
  ...flow,
  EXERCISE_ERRORS.requestIdReused,
  notReady,
];

const TIME = 'The time since the last call is counted to this exercise by the server clock (the app sends no seconds).';

/**
 * The common routes, named per flow (`flow`: Lesson, Puzzle Mix, Training Arena; `scope`: what is started, the
 * Lesson itself or the curriculum lesson / unit of a Puzzle Mix / Training Arena).
 */
export const EXERCISE_DOCS = {
  start: (flow: string, scope: string) => ({
    summary: `Start or resume a ${flow}`,
    description:
      `Resumes the open session of this ${scope} (\`session.resumed: true\`, HTTP 200), paused or not, however long ago, with the same frozen exercises; ` +
      `paused time is not counted (left without a pause call: 60 s of the time away at most). Otherwise starts a new session (HTTP 201) with its exercises frozen. Call it only when the student opens the ${flow}, ` +
      'never on app foreground. Continue at `session.nextExerciseId`. ',
  }),
  current: (flow: string) => ({
    summary: `The latest ${flow}`,
    description:
      `The user's latest ${flow} session of any status (in progress, completed or ended), in the same shape as GET .../{sessionId}; \`data: null\` when there is none. ` +
      'Kept for a Home screen "continue where you left off"; the flow itself does not need it (every action answers the session).',
  }),
  get: (flow: string) => ({
    summary: `A ${flow} with its exercises and progress`,
    description: 'Any status: the same data as start (e.g. after an app restart); finished exercises also have their `result`.',
  }),
  pause: (flow: string) => ({
    summary: `Pause the ${flow}`,
    description:
      'Send when the app goes to the background or the student leaves the screen (Home, back, Pause button). The time since the last call is counted, ' +
      'then the clock stops (`session.paused: true`). Never an error for a paused or ended session: it answers the session as it is. ' +
      'Nothing to send on foreground; only start resumes. ',
  }),
  exit: (flow: string) => ({ summary: `Leave the ${flow} early`, description: 'Ends the session: XP already earned stays. Starting again begins a new session. ' }),
  answer: {
    summary: 'Check an answer',
    description:
      'Send every Check, wrong answers included. `result`: `correct` (finished, XP: 10 first try, 5 after a wrong answer), `wrong` (retry count +1: show Retry), ' +
      `\`step_correct\` (Tap and Pair, Find the Mistake: keep going). The answer's form depends on \`content.type.kind\`. The session ends by itself when its ` +
      `rule is met (\`session.status\` completed; see each flow below). ${TIME} `,
  },
  hint: { summary: 'Get the hint', description: `After a wrong answer. The next right answer still gives 5 XP. ${TIME}` },
  solution: { summary: 'Show the solution', description: `After a wrong answer. Finishes the exercise with 0 XP and returns the solution and the correct answer. ${TIME}` },
  skip: { summary: 'Skip the exercise', description: `After a wrong answer. Finishes the exercise with 0 XP. ${TIME}` },
};
