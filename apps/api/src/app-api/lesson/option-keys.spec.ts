import { ContentGroup, ExerciseContent, isGradable, kindOf } from './exercise-content';
import { AnswerShapeError, correctAnswerOf, grade, StepProgress } from './grading';
import { OptionKeys } from './option-keys';
import { toPublic } from './public-view';

const SECRET = 'test-secret-test-secret-test-secret-1234';
const INTERNAL_KEY = /\bg\d+o\d+\b/;

/** Frozen content as exercise-content.ts builds it (internal keys g<group>o<option>). */
function ex(questionType: number, groups: Array<Array<[string, boolean, number | null]>>, questionBody: string | null = null): ExerciseContent {
  const gs: ContentGroup[] = groups.map((options, gi) => ({
    key: `g${gi + 1}`,
    shapeType: questionType === 11 ? 'triangle' : null,
    options: options.map(([text, isCorrect, sequenceNumber], oi) => ({ key: `g${gi + 1}o${oi + 1}`, optionId: 100 * gi + oi, text, isCorrect, sequenceNumber })),
  }));
  return {
    format: 1, exerciseId: 500 + questionType, questionId: 900 + questionType, microLessonId: 5, name: 'E', questionType, questionbankType: 'regular',
    question: 'Q', questionBody, hint: 'H', solution: 'S', groups: gs, images: [], shuffleOptions: true,
  } as ExerciseContent;
}

/** One sample per exercise type (0-13), each with the answer a user would give, by what they see. */
type Pub = any;
const byText = (list: Array<{ key: string; text?: string; label?: string }>, t: string) => {
  const found = list.find((o) => (o.text ?? o.label) === t);
  if (!found) throw new Error(`no option ${t}`);
  return found.key;
};
const CASES: Array<{ name: string; c: ExerciseContent; right: (p: Pub) => unknown; wrong: (p: Pub) => unknown }> = [
  { name: '0 MCQ', c: ex(0, [[['5', false, null], ['7', true, null], ['9', false, null]]]),
    right: (p) => ({ optionKeys: [byText(p.options, '7')] }), wrong: (p) => ({ optionKeys: [byText(p.options, '5')] }) },
  { name: '1 Challenge', c: ex(1, [[['A', true, null], ['B', false, null]]]),
    right: (p) => ({ optionKeys: [byText(p.options, 'A')] }), wrong: (p) => ({ optionKeys: [byText(p.options, 'B')] }) },
  { name: '2 True/False', c: ex(2, [[['True', true, null], ['False', false, null]]]),
    right: (p) => ({ optionKeys: [byText(p.options, 'True')] }), wrong: (p) => ({ optionKeys: [byText(p.options, 'False')] }) },
  { name: '3 Fill in the Blank', c: ex(3, [[['3', false, 1], ['4', false, 2], ['9', false, null]]], '[Blank] + [Blank] = 7'),
    right: (p) => ({ blanks: [byText(p.tiles, '3'), byText(p.tiles, '4')] }), wrong: (p) => ({ blanks: [byText(p.tiles, '9'), byText(p.tiles, '4')] }) },
  { name: '4 Match the Column', c: ex(4, [[['2x3', false, 1], ['2x4', false, 2]], [['6', false, 1], ['8', false, 2]]]),
    right: (p) => ({ pairs: [{ left: byText(p.left, '2x3'), right: byText(p.right, '6') }, { left: byText(p.left, '2x4'), right: byText(p.right, '8') }] }),
    wrong: (p) => ({ pairs: [{ left: byText(p.left, '2x3'), right: byText(p.right, '8') }, { left: byText(p.left, '2x4'), right: byText(p.right, '6') }] }) },
  { name: '5 Sequence', c: ex(5, [[['1', false, 1], ['2', false, 2], ['3', false, 3]]], '[Blank] [Blank] [Blank]'),
    right: (p) => ({ blanks: ['1', '2', '3'].map((t) => byText(p.tiles, t)) }), wrong: (p) => ({ blanks: ['2', '1', '3'].map((t) => byText(p.tiles, t)) }) },
  { name: '6 Multiple Choice', c: ex(6, [[['2', true, null], ['3', true, null], ['4', false, null]]]),
    right: (p) => ({ optionKeys: [byText(p.options, '3'), byText(p.options, '2')] }), wrong: (p) => ({ optionKeys: [byText(p.options, '2')] }) },
  { name: '8 Find the Mistake (step 1)', c: ex(8, [[['3 + 4', false, 1], ['= 8', true, 2]], [['3 + 4 = 7', true, null], ['3 + 4 = 6', false, null]]]),
    right: (p) => ({ step: 'target', optionKey: byText(p.parts, '= 8') }), wrong: (p) => ({ step: 'target', optionKey: byText(p.parts, '3 + 4') }) },
  { name: '10 Number Pattern', c: ex(10, [[['2', false, 1], ['4', false, 2], ['6', true, 3]]]), right: () => ({ value: '6' }), wrong: () => ({ value: '5' }) },
  { name: '11 Shape Pattern', c: ex(11, [[['1', false, 1], ['7', true, 2]]]), right: () => ({ value: 7 }), wrong: () => ({ value: '8' }) },
  { name: '12 Rule Discovery', c: ex(12, [[['1', false, 1], ['3', true, 2]], [['2', false, 1], ['5', false, 2]]]), right: () => ({ value: ' 3 ' }), wrong: () => ({ value: '4' }) },
  { name: '13 Number Line', c: ex(13, [[['A', false, -3], ['B', false, 2]]]),
    right: (p) => ({ points: [{ key: byText(p.points, 'A'), value: '-3' }, { key: byText(p.points, 'B'), value: '2' }] }),
    wrong: (p) => ({ points: [{ key: byText(p.points, 'A'), value: '2' }, { key: byText(p.points, 'B'), value: '-3' }] }) },
];
const PAIRS = ex(7, [[['1/2', false, null], ['0.5', false, null]], [['1/4', false, null], ['0.25', false, null]]]);
const MISTAKE = CASES.find((x) => x.c.questionType === 8)!.c;
const MEMORY = ex(9, [[['Back of the card', false, null]]]);

