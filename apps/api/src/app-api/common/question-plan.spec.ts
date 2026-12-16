import { ExerciseContent } from '../lesson/exercise-content';
import { availabilityOf, equalShares, hasCorrectAnswer, mixAvailabilityOf, planMix, planQuestions, planRun, poolOf, rngOf, usableExercises } from './question-plan';

let n = 1;
const choice = (id: number, correct: boolean[], o: Partial<ExerciseContent> = {}): ExerciseContent =>
  ({
    format: 1, exerciseId: id, questionId: id * 10, microLessonId: 5, name: `E${id}`, questionType: 2, questionbankType: 'regular',
    question: `Q${id}`, questionBody: null, hint: 'H', solution: 'S', images: [],
    groups: [{ key: 'g1', shapeType: null, options: correct.map((c, i) => ({ key: `g1o${i + 1}`, optionId: n++, text: `o${i}`, isCorrect: c, sequenceNumber: null })) }],
    ...o,
  }) as ExerciseContent;
const regular = (id: number) => choice(id, [true, false]);
const regulars = (count: number, from = 1) => Array.from({ length: count }, (_, i) => regular(from + i));
/** A Template a + b with `max` values per variable (max 30: hundreds of different questions). */
const template = (id: number, max = 30): ExerciseContent =>
  ({
    ...choice(id, [true, false]),
    questionbankType: 'template',
    question: `T${id}: {{a}} + {{b}} = ?`,
    groups: [{ key: 'g1', shapeType: null, options: [{ key: 'g1o1', optionId: n++, text: '{{c}}', isCorrect: true, sequenceNumber: null }, { key: 'g1o2', optionId: n++, text: '{{c + 1}}', isCorrect: false, sequenceNumber: null }] }],
    variables: [{ name: 'a', min: 1, max }, { name: 'b', min: 1, max }, { name: 'c', formula: 'a + b' }],
  }) as ExerciseContent;
const memory = (id: number) => ({ ...regular(id), questionType: 9 }) as ExerciseContent;
const ids = (plan: { content: ExerciseContent }[]) => plan.map((p) => p.content.exerciseId);
const asked = (plan: { content: ExerciseContent; generated: ExerciseContent | null }[]) => plan.map((p) => (p.generated ?? p.content).question);

