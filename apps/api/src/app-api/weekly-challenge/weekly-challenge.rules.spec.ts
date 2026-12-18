import { planFixed, rngOf } from '../common/question-plan';
import { ExerciseContent } from '../lesson/exercise-content';
import { ENDED } from './weekly-challenge.rules';

// The clocks (5 minutes of active time, the live window): common/challenge-clock.spec.ts.
describe('Weekly Challenge endings', () => {
  it('an admin closing a challenge writes timeout, as the arenas do for a closed campaign', () => {
    expect(ENDED).toEqual({ completed: 1, exited: 3, time_limit: 2, window_ended: 2, challenge_closed: 2 });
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
