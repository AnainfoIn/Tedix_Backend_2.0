import { canonicalJson } from './content-versions.service';
import { ContentGroup, ExerciseContent } from './exercise-content';
import { AnswerShapeError, correctAnswerOf, grade, sameValue, toNumber } from './grading';
import { OptionKeys } from './option-keys';
import { toPublic } from './public-view';
import { railsGrade } from './rails-compat';

/** Builds frozen content the way exercise-content.ts does: keys g<group>o<option>. */
function ex(questionType: number, groups: Array<{ shapeType?: string; options: Array<[string, boolean, number | null]> }>, questionBody: string | null = null): ExerciseContent {
  const gs: ContentGroup[] = groups.map((g, gi) => ({
    key: `g${gi + 1}`,
    shapeType: g.shapeType ?? null,
    options: g.options.map(([text, isCorrect, sequenceNumber], oi) => ({ key: `g${gi + 1}o${oi + 1}`, optionId: 100 * gi + oi, text, isCorrect, sequenceNumber })),
  }));
  return {
    format: 1, exerciseId: 1, questionId: 11, microLessonId: 5, name: 'E', questionType, questionbankType: 'regular',
    question: 'Q', questionBody, hint: 'HINT-TEXT', solution: 'SOLUTION-TEXT', groups: gs, images: [],
  };
}
const outcome = (c: ExerciseContent, a: unknown, p: any = null) => grade(c, a, p).outcome;