/** What the server does with an answer: opaque keys -> internal keys -> grading. */
const check = (c: ExerciseContent, keys: OptionKeys, answer: unknown, progress: StepProgress | null = null) => grade(c, keys.answerIn(answer), progress);

describe('opaque option keys: every exercise type', () => {
  const all = [...CASES.map((x) => x.c), PAIRS, MEMORY];

  it('covers all 14 exercise types', () => {
    expect(new Set(all.map((c) => c.questionType))).toEqual(new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]));
  });

  it.each(all.map((c) => [c.questionType, c]))('type %i: the app never sees an internal key', (_t, c) => {
    const keys = new OptionKeys(c as ExerciseContent, SECRET, 4242);
    const json = JSON.stringify(toPublic(c as ExerciseContent, 4242, new Map(), keys));
    expect(json).not.toMatch(INTERNAL_KEY);
    for (const g of (c as ExerciseContent).groups) for (const o of g.options) expect(keys.pub(o.key)).toMatch(/^k[A-Za-z0-9_-]{11}x*$/);
  });

  it.each(CASES.map((x) => [x.name, x]))('%s: right answer correct, wrong answer wrong, correct answer round trip', (_n, x) => {
    const keys = new OptionKeys(x.c, SECRET, 77);
    const p = toPublic(x.c, 77, new Map(), keys);
    const right = check(x.c, keys, x.right(p));
    expect(right.outcome).toBe(x.c.questionType === 8 ? 'step_correct' : 'correct');
    expect(check(x.c, keys, x.wrong(p)).outcome).toBe('wrong');
    // What the server returns uses the app's keys only, and works as an answer again.
    const shown = keys.answerOut(correctAnswerOf(x.c));
    expect(JSON.stringify(shown)).not.toMatch(INTERNAL_KEY);
    expect(JSON.stringify(keys.answerOut(right.answer))).not.toMatch(INTERNAL_KEY);
    if (x.c.questionType !== 8) expect(check(x.c, keys, shown).outcome).toBe('correct');
  });

  it('refuses internal keys and keys of another session', () => {
    const c = CASES[0].c;
    const keys = new OptionKeys(c, SECRET, 1);
    const other = new OptionKeys(c, SECRET, 2);
    expect(() => keys.answerIn({ optionKeys: ['g1o2'] })).toThrow(AnswerShapeError);
    expect(() => keys.answerIn({ optionKeys: [other.pub('g1o2')] })).toThrow('Unknown option');
    expect(() => keys.answerIn({ pairs: [{ left: 'g1o1', right: 'g2o1' }] })).not.toThrow(); // type 0 has no pairs: the schema reports it
    expect(() => check(c, keys, { optionKeys: 'nope' })).toThrow(AnswerShapeError);
  });

  it('keys: same session item same keys; another seed, exercise or secret other keys', () => {
    const c = CASES[0].c;
    const a = new OptionKeys(c, SECRET, 1);
    expect(new OptionKeys(c, SECRET, 1).pub('g1o1')).toBe(a.pub('g1o1'));
    expect(new OptionKeys(c, SECRET, 2).pub('g1o1')).not.toBe(a.pub('g1o1'));
    expect(new OptionKeys({ ...c, exerciseId: 1 }, SECRET, 1).pub('g1o1')).not.toBe(a.pub('g1o1'));
    expect(new OptionKeys(c, SECRET + 'x', 1).pub('g1o1')).not.toBe(a.pub('g1o1'));
    const ks = c.groups[0].options.map((o) => a.pub(o.key));
    expect(new Set(ks).size).toBe(ks.length);
  });

  it('Tap and Pair: steps with opaque card keys, matched pairs and final answer mapped back', () => {
    const keys = new OptionKeys(PAIRS, SECRET, 9);
    const p = toPublic(PAIRS, 9, new Map(), keys) as Pub;
    const k = (t: string) => byText(p.cards, t);
    expect(check(PAIRS, keys, { pair: [k('1/2'), k('1/4')] }).outcome).toBe('wrong');
    const s1 = check(PAIRS, keys, { pair: [k('1/2'), k('0.5')] });
    expect(s1.outcome).toBe('step_correct');
    expect(keys.steps(s1.progress)).toEqual({ matchedPairs: [[k('1/2'), k('0.5')]], targetFound: undefined });
    expect(() => check(PAIRS, keys, { pair: [k('1/4'), k('1/2')] }, s1.progress)).toThrow('already matched');
    const done = check(PAIRS, keys, { pair: [k('0.25'), k('1/4')] }, s1.progress);
    expect(done.outcome).toBe('correct');
    expect(keys.answerOut(done.answer)).toEqual({ pairs: [[k('1/2'), k('0.5')], [k('1/4'), k('0.25')]] });
    // The correct answer, step by step, as the app would replay it.
    const shown = keys.answerOut(correctAnswerOf(PAIRS)) as { pairs: string[][] };
    let progress: StepProgress | null = null;
    const outcomes = shown.pairs.map((pair) => {
      const r = check(PAIRS, keys, { pair }, progress);
      progress = r.progress;
      return r.outcome;
    });
    expect(outcomes).toEqual(['step_correct', 'correct']);
  });

  it('Find the Mistake: target then reason, steps and answers with opaque keys', () => {
    const keys = new OptionKeys(MISTAKE, SECRET, 3);
    const p = toPublic(MISTAKE, 3, new Map(), keys) as Pub;
    const s1 = check(MISTAKE, keys, { step: 'target', optionKey: byText(p.parts, '= 8') });
    expect(keys.steps(s1.progress)).toEqual({ matchedPairs: undefined, targetFound: byText(p.parts, '= 8') });
    expect(check(MISTAKE, keys, { step: 'reason', optionKey: byText(p.followUp.answers, '3 + 4 = 6') }, s1.progress).outcome).toBe('wrong');
    const done = check(MISTAKE, keys, { step: 'reason', optionKey: byText(p.followUp.answers, '3 + 4 = 7') }, s1.progress);
    expect(done.outcome).toBe('correct');
    expect(keys.answerOut(done.answer)).toEqual({ target: byText(p.parts, '= 8'), reason: byText(p.followUp.answers, '3 + 4 = 7') });
    expect(keys.answerOut(correctAnswerOf(MISTAKE))).toEqual(keys.answerOut(done.answer));
  });

  it('memory cards: no keys needed, not gradable, the back only after reveal', () => {
    const keys = new OptionKeys(MEMORY, SECRET, 1);
    expect(isGradable(MEMORY)).toBe(false);
    expect(kindOf(9)).toBe('memory');
    expect(JSON.stringify(toPublic(MEMORY, 1, new Map(), keys))).not.toContain('Back of the card');
    expect(keys.answerOut(correctAnswerOf(MEMORY))).toEqual({ back: 'Back of the card' });
  });
});
