import { ExerciseContent, generateVariant, generateVariants, isGradable, kindOf } from '../lesson/exercise-content';
import { correctAnswerOf } from '../lesson/grading';

/**
 * Picking the questions of a competition run (Puzzle Mix: 10 from one lesson; Training Arena: 15 from one
 * unit): the usable Challenge exercises, shuffled, and Template questions to make up the count. Pure
 * functions, so each module keeps its own counts and rules and only shares this.
 */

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
 * The exercise has a right answer the user can give: a choice with at least one option marked correct,
 * a Find the Mistake with its part (and follow-up answer) marked, a value or number line with its values.
 * A question that can never be answered right is left out of competition runs, so it cannot block the
 * correct answers a run needs (it is still served in the lesson flow, where it can be skipped).
 */
export function hasCorrectAnswer(c: ExerciseContent): boolean {
  const a = correctAnswerOf(c) as any;
  if (a == null) return false;
  switch (kindOf(c.questionType)) {
    case 'choice':
      return a.optionKeys.length > 0;
    case 'blanks':
      return a.blanks.length > 0;
    case 'match':
      return a.pairs.length > 0 && a.pairs.every((p: { right: string | null }) => p.right != null);
    case 'mistake':
      return a.target != null && (!(c.groups[1]?.options.length) || a.reason != null);
    case 'value':
      return a.value != null;
    case 'numberLine':
      return a.points.length > 0 && a.points.every((p: { value: string | null }) => p.value != null);
    default:
      return true;
  }
}

/** Seeds tried before a Template counts as unable to make a question (a seed can fail, e.g. two options alike). */
const SEED_TRIES = 5;

/** A Template's question for the first seed of `seeds()` that works; null when none does. */
function variantOf(c: ExerciseContent, seeds: () => number): { seed: number; generated: ExerciseContent } | null {
  for (let t = 0; t < SEED_TRIES; t++) {
    const seed = seeds();
    const generated = generateVariant(c, seed);
    if (generated && hasCorrectAnswer(generated)) return { seed, generated };
  }
  return null;
}

/**
 * The exercises a run can ask: those that can be checked (memory cards have no answer) and have a right
 * answer, each once, and Templates only when they can make such a question. What the availability flags count.
 */
export function usableExercises(exercises: ExerciseContent[]): ExerciseContent[] {
  const seen = new Set<number>();
  return exercises.filter((c) => {
    if (!isGradable(c) || seen.has(c.exerciseId)) return false;
    let s = 0;
    if (c.variables?.length ? !variantOf(c, () => ++s) : !hasCorrectAnswer(c)) return false;
    seen.add(c.exerciseId);
    return true;
  });
}

export const isTemplate = (c: ExerciseContent) => !!c.variables?.length;

/** What a generated question looks like to the student: two variants with the same signature are the same question. */
const signatureOf = (g: ExerciseContent) => JSON.stringify([g.question, g.questionBody, g.groups.map((x) => x.options.map((o) => o.text))]);

/**
 * Availability of a lesson (Puzzle Mix) or unit (Training Arena), sent to the app as a status, never as an error:
 * - AVAILABLE: a full run can be planned (enough Challenge exercises, or Templates to make the rest);
 * - CHALLENGE_EXERCISES_NOT_AVAILABLE: no usable Challenge exercise and no Template in the lesson or unit;
 * - NOT_ENOUGH_EXERCISES: some Regular Challenge exercises, fewer than the run needs, and no Template to
 *   make the rest (a Regular exercise is always the same question, so it is never asked twice).
 */
export type RunAvailability = 'AVAILABLE' | 'CHALLENGE_EXERCISES_NOT_AVAILABLE' | 'NOT_ENOUGH_EXERCISES';

/**
 * The exercises a run is planned from:
 * - `exercises`: the usable Challenge exercises (each once);
 * - `fillTemplates`: the Templates that make the extra questions when there are fewer exercises than the run
 *   needs: the Challenge Templates; when the lesson or unit has none, its other Templates (Exercise tick only).
 */
