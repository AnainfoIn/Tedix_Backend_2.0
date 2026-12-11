import { planFixed, rngOf } from '../common/question-plan';
import { ExerciseContent } from '../lesson/exercise-content';
import { endOf, remainingOf, stretchOf } from './weekly-challenge.rules';

const d = (o: Partial<Parameters<typeof endOf>[0]> = {}) => ({ closed: false, timeLeft: 200, windowLeft: 10_000, gapSeconds: 20, paused: false, ...o });

describe('Weekly Challenge clocks', () => {
  it('goes on while both clocks have time and the challenge is open', () => {
    expect(endOf(d())).toBeNull();
    expect(remainingOf(d())).toBe(200);
  });

  it('ends at the clock that ran out first: the 5 minutes or the live window', () => {
    expect(endOf(d({ timeLeft: 0 }))).toBe('time_limit');
    expect(endOf(d({ timeLeft: -5, windowLeft: 3 }))).toBe('time_limit');
    expect(endOf(d({ windowLeft: 0 }))).toBe('window_ended');
    // Both past: the one that ended earlier (the more negative).
    expect(endOf(d({ timeLeft: -30, windowLeft: -10 }))).toBe('time_limit');
    expect(endOf(d({ timeLeft: -10, windowLeft: -30 }))).toBe('window_ended');
    // A short window: minutes of the 5 left, the window ends first.
    expect(remainingOf(d({ timeLeft: 250, windowLeft: 40 }))).toBe(40);
  });

  it('ends a closed challenge\'s session, unless a clock had already ended it', () => {
    expect(endOf(d({ closed: true }))).toBe('challenge_closed');
    expect(endOf(d({ closed: true, timeLeft: -1 }))).toBe('time_limit');
  });

  it('never pauses: a paused session still loses its time, but credits no stretch to the exercise', () => {
    expect(remainingOf(d({ paused: true, timeLeft: 90 }))).toBe(90);
    expect(endOf(d({ paused: true, timeLeft: 0 }))).toBe('time_limit');
    expect(stretchOf(d({ paused: true, gapSeconds: 40 }))).toBe(0);
  });

  it('credits the stretch since the last call, never past the end of the session, at most 300 seconds', () => {
    expect(stretchOf(d({ gapSeconds: 20 }))).toBe(20);
    // The 5 minutes ended 15 s ago, 40 s after the last call: 25 s count.
    expect(stretchOf(d({ gapSeconds: 40, timeLeft: -15 }))).toBe(25);
    expect(stretchOf(d({ gapSeconds: 40, timeLeft: 200, windowLeft: -30 }))).toBe(10);
    expect(stretchOf(d({ gapSeconds: 5000, timeLeft: 9000 }))).toBe(300);
    expect(stretchOf(d({ gapSeconds: 10, timeLeft: -20 }))).toBe(0);
  });
});

describe('planFixed (the admin\'s exercises, in order)', () => {
  let n = 1;
  const choice = (id: number, correct = 'yes', type = 2): ExerciseContent =>
    ({
      format: 1, exerciseId: id, questionId: id * 10, microLessonId: 1, name: `E${id}`, questionType: type, questionbankType: 'regular',
      question: `Q${id}`, questionBody: null, hint: 'H', solution: 'S', images: [],
      groups: [{ key: 'g1', shapeType: null, options: [correct, 'no'].map((t, i) => ({ key: `o${n++}`, optionId: n, text: t, isCorrect: i === 0 && !!correct, sequenceNumber: null })) }],
    }) as ExerciseContent;
  const template = (id: number): ExerciseContent =>
    ({ ...choice(id, '{{c}}'), questionbankType: 'template', question: '{{a}} + {{b}}', variables: [{ name: 'a', min: 1, max: 9 }, { name: 'b', min: 1, max: 9 }, { name: 'c', formula: 'a + b' }] }) as ExerciseContent;

  it('keeps the order, asks each once, draws a Template\'s values and leaves out what cannot be asked', () => {
    const memory = choice(4, 'yes', 9);
    const noAnswer = { ...choice(5), groups: [{ key: 'g1', shapeType: null, options: [{ key: 'x', optionId: 1, text: 'a', isCorrect: false, sequenceNumber: null }] }] } as ExerciseContent;
    const plan = planFixed([choice(3), template(1), choice(2), memory, noAnswer, choice(3)], rngOf(7));
    expect(plan.map((p) => p.content.exerciseId)).toEqual([3, 1, 2]);
    expect(plan[1].generated?.question).toMatch(/^\d \+ \d$/);
    expect(plan[0].generated).toBeNull();
  });
});