describe('lesson flow grading', () => {
  it('compares numbers and text the forgiving way', () => {
    expect(toNumber(' 2,5 ')).toBe(2.5);
    expect(toNumber('−3')).toBe(-3);
    expect(toNumber('abc')).toBeNull();
    expect(sameValue('2.50', '2.5')).toBe(true);
    expect(sameValue('<b>Paris</b> ', 'paris')).toBe(true);
    expect(sameValue('12', '13')).toBe(false);
  });

  it('choice: single and multiple correct options', () => {
    const tf = ex(2, [{ options: [['True', true, null], ['False', false, null]] }]);
    expect(outcome(tf, { optionKeys: ['g1o1'] })).toBe('correct');
    expect(outcome(tf, { optionKeys: ['g1o2'] })).toBe('wrong');
    const multi = ex(6, [{ options: [['2', true, null], ['3', true, null], ['4', false, null]] }]);
    expect(outcome(multi, { optionKeys: ['g1o1'] })).toBe('wrong');
    expect(outcome(multi, { optionKeys: ['g1o2', 'g1o1'] })).toBe('correct');
    expect(() => grade(multi, { optionKeys: ['g9o9'] }, null)).toThrow(AnswerShapeError);
    expect(() => grade(multi, {}, null)).toThrow(AnswerShapeError);
  });

  it('blanks: any answer set that fills every blank, identical tiles interchangeable', () => {
    const c = ex(3, [
      { options: [['3', false, 1], ['4', false, 2], ['9', false, null]] },
      { options: [['4', false, 1], ['3', false, 2]] },
    ], '[Blank] + [Blank] = 7');
    expect(outcome(c, { blanks: ['g1o1', 'g1o2'] })).toBe('correct');
    expect(outcome(c, { blanks: ['g1o2', 'g1o1'] })).toBe('correct'); // the second answer set
    expect(outcome(c, { blanks: ['g2o1', 'g2o2'] })).toBe('correct');
    expect(outcome(c, { blanks: ['g1o3', 'g1o1'] })).toBe('wrong');
    expect(() => grade(c, { blanks: ['g1o1'] }, null)).toThrow('Fill all 2 blanks');
  });

  it('match the column: two groups or one group split in half', () => {
    const two = ex(4, [{ options: [['2x3', false, 1], ['2x4', false, 2]] }, { options: [['6', false, 1], ['8', false, 2]] }]);
    expect(outcome(two, { pairs: [{ left: 'g1o1', right: 'g2o1' }, { left: 'g1o2', right: 'g2o2' }] })).toBe('correct');
    expect(outcome(two, { pairs: [{ left: 'g1o1', right: 'g2o2' }, { left: 'g1o2', right: 'g2o1' }] })).toBe('wrong');
    expect(() => grade(two, { pairs: [{ left: 'g1o1', right: 'g2o1' }] }, null)).toThrow('Pair every item');
    const one = ex(4, [{ options: [['a', false, 1], ['b', false, 2], ['A', false, 3], ['B', false, 4]] }]);
    expect(outcome(one, { pairs: [{ left: 'g1o1', right: 'g1o3' }, { left: 'g1o2', right: 'g1o4' }] })).toBe('correct');
  });

  it('tap and pair: one step per pair, correct when all pairs are matched', () => {
    const c = ex(7, [{ options: [['1/2', false, null], ['0.5', false, null]] }, { options: [['1/4', false, null], ['0.25', false, null]] }]);
    const s1 = grade(c, { pair: ['g1o1', 'g1o2'] }, null);
    expect(s1.outcome).toBe('step_correct');
    expect(() => grade(c, { pair: ['g2o1', 'g1o2'] }, s1.progress)).toThrow('already matched');
    expect(grade(c, { pair: ['g2o1', 'g1o1'] }, null).outcome).toBe('wrong');
    expect(grade(c, { pair: ['g2o2', 'g2o1'] }, s1.progress).outcome).toBe('correct');
  });

  it('find the mistake: the wrong part first, then the reason', () => {
    const c = ex(8, [{ options: [['3 + 4', false, 1], ['= 8', true, 2]] }, { options: [['3 + 4 = 7', true, null], ['3 + 4 = 6', false, null]] }]);
    expect(() => grade(c, { step: 'reason', optionKey: 'g2o1' }, null)).toThrow('Find the mistake first');
    expect(outcome(c, { step: 'target', optionKey: 'g1o1' })).toBe('wrong');
    const s1 = grade(c, { step: 'target', optionKey: 'g1o2' }, null);
    expect(s1.outcome).toBe('step_correct');
    expect(outcome(c, { step: 'reason', optionKey: 'g2o2' }, s1.progress)).toBe('wrong');
    const done = grade(c, { step: 'reason', optionKey: 'g2o1' }, s1.progress);
    expect(done.outcome).toBe('correct');
    expect(done.answer).toEqual({ target: 'g1o2', reason: 'g2o1' });
  });

  it('number pattern, shape pattern, rule discovery: the hidden value', () => {
    const pattern = ex(10, [{ options: [['2', false, 1], ['4', false, 2], ['6', true, 3], ['8', false, 4]] }]);
    expect(outcome(pattern, { value: '6' })).toBe('correct');
    expect(outcome(pattern, { value: 6 })).toBe('correct');
    expect(outcome(pattern, { value: '7' })).toBe('wrong');
    const rule = ex(12, [{ options: [['1', false, 1], ['3', false, 2]] }, { options: [['5', false, 1], ['11', true, 2]] }]);
    expect(outcome(rule, { value: ' 11 ' })).toBe('correct');
  });

  it('number line: every point at its position', () => {
    const c = ex(13, [{ options: [['A', false, -3], ['B', false, 2]] }]);
    expect(outcome(c, { points: [{ key: 'g1o1', value: '-3' }, { key: 'g1o2', value: '2' }] })).toBe('correct');
    expect(outcome(c, { points: [{ key: 'g1o1', value: '-2' }, { key: 'g1o2', value: '2' }] })).toBe('wrong');
    expect(() => grade(c, { points: [{ key: 'g1o1', value: '-3' }] }, null)).toThrow('every point');
  });

  it('memory cards are not graded', () => {
    expect(() => grade(ex(9, [{ options: [['Back', false, null]] }]), {}, null)).toThrow(AnswerShapeError);
  });

  it('the correct answer has the same form as an answer', () => {
    const c = ex(3, [{ options: [['3', false, 1], ['4', false, 2]] }], '[Blank] + [Blank] = 7');
    expect(outcome(c, correctAnswerOf(c))).toBe('correct');
    const m = ex(4, [{ options: [['a', false, 1], ['b', false, 2]] }, { options: [['A', false, 1], ['B', false, 2]] }]);
    expect(outcome(m, correctAnswerOf(m))).toBe('correct');
  });

  it('Rails grade: 10 x first-try correct / exercises, from 1 to 10', () => {
    expect(railsGrade(5, 10)).toBe(5);
    expect(railsGrade(0, 10)).toBe(1);
    expect(railsGrade(3, 0)).toBeNull();
  });
});