export interface RunPool {
  exercises: ExerciseContent[];
  fillTemplates: ExerciseContent[];
  fillFrom: 'challenge' | 'lesson' | null;
}

/** `otherExercises`: the lesson's or unit's exercises without the Challenge tick (only their Templates are used). */
export function poolOf(challenge: ExerciseContent[], otherExercises: ExerciseContent[] = []): RunPool {
  const exercises = usableExercises(challenge);
  const challengeTemplates = exercises.filter(isTemplate);
  if (challengeTemplates.length) return { exercises, fillTemplates: challengeTemplates, fillFrom: 'challenge' };
  const taken = new Set(exercises.map((c) => c.exerciseId));
  const other = usableExercises(otherExercises.filter((c) => isTemplate(c) && !taken.has(c.exerciseId)));
  return { exercises, fillTemplates: other, fillFrom: other.length ? 'lesson' : null };
}

/** Whether the lesson's other Templates are needed (so they are only loaded then). */
export const needsOtherTemplates = (challengeUsable: ExerciseContent[], count: number) =>
  challengeUsable.length < count && !challengeUsable.some(isTemplate);

export function availabilityOf(pool: RunPool, count: number): RunAvailability {
  if (!pool.exercises.length && !pool.fillTemplates.length) return 'CHALLENGE_EXERCISES_NOT_AVAILABLE';
  if (pool.exercises.length >= count || pool.fillTemplates.length) return 'AVAILABLE';
  return 'NOT_ENOUGH_EXERCISES';
}

/** Seeds tried for a question a Template has not made yet in this run. */
const FRESH_TRIES = 20;

/**
 * The questions of one run, always `count` when the pool is AVAILABLE, the same way for every case:
 * 1. the usable exercises, shuffled; at most `count`, each once (a Template with values drawn for the run,
 *    a Regular exercise exactly as saved). More than `count`: a random `count` of them, so runs differ.
 * 2. fewer than `count`: the rest is made by the fill Templates, taking turns (shuffled), each new question
 *    different from the ones that Template already made in the run; only when every Template has run out
 *    of different questions may one be repeated.
 * 3. the whole run is shuffled, so the extra Template questions are not all at the end.
 * The same exercise can therefore come back with other values: questions are named by their position,
 * and the API's exerciseId always means the current question.
 */
export function planRun(pool: RunPool, random: () => number, count: number): PlannedQuestion[] {
  const { shuffle, fresh, seedOf } = drawer(random);
  const out: PlannedQuestion[] = [];
  for (const c of shuffle(pool.exercises)) {
    if (out.length >= count) break;
    if (isTemplate(c)) {
      const q = fresh(c, false);
      if (q) out.push(q);
    } else {
      out.push({ content: c, seed: seedOf(), generated: null });
    }
  }
  const templates = shuffle(pool.fillTemplates);
  let repeat = false;
  while (out.length < count && templates.length) {
    let added = false;
    for (const t of templates) {
      if (out.length >= count) break;
      const q = fresh(t, repeat);
      if (q) {
        out.push(q);
        added = true;
      }
    }
    if (!added) {
      if (repeat) break; // no Template can make any question (not possible for a usable Template)
      repeat = true;
    }
  }
  return shuffle(out);
}

