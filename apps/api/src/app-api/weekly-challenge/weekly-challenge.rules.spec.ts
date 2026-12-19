import { planFixed, rngOf } from '../common/question-plan';
import { ExerciseContent } from '../lesson/exercise-content';
import { allCorrect, ENDED, shadowRuleFrom, streakOf, WeekEntry, weekResultOf } from './weekly-challenge.rules';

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

describe('Weekly Shadow: two consecutive challenges completed correctly', () => {
  const entry = (o: Partial<WeekEntry>): WeekEntry => ({ sessionStatus: null, flowVersion: 2, itemStates: [], counted: false, over: true, ...o });

  it('a challenge is correct only when completed with every final answer right (a retry counts; Solution or Skip do not)', () => {
    expect(weekResultOf(entry({ sessionStatus: 1, itemStates: ['correct'] }))).toBe('correct');
    expect(weekResultOf(entry({ sessionStatus: 1, itemStates: ['correct', 'correct'] }))).toBe('correct');
    expect(weekResultOf(entry({ sessionStatus: 1, itemStates: ['solution'] }))).toBe('incorrect');
    expect(weekResultOf(entry({ sessionStatus: 1, itemStates: ['correct', 'skipped'] }))).toBe('incorrect');
    for (const status of [2, 3]) expect(weekResultOf(entry({ sessionStatus: status, itemStates: ['correct'] }))).toBe('incorrect'); // time out, exit, closed
    expect(weekResultOf(entry({}))).toBe('missed');
    expect(weekResultOf(entry({ over: false }))).toBe('pending');
    expect(weekResultOf(entry({ sessionStatus: 0, over: false }))).toBe('pending');
    expect(weekResultOf(entry({ sessionStatus: 0, over: true }))).toBe('incorrect');
    // An old Rails session: as the old progress counted it.
    expect(weekResultOf(entry({ sessionStatus: 1, flowVersion: null, counted: true }))).toBe('correct');
    expect(weekResultOf(entry({ sessionStatus: 1, flowVersion: null, counted: false }))).toBe('incorrect');
    expect(allCorrect([])).toBe(false);
  });

  it('two in a row earn a Shadow and start again; a gap or an incorrect one resets; a pending one changes nothing', () => {
    expect(streakOf([])).toEqual({ earned: 0, current: 0 });
    expect(streakOf(['correct'])).toEqual({ earned: 0, current: 1 });
    expect(streakOf(['correct', 'correct'])).toEqual({ earned: 1, current: 0 });
    expect(streakOf(['correct', 'correct', 'correct'])).toEqual({ earned: 1, current: 1 });
    expect(streakOf(['correct', 'correct', 'correct', 'correct'])).toEqual({ earned: 2, current: 0 });
    expect(streakOf(['correct', 'missed', 'correct'])).toEqual({ earned: 0, current: 1 });
    expect(streakOf(['correct', 'incorrect', 'correct', 'correct'])).toEqual({ earned: 1, current: 0 });
    expect(streakOf(['correct', 'pending'])).toEqual({ earned: 0, current: 1 });
  });

  it('starts on Monday 21 Dec 2026 India time; a setting can move it', () => {
    const before = process.env.WEEKLY_SHADOW_RULE_FROM;
    delete process.env.WEEKLY_SHADOW_RULE_FROM;
    expect(shadowRuleFrom()).toBe('2026-12-20T18:30:00.000Z');
    process.env.WEEKLY_SHADOW_RULE_FROM = '2026-01-04T18:30:00Z';
    expect(shadowRuleFrom()).toBe('2026-01-04T18:30:00.000Z');
    process.env.WEEKLY_SHADOW_RULE_FROM = 'nonsense';
    expect(shadowRuleFrom()).toBe('2026-12-20T18:30:00.000Z');
    // Never in production: the agreed start.
    const env = process.env.NODE_ENV;
    process.env.WEEKLY_SHADOW_RULE_FROM = '2026-01-04T18:30:00Z';
    process.env.NODE_ENV = 'production';
    expect(shadowRuleFrom()).toBe('2026-12-20T18:30:00.000Z');
    process.env.NODE_ENV = env;
    if (before === undefined) delete process.env.WEEKLY_SHADOW_RULE_FROM;
    else process.env.WEEKLY_SHADOW_RULE_FROM = before;
  });
});
