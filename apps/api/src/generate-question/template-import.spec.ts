import { samplesOf } from './exercise-mode';
import { checkTemplateDraft, needsRetry, retryNote, TemplateDraft, templateSchema } from './template-import';

const v = (name: string, min: number | null, max: number | null, formula: string | null = null) => ({ name, min, max, formula });
const ex = (pairs: Record<string, number>) => Object.entries(pairs).map(([name, value]) => ({ name, value }));
const T = (s: string) => `\\text{${s}}`;

/** One good template per type that can be a Template, as Claude answers it. */
const GOOD: Record<number, TemplateDraft> = {
  1: {
    regular: { question: T('Tap the pairs'), hint: T('Work out each sum.'), solution: '3+4=7,\\ 5+6=11', pairs: [{ a: '3+4', b: '7' }, { a: '5+6', b: '11' }] },
    template: { question: T('Tap the pairs'), hint: T('Work out each sum.'), solution: '{{a}}+{{b}}={{a + b}},\\ {{c}}+{{d}}={{c + d}}', pairs: [{ a: '{{a}}+{{b}}', b: '{{a + b}}' }, { a: '{{c}}+{{d}}', b: '{{c + d}}' }] },
    variables: [v('a', 1, 5), v('b', 1, 5), v('c', 4, 9), v('d', 6, 9)], example: ex({ a: 3, b: 4, c: 5, d: 6 }),
  },
  2: {
    regular: { question: T('What is 7 × 8?'), hint: T('Add 8 seven times.'), solution: '7 \\times 8 = 56', options: ['54', '56', '64'], correct: 1 },
    template: { question: T('What is {{a}} × {{b}}?'), hint: T('Add {{b}} {{a}} times.'), solution: '{{a}} \\times {{b}} = {{a * b}}', options: ['{{a * b - 2}}', '{{a * b}}', '{{a * b + b}}'], correct: 1 },
    variables: [v('a', 2, 9), v('b', 2, 9)], example: ex({ a: 7, b: 8 }),
  },
  3: {
    regular: { question: T('Which numbers are even?'), hint: T('Even numbers end in 0, 2, 4, 6 or 8.'), solution: T('12 and 18'), options: [{ text: '12', correct: true }, { text: '15', correct: false }, { text: '18', correct: true }, { text: '21', correct: false }] },
    template: { question: T('Which numbers are even?'), hint: T('Even numbers end in 0, 2, 4, 6 or 8.'), solution: '{{2 * a}} \\text{ and } {{2 * b}}', options: [{ text: '{{2 * a}}', correct: true }, { text: '{{2 * a + 3}}', correct: false }, { text: '{{2 * b}}', correct: true }, { text: '{{2 * b + 3}}', correct: false }] },
    variables: [v('a', 5, 8), v('b', 9, 12)], example: ex({ a: 6, b: 9 }),
  },
  4: {
    regular: { question: T('What is 7 × 8?'), hint: T('7 × 8 = 8 × 7'), solution: '7 \\times 8 = 56', back: '56' },
    template: { question: T('What is {{a}} × {{b}}?'), hint: '{{a}} \\times {{b}} = {{b}} \\times {{a}}', solution: '{{a}} \\times {{b}} = {{a * b}}', back: '{{a * b}}' },
    variables: [v('a', 2, 10), v('b', 2, 10)], example: ex({ a: 7, b: 8 }),
  },
  6: {
    regular: { question: T('Match each sum with its result'), hint: T('Add.'), solution: '12+3=15,\\ 12+5=17', rows: [{ left: '12+3', right: '15' }, { left: '12+5', right: '17' }] },
    template: { question: T('Match each sum with its result'), hint: T('Add.'), solution: '{{a}}+{{b}}={{a + b}},\\ {{a}}+{{b + 2}}={{a + b + 2}}', rows: [{ left: '{{a}}+{{b}}', right: '{{a + b}}' }, { left: '{{a}}+{{b + 2}}', right: '{{a + b + 2}}' }] },
    variables: [v('a', 10, 20), v('b', 1, 7)], example: ex({ a: 12, b: 3 }),
  },
  7: {
    regular: { question: T('Fill in the blank'), hint: T('Subtract.'), solution: '12 - 5 = 7', statement: '12 - 5 = [Blank]', tiles: [{ text: '7', blank: 1 }, { text: '8', blank: null }] },
    template: { question: T('Fill in the blank'), hint: T('Subtract.'), solution: '{{c}} - {{b}} = {{c - b}}', statement: '{{c}} - {{b}} = [Blank]', tiles: [{ text: '{{c - b}}', blank: 1 }, { text: '{{c - b + 1}}', blank: null }] },
    variables: [v('c', 10, 20), v('b', 1, 9)], example: ex({ c: 12, b: 5 }),
  },
  8: {
    regular: { question: T('Find the mistake: 6 + 7 = 14'), hint: T('Add again.'), solution: '6 + 7 = 13', parts: [{ text: '6', mistake: false }, { text: '+', mistake: false }, { text: '7', mistake: false }, { text: '=', mistake: false }, { text: '14', mistake: true }], crossAnswers: [{ text: T('It should be 13'), correct: true }, { text: T('The sign is wrong'), correct: false }] },
    template: { question: T('Find the mistake: {{a}} + {{b}} = {{a + b + 1}}'), hint: T('Add again.'), solution: '{{a}} + {{b}} = {{a + b}}', parts: [{ text: '{{a}}', mistake: false }, { text: '+', mistake: false }, { text: '{{b}}', mistake: false }, { text: '=', mistake: false }, { text: '{{a + b + 1}}', mistake: true }], crossAnswers: [{ text: T('It should be {{a + b}}'), correct: true }, { text: T('The sign is wrong'), correct: false }] },
    variables: [v('a', 3, 9), v('b', 3, 9)], example: ex({ a: 6, b: 7 }),
  },
  10: {
    regular: { question: T('Find the missing term'), hint: T('It grows by 2.'), solution: '6 + 2 = 8', terms: ['2', '4', '6', '8'], hidden: 3 },
    template: { question: T('Find the missing term'), hint: T('It grows by {{d}}.'), solution: '{{s + 2 * d}} + {{d}} = {{s + 3 * d}}', terms: ['{{s}}', '{{s + d}}', '{{s + 2 * d}}', '{{s + 3 * d}}'], hidden: 3 },
    variables: [v('s', 1, 9), v('d', 2, 9)], example: ex({ s: 2, d: 2 }),
  },
  11: {
    regular: { question: T('Find the missing number'), hint: T('Add the first two.'), solution: '4 + 6 = 10', shapes: [{ shape: 'triangle', values: ['2', '3', '5'] }, { shape: 'triangle', values: ['4', '6', '10'] }], missingShape: 1, missingValue: 2 },
    template: { question: T('Find the missing number'), hint: T('Add the first two.'), solution: '{{c}} + {{d}} = {{c + d}}', shapes: [{ shape: 'triangle', values: ['{{a}}', '{{b}}', '{{a + b}}'] }, { shape: 'triangle', values: ['{{c}}', '{{d}}', '{{c + d}}'] }], missingShape: 1, missingValue: 2 },
    variables: [v('a', 1, 9), v('b', 1, 9), v('c', 1, 9), v('d', 1, 9)], example: ex({ a: 2, b: 3, c: 4, d: 6 }),
  },
  12: {
    regular: { question: T('Find the rule'), hint: T('Double, then add.'), solution: '2 \\cdot 4 + 1 = 9', rows: [{ input: '1', output: '3' }, { input: '2', output: '5' }, { input: '4', output: '9' }], hiddenRow: 2 },
    template: { question: T('Find the rule'), hint: T('Double, then add.'), solution: '2 \\cdot {{x + 3}} + {{k}} = {{2 * x + 6 + k}}', rows: [{ input: '{{x}}', output: '{{2 * x + k}}' }, { input: '{{x + 1}}', output: '{{2 * x + 2 + k}}' }, { input: '{{x + 3}}', output: '{{2 * x + 6 + k}}' }], hiddenRow: 2 },
    variables: [v('x', 1, 6), v('k', 1, 5)], example: ex({ x: 1, k: 1 }),
  },
};