/** What planRun and planMix draw with: one random source, and the Template questions already made in the run. */
function drawer(random: () => number) {
  const shuffle = <T>(xs: T[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const seedOf = () => 1 + Math.floor(random() * (2 ** 31 - 2));
  const made = new Map<number, Set<string>>();
  /** A question of Template `c` not made yet in this run (or any question when `repeat`). */
  const fresh = (c: ExerciseContent, repeat: boolean): PlannedQuestion | null => {
    const seen = made.get(c.exerciseId) ?? new Set<string>();
    for (let t = 0; t < FRESH_TRIES; t++) {
      const v = variantOf(c, seedOf);
      if (!v) return null;
      const sig = signatureOf(v.generated);
      if (repeat || !seen.has(sig)) {
        made.set(c.exerciseId, seen.add(sig));
        return { content: c, seed: v.seed, generated: v.generated };
      }
    }
    return null;
  };
  return { shuffle, seedOf, fresh };
}

/** `count` split equally over `n` lessons; the remainder goes one each to the first ones (10 over 3: 4, 3, 3). */
export const equalShares = (count: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => Math.floor(count / n) + (i < count % n ? 1 : 0));

/**
 * Availability of a run mixing several lessons (one pool each): a Template in any of them can always make the rest;
 * without one, the lessons' Regular exercises together must reach `count`.
 */
export function mixAvailabilityOf(pools: RunPool[], count: number): RunAvailability {
  return availabilityOf({ exercises: pools.flatMap((p) => p.exercises), fillTemplates: pools.flatMap((p) => p.fillTemplates), fillFrom: null }, count);
}

/** A question of a mixed run and the index of its lesson in the `pools` given to planMix. */
export interface MixedQuestion extends PlannedQuestion {
  lesson: number;
}

/**
 * The questions of a run mixing several lessons, `count` when mixAvailabilityOf is AVAILABLE (`pools`: one per
 * lesson, in curriculum order):
 * 1. each lesson gets an equal share (equalShares), from its own exercises first (shuffled, each once), then from
 *    its own fill Templates, each question different from the ones that Template already made;
 * 2. what a lesson cannot fill goes to the others, one question at a time, to the lesson with the fewest so far
 *    (the first in curriculum order when equal), with the same order of sources;
 * 3. only when no lesson can make a new question may a Template repeat one. A Regular exercise is never asked twice;
 * 4. the lessons take turns: one question of each (their order is drawn again every round), so a run that ends
 *    early at its correct answers has still asked every lesson evenly.
 */
export function planMix(pools: RunPool[], random: () => number, count: number): MixedQuestion[] {
  const { shuffle, fresh, seedOf } = drawer(random);
  const lessons = pools.map((pool, lesson) => {
    const exercises = shuffle(pool.exercises);
    const templates = shuffle(pool.fillTemplates);
    let turn = 0;
    /** Tries each fill Template once, starting after the last one used. */
    const fill = (repeat: boolean): PlannedQuestion | null => {
      for (let i = 0; i < templates.length; i++) {
        const q = fresh(templates[turn++ % templates.length], repeat);
        if (q) return q;
      }
      return null;
    };
    const next = (): PlannedQuestion | null => {
      for (let c = exercises.shift(); c; c = exercises.shift()) {
        if (!isTemplate(c)) return { content: c, seed: seedOf(), generated: null };
        const q = fresh(c, false);
        if (q) return q;
      }
      return fill(false);
    };
    return { lesson, next, again: () => fill(true), questions: [] as PlannedQuestion[] };
  });

  equalShares(count, lessons.length).forEach((share, i) => {
    while (lessons[i].questions.length < share) {
      const q = lessons[i].next();
      if (!q) break;
      lessons[i].questions.push(q);
    }
  });
  let total = lessons.reduce((n, l) => n + l.questions.length, 0);
  for (const draw of ['next', 'again'] as const) {
    let able = [...lessons];
    while (total < count && able.length) {
      const l = able.reduce((a, b) => (b.questions.length < a.questions.length ? b : a));
      const q = l[draw]();
      if (q) {
        l.questions.push(q);
        total++;
      } else able = able.filter((x) => x !== l);
    }
  }

  const queues = lessons.map((l) => ({ lesson: l.lesson, questions: shuffle(l.questions) }));
  const out: MixedQuestion[] = [];
  while (queues.some((l) => l.questions.length)) {
    for (const l of shuffle(queues.filter((x) => x.questions.length))) out.push({ ...l.questions.shift()!, lesson: l.lesson });
  }
  return out;
}

/**
 * The run of `exercises` alone (no other Templates of the lesson): kept for callers and tests that plan
 * from one list. Same rules as planRun.
 */
export function planQuestions(exercises: ExerciseContent[], random: () => number, count: number): PlannedQuestion[] {
  return planRun(poolOf(exercises), random, count);
}

/** The categories of exercises with the Exercise tick only (category_type 0): where the other Templates are. */
/**
 * The questions of a fixed list (Weekly Challenge: the exercises an admin picked, in that order): each usable exercise
 * once, in the given order; a Template with values drawn for this run. Exercises that can't be asked (memory cards, no
 * right answer, a Template that makes no question) are left out (usableExercises).
 */
export function planFixed(exercises: ExerciseContent[], random: () => number): PlannedQuestion[] {
  const seedOf = () => 1 + Math.floor(random() * (2 ** 31 - 2));
  const out: PlannedQuestion[] = [];
  for (const c of usableExercises(exercises)) {
    if (isTemplate(c)) {
      const v = variantOf(c, seedOf);
      if (v) out.push({ content: c, seed: v.seed, generated: v.generated });
    } else out.push({ content: c, seed: seedOf(), generated: null });
  }
  return out;
}

export const EXERCISE_ONLY_CATEGORIES = [0];

/** The seed templateCapacity draws with: the same count for the same template every time (admin preview, publish, API). */
const CAPACITY_SEED = 20261211;

/**
 * How many DIFFERENT questions (text and options, each with a right answer) a Template can make, counted up to `max`:
 * its ranges and conditions decide it (e.g. a + b with a, b in 1..2 makes 4 at most). 0 for a Regular exercise.
 */
export function templateCapacity(c: ExerciseContent, max: number): number {
  if (!isTemplate(c) || max < 1) return 0;
  return generateVariants(c, CAPACITY_SEED, max).filter(hasCorrectAnswer).length;
}

/**
 * A fixed list of slots (Periodic / Special Arena: the campaign's frozen questions, in order) made into one session's
 * questions: a Regular exercise as saved; a Template with values drawn for this session, and when the same Template has
 * several slots, a DIFFERENT question for each (repeated only when it cannot make enough, which the admin plan prevents).
 * Slots whose exercise cannot be asked any more (null content, memory card, no right answer) are left out.
 * `seen` (2nd and 3rd attempt of a campaign): the Template questions this student already had, by exercise id. A Template
 * makes questions not seen yet; only when its ranges allow no more are seen ones asked again (still different in the session).
 */
export function planSlots(slots: Array<ExerciseContent | null>, random: () => number, seen: Map<number, ExerciseContent[]> = new Map()): PlannedQuestion[] {
  const seedOf = () => 1 + Math.floor(random() * (2 ** 31 - 2));
  const usable = new Set(usableExercises(slots.filter((c): c is ExerciseContent => !!c)).map((c) => c.exerciseId));
  const wanted = new Map<number, number>();
  for (const c of slots) if (c && isTemplate(c) && usable.has(c.exerciseId)) wanted.set(c.exerciseId, (wanted.get(c.exerciseId) ?? 0) + 1);
  const drawn = new Map<number, ExerciseContent[]>();
  const out: PlannedQuestion[] = [];
  for (const c of slots) {
    if (!c || !usable.has(c.exerciseId)) continue;
    if (!isTemplate(c)) {
      out.push({ content: c, seed: seedOf(), generated: null });
      continue;
    }
    if (!drawn.has(c.exerciseId)) {
      const before = new Set((seen.get(c.exerciseId) ?? []).map(questionKey));
      const variants = generateVariants(c, seedOf(), wanted.get(c.exerciseId)! + before.size).filter(hasCorrectAnswer);
      drawn.set(c.exerciseId, before.size ? [...variants.filter((v) => !before.has(questionKey(v))), ...variants.filter((v) => before.has(questionKey(v)))] : variants);
    }
    const list = drawn.get(c.exerciseId)!;
    const next = list.shift();
    if (next) {
      out.push({ content: c, seed: seedOf(), generated: next });
      continue;
    }
    const v = variantOf(c, seedOf);
    if (v) out.push({ content: c, seed: v.seed, generated: v.generated });
  }
  return out;
}

/** What tells two questions of one Template apart for the student: the text and the options, in any order. */
const questionKey = (c: ExerciseContent) =>
  JSON.stringify([c.question ?? '', c.questionBody ?? '', ...c.groups.map((g) => g.options.map((o) => o.text ?? '').sort())]);

/** Rails *Session#formatted_time: "4m 5s". */
export const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
