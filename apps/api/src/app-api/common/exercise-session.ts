import { formatTime } from './question-plan';

/**
 * What the three exercise flows (Lesson, Puzzle Mix, Training Arena) answer the same way: the session's common
 * fields, its progress and each exercise's state. Each flow adds only what is its own (lessonId or unitId, Shadow,
 * the 5-minute clock...). Schemas: exercise-session.schemas.ts.
 */

/** Exercise states that finish an exercise (`revealed`: a Lesson memory card). */
export const FINISHED_STATES = new Set(['correct', 'solution', 'skipped', 'revealed']);

export interface ExerciseItem {
  exercise_id: bigint;
  position: number;
  state: string;
  attempts: number;
  retry_count: number;
  hint_used: boolean;
  xp_awarded: number;
  time_spent_seconds: number;
  /** Lesson only: false for a memory card (not graded, not in the progress). */
  gradable?: boolean;
}

export interface SessionFields {
  id: bigint;
  status: string;
  started: boolean;
  ended_reason: string | null;
  paused_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  language_id: bigint | null;
}

/** The progress of a session: graded exercises only (Lesson memory cards are left out). */
export function progressOf(items: ExerciseItem[]) {
  const graded = items.filter((i) => i.gradable !== false);
  const count = (state: string, pred: (i: ExerciseItem) => boolean = () => true) => graded.filter((i) => i.state === state && pred(i)).length;
  const answered = graded.filter((i) => FINISHED_STATES.has(i.state)).length;
  return {
    total: graded.length,
    answered,
    remaining: graded.length - answered,
    correct: count('correct'),
    correctFirstTry: count('correct', (i) => i.retry_count === 0),
    correctAfterRetry: count('correct', (i) => i.retry_count > 0),
    solutionViewed: count('solution'),
    skipped: count('skipped'),
  };
}

/** The session fields every flow answers, in the same order. `xpEarned` and the progress extras come from the flow. */
export function sessionFields(s: SessionFields, items: ExerciseItem[]) {
  const next = s.started ? [...items].sort((a, b) => a.position - b.position).find((i) => !FINISHED_STATES.has(i.state)) : undefined;
  const seconds = items.reduce((sum, i) => sum + i.time_spent_seconds, 0);
  return {
    sessionId: Number(s.id),
    status: s.status,
    endedReason: s.ended_reason,
    paused: s.started && !!s.paused_at,
    pausedAt: s.started ? (s.paused_at?.toISOString() ?? null) : null,
    startedAt: s.started_at?.toISOString() ?? null,
    completedAt: s.completed_at?.toISOString() ?? null,
    languageId: s.language_id == null ? null : Number(s.language_id),
    nextExerciseId: next ? Number(next.exercise_id) : null,
    nextPosition: next ? next.position : null,
    timeSpentSeconds: seconds,
    timeSpent: formatTime(seconds),
  };
}

/** One exercise's state, the same in every flow (action results and the exercise list). */
export function exerciseState(i: ExerciseItem, steps: unknown) {
  return {
    exerciseId: Number(i.exercise_id),
    position: i.position,
    state: i.state,
    attempts: i.attempts,
    retryCount: i.retry_count,
    hintUsed: i.hint_used,
    xpAwarded: i.xp_awarded,
    timeSpentSeconds: i.time_spent_seconds,
    steps,
  };
}
