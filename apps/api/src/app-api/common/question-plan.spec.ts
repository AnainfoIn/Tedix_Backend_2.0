import { ExerciseContent } from '../lesson/exercise-content';
import { availabilityOf, hasCorrectAnswer, planQuestions, planRun, poolOf, rngOf, usableExercises } from './question-plan';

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