/** Shared by Puzzle Mix (10 per lesson) and Training Arena (15 per unit); each module has its own run tests. */
describe('question plan', () => {
  it('more exercises than needed: a random 10 (15), each once; another run gets another pick', () => {
    const pool = poolOf(regulars(30));
    expect(availabilityOf(pool, 15)).toBe('AVAILABLE');
    const a = planRun(pool, rngOf(1), 15);
    const b = planRun(pool, rngOf(2), 15);
    expect(a).toHaveLength(15);
    expect(new Set(ids(a)).size).toBe(15);
    expect(new Set(ids(a))).not.toEqual(new Set(ids(b)));
    expect(planRun(pool, rngOf(3), 10)).toHaveLength(10);
  });

  it('exactly as many as needed: every exercise once, in a shuffled order', () => {
    const plan = planRun(poolOf(regulars(10)), rngOf(4), 10);
    expect(ids(plan).sort((x, y) => x - y)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(ids(plan)).not.toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it('fewer: every exercise once, then the Templates make up the rest, taking turns, each question different', () => {
    const pool = poolOf([...regulars(4), template(50), template(51)]);
    expect(pool).toMatchObject({ fillFrom: 'challenge' });
    const plan = planRun(pool, rngOf(5), 15);
    expect(plan).toHaveLength(15);
    const count = (id: number) => ids(plan).filter((x) => x === id).length;
    for (const id of [1, 2, 3, 4]) expect(count(id)).toBe(1);
    expect(count(50) + count(51)).toBe(11);
    expect(Math.abs(count(50) - count(51))).toBeLessThanOrEqual(1);
    expect(new Set(asked(plan)).size).toBe(15); // no question twice
    for (const p of plan.filter((q) => q.generated)) expect(p.generated!.question).toMatch(/^T5[01]: \d+ \+ \d+ = \?$/);
  });

  it('a single Template only: the whole run from it, every question different', () => {
    const plan = planRun(poolOf([template(60)]), rngOf(6), 15);
    expect(plan).toHaveLength(15);
    expect(new Set(ids(plan))).toEqual(new Set([60]));
    expect(new Set(asked(plan)).size).toBe(15);
    expect(new Set(plan.map((p) => p.seed)).size).toBe(15);
  });

  it('a Template with few different questions: repeated only once it has none left', () => {
    const small = template(61, 2); // a, b in 1..2: 4 different questions
    const plan = planRun(poolOf([small]), rngOf(7), 10);
    expect(plan).toHaveLength(10);
    expect(new Set(asked(plan)).size).toBe(4);
  });

  it('no Challenge Template: the lesson\'s (unit\'s) other Templates make up the rest; not used when a Challenge Template exists', () => {
    const pool = poolOf(regulars(3), [regular(70), template(71), memory(72)]);
    expect(pool).toMatchObject({ fillFrom: 'lesson' });
    expect(pool.fillTemplates.map((c) => c.exerciseId)).toEqual([71]);
    const plan = planRun(pool, rngOf(8), 10);
    expect(plan).toHaveLength(10);
    expect(ids(plan).filter((x) => x === 71)).toHaveLength(7);
    expect(ids(plan)).not.toContain(70); // a Regular without the Challenge tick is never asked
    expect(poolOf([...regulars(3), template(73)], [template(71)])).toMatchObject({ fillFrom: 'challenge', fillTemplates: [expect.objectContaining({ exerciseId: 73 })] });
  });

  it('no Challenge exercise at all, but Templates in the lesson (unit): the run is made from them', () => {
    const pool = poolOf([], [template(80), template(81)]);
    expect(availabilityOf(pool, 10)).toBe('AVAILABLE');
    const plan = planRun(pool, rngOf(9), 10);
    expect(plan).toHaveLength(10);
    expect(new Set(ids(plan))).toEqual(new Set([80, 81]));
  });

  it('nothing to ask: CHALLENGE_EXERCISES_NOT_AVAILABLE (also with only memory cards or answerless questions)', () => {
    expect(availabilityOf(poolOf([]), 10)).toBe('CHALLENGE_EXERCISES_NOT_AVAILABLE');
    expect(availabilityOf(poolOf([memory(1), choice(2, [false, false])], [regular(3)]), 10)).toBe('CHALLENGE_EXERCISES_NOT_AVAILABLE');
  });

  it('a few Regular exercises and no Template anywhere: NOT_ENOUGH_EXERCISES (a Regular one is never asked twice)', () => {
    const pool = poolOf(regulars(4), [regular(9)]);
    expect(availabilityOf(pool, 10)).toBe('NOT_ENOUGH_EXERCISES');
    expect(planRun(pool, rngOf(10), 10)).toHaveLength(4);
    expect(availabilityOf(poolOf(regulars(10)), 10)).toBe('AVAILABLE');
    expect(availabilityOf(poolOf(regulars(10)), 15)).toBe('NOT_ENOUGH_EXERCISES');
  });

  it('a question with no option marked correct can never be answered right: not usable, never planned', () => {
    const none = choice(1, [false, false]);
    const tmpl = { ...template(2), groups: [{ key: 'g1', shapeType: null, options: [{ key: 'g1o1', optionId: 1, text: '{{c}}', isCorrect: false, sequenceNumber: null }] }] } as ExerciseContent;
    expect(hasCorrectAnswer(none)).toBe(false);
    expect(hasCorrectAnswer(choice(3, [false, true]))).toBe(true);
    expect(usableExercises([none, tmpl, choice(3, [true, false])]).map((c) => c.exerciseId)).toEqual([3]);
    expect(ids(planQuestions([none, tmpl, choice(3, [true, false])], rngOf(1), 10))).toEqual([3]);
  });

  it('the extra Template questions are shuffled into the run, not all at the end', () => {
    const plan = planRun(poolOf([...regulars(5), template(90)]), rngOf(11), 10);
    const lastFive = plan.slice(5).map((p) => p.content.exerciseId);
    expect(lastFive.every((x) => x === 90)).toBe(false);
  });
});

/** Puzzle Mix with several lessons: one pool per lesson, in curriculum order. */
describe('question plan of several lessons', () => {
  const count = (plan: { lesson: number }[], lessons: number) => Array.from({ length: lessons }, (_, i) => plan.filter((q) => q.lesson === i).length);
  const seeds = Array.from({ length: 40 }, (_, i) => i + 1);

  it('equal shares, the remainder to the first lessons', () => {
    expect([1, 2, 3, 4, 5].map((n) => equalShares(10, n))).toEqual([[10], [5, 5], [4, 3, 3], [3, 3, 2, 2], [2, 2, 2, 2, 2]]);
  });

  const A = (n: number) => poolOf(regulars(n, 100));
  const B = (n: number) => poolOf(regulars(n, 200));
  const C = (n: number) => poolOf(regulars(n, 300));
  it.each([
    ['enough everywhere', () => [A(12), B(12), C(12)], [4, 3, 3]],
    ['a short lesson: the others take the rest', () => [A(2), B(12), poolOf([regular(300), template(301)])], [2, 4, 4]],
    ['a lesson with nothing', () => [A(0), B(12), C(12)], [0, 5, 5]],
    ['neither lesson can run alone', () => [A(4), B(6)], [4, 6]],
    ['one Template makes all the rest', () => [A(1), B(1), poolOf([template(301)])], [1, 1, 8]],
    ['five lessons', () => [A(9), B(9), C(9), poolOf(regulars(9, 400)), poolOf([template(500)])], [2, 2, 2, 2, 2]],
  ])('%s', (_name, pools, expected) => {
    for (const seed of seeds) {
      const p = pools();
      expect(mixAvailabilityOf(p, 10)).toBe('AVAILABLE');
      const plan = planMix(p, rngOf(seed), 10);
      expect(count(plan, p.length)).toEqual(expected);
      const regularIds = plan.filter((q) => !q.generated).map((q) => q.content.exerciseId);
      expect(new Set(regularIds).size).toBe(regularIds.length);
      expect(new Set(asked(plan)).size).toBe(10);
    }
  });

  it('not enough together: a status, as for one lesson', () => {
    expect(mixAvailabilityOf([A(3), B(2)], 10)).toBe('NOT_ENOUGH_EXERCISES');
    expect(mixAvailabilityOf([A(0), B(0)], 10)).toBe('CHALLENGE_EXERCISES_NOT_AVAILABLE');
  });

  it('the lessons take turns: every lesson is asked in the first round, whatever the seed', () => {
    for (const seed of seeds) {
      const plan = planMix([A(9), B(9), C(9), poolOf(regulars(9, 400)), poolOf(regulars(9, 500))], rngOf(seed), 10);
      expect(new Set(plan.slice(0, 5).map((q) => q.lesson)).size).toBe(5);
      expect(new Set(plan.slice(5).map((q) => q.lesson)).size).toBe(5);
    }
    const orders = new Set(seeds.map((seed) => planMix([A(9), B(9)], rngOf(seed), 10).map((q) => q.lesson).join('')));
    expect(orders.size).toBeGreaterThan(5);
  });

  it('a Template with few different questions: the other lessons go first; it repeats only when nobody has a new one', () => {
    // template(901, 1): one different question only (1 + 1).
    const small = () => poolOf([template(901, 1)]);
    expect(count(planMix([small(), B(12)], rngOf(3), 10), 2)).toEqual([1, 9]);
    const plan = planMix([small(), B(4)], rngOf(3), 10);
    expect(count(plan, 2)).toEqual([6, 4]);
    expect(new Set(plan.filter((q) => q.lesson === 1).map((q) => q.content.exerciseId)).size).toBe(4);
  });
});
