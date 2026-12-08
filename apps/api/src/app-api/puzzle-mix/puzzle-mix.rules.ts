import { ExerciseContent, generateVariant, isGradable } from '../lesson/exercise-content';

/**
 * Puzzle Mix rules, as the Rails backend and the app had them:
 * - a run asks the questions of ONE lesson, back to back, until 5 are answered correctly (Rails
 *   PuzzleMixSession: finalized as completed at correct_count >= 5);
 * - the app took 10 questions per run (PUZZLE_QUESTION_COUNT); when all were used without 5 correct
 *   answers it closed the run with session_exit ("Incomplete").
 * So the number of questions is not fixed by the backend: here a run holds at most 10 (each exercise
 * once), and the 5 becomes "all of them" when a lesson has fewer than 5 exercises to offer.
 */
export const PUZZLE_TARGET_CORRECT = 5;
export const PUZZLE_QUESTION_COUNT = 10;
/** Rails puzzle_mix_attempts.time_taken_in_seconds is validated 0..300; more is never sent per call. */
export const MAX_SECONDS_PER_CALL = 300;

/** puzzle_mix_sessions.status, as the Rails enum. Puzzle Mix has no time limit, so 2.0 never writes timeout. */
export const PUZZLE_STATUS = { started: 0, completed: 1, timeout: 2, exited: 3 } as const;
export const PUZZLE_STATUS_NAME = ['started', 'completed', 'timeout', 'exited'] as const;
/** puzzle_mix_attempts.status, as the Rails enum (timeout is never written: no time limit). */
export const PUZZLE_ATTEMPT_STATUS = { attempted: 0, hint: 1, solution: 2, skipped: 3 } as const;

export const PUZZLE_FLOW_VERSION = 2;

export interface PlannedQuestion {
  content: ExerciseContent;
  seed: number;
  /** The template's question for this seed; null for a Regular exercise (served as saved). */
  generated: ExerciseContent | null;
}

/** A small seeded random generator (mulberry32), so a plan can be tested. */
export function rngOf(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The questions of one run. Only Challenge exercises that can be checked (memory cards have no answer)
 * and that can be served: a Template (questionbank_type template with variables) gets new values for
 * this run; a Regular exercise is served exactly as saved. The exercises are shuffled and each is asked
 * at most once, so the exercise id names one question of the run (as in the lesson flow). A lesson with
 * fewer than `count` usable exercises gives a shorter run.
 */
export function planQuestions(exercises: ExerciseContent[], random: () => number, count = PUZZLE_QUESTION_COUNT): PlannedQuestion[] {
  const pool = exercises.filter(isGradable);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const seedOf = () => 1 + Math.floor(random() * (2 ** 31 - 2));
  const out: PlannedQuestion[] = [];
  const used = new Set<number>();
  for (const c of pool) {
    if (out.length >= count) break;
    if (used.has(c.exerciseId)) continue;
    const seed = seedOf();
    let generated: ExerciseContent | null = null;
    if (c.variables?.length) {
      generated = generateVariant(c, seed);
      if (!generated) continue; // the template cannot make a question: never asked
    }
    used.add(c.exerciseId);
    out.push({ content: c, seed, generated });
  }
  return out;
}