describe('Generate template from pasted questions', () => {
  it.each(Object.keys(GOOD).map(Number))('accepts a right template of type %i and gives new questions', (type) => {
    const r = checkTemplateDraft(type, GOOD[type]);
    expect(r.problems).toEqual([]);
    expect(r.variables.length).toBeGreaterThan(0);
    expect(samplesOf(r.question, r.variables, 3, 7).length).toBe(3);
  });

  it('has a schema for every type that can be a Template', () => {
    for (const type of [1, 2, 3, 4, 6, 7, 8, 10, 11, 12]) expect(() => templateSchema(type)).not.toThrow();
  });

  it('refuses a template without variables (Tap & Pair read with fixed cards)', () => {
    const d = GOOD[1];
    const r = checkTemplateDraft(1, { ...d, template: d.regular, variables: [], example: [] });
    expect(r.problems.join(' ')).toMatch(/at least one variable/);
  });

  it('refuses a result left written out, and flags fixed steps (a solution only right for the pasted values)', () => {
    const d = GOOD[4];
    const out = checkTemplateDraft(4, { ...d, template: { ...d.template, hint: '\\text{It is } 56' } });
    expect(out.problems.join(' ')).toMatch(/hint has 56 written out/);
    const steps = checkTemplateDraft(4, { ...d, template: { ...d.template, solution: '{{a}} \\times {{b}} = {{a}} \\times 4 \\times 2 = 28 \\times 2 = {{a * b}}' } });
    expect(steps.warnings.join(' ')).toMatch(/solution has 4, 28 written as a fixed number/);
    expect(needsRetry(steps)).toBe(true);
    expect(needsRetry(checkTemplateDraft(4, d))).toBe(false);
  });

  it('refuses formulas that do not give back the pasted answers (coincidental matches)', () => {
    const d = { ...GOOD[11], regular: { ...GOOD[11].regular, shapes: [{ shape: 'triangle', values: ['2', '3', '5'] }, { shape: 'triangle', values: ['4', '7', '11'] }] } };
    // 7 is not a * b: a template that only matched 6 = 2 * 3 by chance.
    const bad = { ...d.template, shapes: [d.template.shapes[0], { shape: 'triangle', values: ['{{c}}', '{{a * b}}', '{{c + a * b}}'] }] };
    const r = checkTemplateDraft(11, { ...d, template: bad, variables: [v('a', 1, 9), v('b', 1, 9), v('c', 1, 9), v('d', 1, 9)], example: ex({ a: 2, b: 3, c: 4, d: 6 }) });
    expect(r.problems.join(' ')).toMatch(/instead of/);
  });

  it('refuses example values outside the ranges', () => {
    const r = checkTemplateDraft(2, { ...GOOD[2], example: ex({ a: 70, b: 8 }) });
    expect(r.problems.join(' ')).toMatch(/do not fit/);
  });

  it('says what to fix when Claude tries again', () => {
    const r = checkTemplateDraft(4, { ...GOOD[4], template: { ...GOOD[4].template, back: '56' } });
    expect(retryNote([checkTemplateDraft(2, GOOD[2]), r])).toMatch(/^Exercise 2:\n- /);
  });
});