const pub = (c: ExerciseContent, seed: number, links: Map<number, string | null> = new Map()) => toPublic(c, seed, links, new OptionKeys(c, 'test-secret-test-secret-test-secret-1234', seed));

describe('what the app sees', () => {
  const all: ExerciseContent[] = [
    ex(2, [{ options: [['True', true, null], ['False', false, null]] }]),
    ex(3, [{ options: [['3', false, 1], ['4', false, 2], ['9', false, null]] }], '[Blank] + [Blank] = 7'),
    ex(4, [{ options: [['2x3', false, 1], ['2x4', false, 2]] }, { options: [['6', false, 1], ['8', false, 2]] }]),
    ex(7, [{ options: [['1/2', false, null], ['0.5', false, null]] }]),
    ex(8, [{ options: [['3 + 4', false, 1], ['= 8', true, 2]] }, { options: [['3 + 4 = 7', true, null], ['3 + 4 = 6', false, null]] }]),
    ex(9, [{ options: [['BACK-OF-CARD', false, null]] }]),
    ex(10, [{ options: [['2', false, 1], ['4', false, 2], ['HIDDEN-6', true, 3]] }]),
    ex(11, [{ shapeType: 'triangle', options: [['1', false, 1], ['HIDDEN-7', true, 2]] }]),
    ex(12, [{ options: [['1', false, 1], ['HIDDEN-3', true, 2]] }]),
  ];

  it.each(all.map((c) => [c.questionType, c]))('type %i: no correct flags, positions, hidden values, hint or solution', (_t, c) => {
    const json = JSON.stringify(pub(c as ExerciseContent, 7));
    for (const leak of ['isCorrect', 'is_correct', 'sequenceNumber', 'sequence_number', 'HINT-TEXT', 'SOLUTION-TEXT', 'HIDDEN-', 'BACK-OF-CARD', 'position']) {
      expect(json).not.toContain(leak);
    }
  });

  it('type 13: a Number Line says where its points are, and nothing else of the answer', () => {
    const line = (...at: Array<number | null>) => pub(ex(13, [{ options: at.map((p, i) => ['abcd'[i], i === 0, p]) }], 'Read it'), 7) as any;
    const p = line(2, 6);
    expect(p).toEqual({
      exerciseId: 1, type: { code: 13, name: 'number_line', kind: 'numberLine' }, question: 'Q', instruction: 'Read it', line: { min: 0, max: 10 },
      points: [{ key: expect.any(String), label: 'a', position: 2 }, { key: expect.any(String), label: 'b', position: 6 }],
    });
    // 0 to at least 10, and one past the furthest point on either side.
    expect(line(0, 9).line).toEqual({ min: 0, max: 10 });
    expect(line(10).line).toEqual({ min: 0, max: 11 });
    expect(line(-3, 14).line).toEqual({ min: -4, max: 15 });
    // A point without a position in Admin: null, and it does not move the line.
    expect(line(null, 4)).toMatchObject({ line: { min: 0, max: 10 }, points: [{ position: null }, { position: 4 }] });
    expect(line(null).line).toEqual({ min: 0, max: 10 });
  });

  it('shows the hidden cell as null and the same order for the same seed', () => {
    const p = pub(all[6], 3) as any;
    expect(p.terms.map((t: any) => t.value)).toEqual(['2', '4', null]);
    expect(JSON.stringify(pub(all[3], 99))).toBe(JSON.stringify(pub(all[3], 99)));
    expect((pub(all[1], 5) as any).statement).toEqual([{ blank: 1 }, { text: ' + ' }, { blank: 2 }, { text: ' = 7' }]);
  });

  it('replaces image keys with links in the Rails format', () => {
    const c = { ...all[0], question: 'Look: IMG1', images: [{ contentImageId: 4, keyName: 'IMG1', blobId: 9 }] };
    expect((pub(c, 1, new Map([[4, 'https://cdn/x.png']])) as any).question).toBe('Look: _IMAGEURL_https://cdn/x.png_IMAGEURL_');
  });

  it('hashes equal content equally, whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(canonicalJson({ a: { c: null, d: [2, { x: 2, y: 1 }] }, b: 1 }));
  });
});
