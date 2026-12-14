import { canBeTemplate, checkExercise, ExerciseTexts, fixedValues, proposeTemplate, samePlaceholders, samplesOf, usedVariables, usesTemplate } from './exercise-mode';
import { fill, generate, placeholdersIn, TemplateVariable } from './template';

const ex = (o: Partial<ExerciseTexts> = {}): ExerciseTexts => ({
  questionType: 3,
  question: 'Fill in the blank.',
  questionBody: '{{a}} + {{b}} = [Blank]',
  hint: 'Start at {{a}}.',
  solution: '{{a}} + {{b}} = {{c}}',
  groups: [{ options: [{ option: '{{c}}', isCorrect: true, sequenceNumber: 1 }, { option: '{{c + 1}}', isCorrect: false, sequenceNumber: null }] }],
  ...o,
});
const vars: TemplateVariable[] = [
  { name: 'a', min: 1, max: 9 },
  { name: 'b', min: 1, max: 9 },
  { name: 'c', formula: 'a + b' },
];

describe('the serving rule', () => {
  it('generates only for a Template with variables', () => {
    expect(usesTemplate('template', vars)).toBe(true);
    expect(usesTemplate('template', [])).toBe(false);
    expect(usesTemplate('regular', vars)).toBe(false);
    expect(usesTemplate(null, vars)).toBe(false);
  });
  it('Number Line can only be Regular', () => {
    expect(canBeTemplate(13)).toBe(false);
    expect(canBeTemplate(3)).toBe(true);
    expect(checkExercise(ex({ questionType: 13 }), 'template', vars).problems[0]).toMatch(/Number Line can only be Regular/);
  });
});

describe('Regular checks', () => {
  it('refuses a placeholder left in any field, naming the field', () => {
    const r = checkExercise(ex(), 'regular', vars);
    expect(r.problems).toEqual(expect.arrayContaining([expect.stringMatching(/^Question body: replace \{\{a\}\}/), expect.stringMatching(/^Answer 1: replace \{\{c\}\}/), expect.stringMatching(/^Hint: /)]));
  });
  it('refuses a plain {{x}} even without variables', () => {
    expect(checkExercise(ex({ questionBody: 'Total {{x}} = [Blank]', hint: 'h', solution: 's', groups: [] }), 'regular').problems).toHaveLength(1);
  });
  it('leaves LaTeX alone: numbers in double braces and grouping after \\frac, ^ or _', () => {
    const latex = ex({ question: '$\\frac{{1}}{{2}} + x^{{2}} + e^{{x}} + \\sqrt{{y}}$', questionBody: 'x_{{i}} = [Blank]', hint: 'Use \\frac{1}{2}.', solution: '\\frac{3}{4}', groups: [{ options: [{ option: '\\frac{1}{2}', isCorrect: true, sequenceNumber: 1 }] }] });
    expect(checkExercise(latex, 'regular').problems).toEqual([]);
  });
  it('passes a fixed exercise', () => {
    expect(checkExercise(ex({ questionBody: '4 + 7 = [Blank]', hint: 'Start at 4.', solution: '4 + 7 = 11', groups: [{ options: [{ option: '11', isCorrect: true, sequenceNumber: 1 }] }] }), 'regular').problems).toEqual([]);
  });
});

describe('Template checks', () => {
  it('passes a valid template and counts the questions it can make', () => {
    const r = checkExercise(ex(), 'template', vars);
    expect(r.problems).toEqual([]);
    expect(r.possible).toBe(50);
  });
  it('needs variables', () => {
    expect(checkExercise(ex(), 'template', []).problems[0]).toMatch(/Add at least one variable/);
  });
  it('refuses duplicates, unknown placeholders, bad formulas, missing ranges, min above max', () => {
    expect(checkExercise(ex(), 'template', [...vars, { name: 'A', min: 1, max: 2 }]).problems.join(' ')).toMatch(/listed twice/);
    expect(checkExercise(ex({ hint: '{{z}}' }), 'template', vars).problems.join(' ')).toMatch(/\{\{z\}\} uses unknown "z"/);
    expect(checkExercise(ex(), 'template', [vars[0], vars[1], { name: 'c', formula: 'a +' }]).problems.join(' ')).toMatch(/Variable c/);
    expect(checkExercise(ex(), 'template', [{ name: 'a' }, vars[1], vars[2]]).problems.join(' ')).toMatch(/a needs a min and max/);
    expect(checkExercise(ex(), 'template', [{ name: 'a', min: 9, max: 1 }, vars[1], vars[2]]).problems.join(' ')).toMatch(/min is above max/);
    expect(checkExercise(ex(), 'template', [vars[0], vars[1], { name: 'c', formula: 'd + 1' }, { name: 'd', formula: 'c + 1' }]).problems.join(' ')).toMatch(/depend on each other/);
  });
  it('refuses an unused variable; a formula input or a condition counts as used', () => {
    expect(checkExercise(ex(), 'template', [...vars, { name: 'd', min: 1, max: 5 }]).problems).toContain('Variable d is not used in any {{placeholder}} or formula: use it or remove it.');
    const withCondition = [...vars, { name: 'cond1', formula: 'a > b', min: 1, max: 1 }];
    expect(usedVariables(ex(), withCondition)).toEqual(new Set(['a', 'b', 'c', 'cond1']));
    expect(checkExercise(ex(), 'template', withCondition).problems).toEqual([]);
  });
  it('warns when the question changes but no answer does', () => {
    const r = checkExercise(ex({ groups: [{ options: [{ option: '7', isCorrect: true, sequenceNumber: 1 }] }], solution: '{{c}}' }), 'template', vars);
    expect(r.warnings.join(' ')).toMatch(/no answer uses a \{\{placeholder\}\}/);
  });
  it('refuses ranges that fit no question and warns when few fit', () => {
    expect(checkExercise(ex(), 'template', [vars[0], vars[1], { name: 'c', formula: 'a + b', min: 100 }]).problems.join(' ')).toMatch(/No values fit/);
    const few = checkExercise(ex(), 'template', [{ name: 'a', min: 1, max: 1 }, { name: 'b', min: 1, max: 2 }, vars[2]]);
    expect(few.problems).toEqual([]);
    expect(few.warnings.join(' ')).toMatch(/Only 2 different questions/);
  });
  it('quick (the list tag) gives the same problems as the full check, without the count', () => {
    const rare = [{ name: 'a', min: 1, max: 100 }, { name: 'b', min: 1, max: 100 }, { name: 'c', formula: 'a + b', min: 199 }];
    const cases: TemplateVariable[][] = [
      vars,
      rare,
      [vars[0], vars[1], { name: 'c', formula: 'a + b', min: 100 }],
      [{ name: 'a', min: 1, max: 1 }, { name: 'b', min: 1, max: 2 }, vars[2]],
      [...vars, { name: 'd', min: 1, max: 5 }],
      [],
    ];
    for (const v of cases) {
      const full = checkExercise(ex(), 'template', v);
      const quick = checkExercise(ex(), 'template', v, { quick: true });
      expect(quick.problems).toEqual(full.problems);
      expect(quick.possible).toBeUndefined();
    }
    // Rare values need the full attempt budget: asking for one question only would miss them.
    expect(checkExercise(ex(), 'template', rare, { quick: true }).problems).toEqual([]);
    expect(generate({ ...ex(), questionBody: ex().questionBody ?? null, variables: rare }, { count: 1, seed: 1, strict: false, distinct: true }).variants).toHaveLength(0);
    // Regular exercises are not generated: the same result either way.
    expect(checkExercise(ex(), 'regular', vars, { quick: true })).toEqual(checkExercise(ex(), 'regular', vars));
  });
  it('stopAfter keeps the first questions of the full run', () => {
    const t = { ...ex(), questionBody: ex().questionBody ?? null, variables: vars };
    const full = generate(t, { count: 50, seed: 1, strict: false, distinct: true });
    const first = generate(t, { count: 50, seed: 1, strict: false, distinct: true, stopAfter: 1 });
    expect(first.variants).toEqual(full.variants.slice(0, 1));
  });
  it('samples have distinct options and the same seed gives the same samples', () => {
    const s1 = samplesOf(ex(), vars, 3, 7);
    expect(s1).toHaveLength(3);
    expect(samplesOf(ex(), vars, 3, 7)).toEqual(s1);
    for (const v of s1) expect(new Set(v.groups[0].options.map((o) => o.option)).size).toBe(2);
  });
});

describe('LaTeX with placeholders', () => {
  it('fills a LaTeX argument with its own braces, never breaking \\frac or powers', () => {
    expect(fill('\\frac{{a}}{{b}}', { a: 12, b: 4 })).toBe('\\frac{12}{4}');
    expect(fill('\\frac{{{a}}}{{{b}}}', { a: 12, b: 4 })).toBe('\\frac{12}{4}');
    expect(fill('x^{{n}} + y_{{i}}', { n: -2, i: 10 })).toBe('x^{-2} + y_{10}');
    expect(fill('\\sqrt{{a}} = {{b}}', { a: 16, b: 4 })).toBe('\\sqrt{16} = 4');
    expect(fill('{{a}} + {{b}}', { a: 3, b: -2 })).toBe('3 + (-2)');
  });
  it('leaves LaTeX grouping and unknown names untouched', () => {
    expect(fill('\\frac{{1}}{{2}} + x^{{2}}', { a: 3 })).toBe('\\frac{{1}}{{2}} + x^{{2}}');
    expect(placeholdersIn('\\frac{{1}}{{2}}')).toEqual([]);
    expect(placeholdersIn('{{a}} and x^{{b}}').map((p) => [p.inner, p.latexArgument])).toEqual([['a', false], ['b', true]]);
  });
  it('a LaTeX template generates valid LaTeX for every variant', () => {
    const t = { questionType: 2, question: 'Simplify $\\frac{{a}}{{b}}$', questionBody: null, hint: 'Divide by {{b}}.', solution: '$\\frac{{a}}{{b}} = {{c}}$', groups: [{ options: [{ option: '{{c}}', isCorrect: true, sequenceNumber: 1 }, { option: '{{c + 1}}', isCorrect: false, sequenceNumber: 2 }] }] };
    const r = generate({ ...t, variables: [{ name: 'b', min: 2, max: 5 }, { name: 'c', min: 2, max: 12 }, { name: 'a', formula: 'b * c' }] }, { count: 20, seed: 3 });
    for (const v of r.variants) {
      expect(v.question).toMatch(/^Simplify \$\\frac\{\d+\}\{\d+\}\$$/);
      expect(v.question).not.toMatch(/\{\{/);
    }
  });
});

describe('Template -> Regular conversion', () => {
  it('fills every field with the chosen values, formulas computed', () => {
    const r = fixedValues(ex(), vars, { a: 4, b: 7 })!;
    expect(r.values).toEqual({ a: 4, b: 7, c: 11 });
    expect(r.texts.questionBody).toBe('4 + 7 = [Blank]');
    expect(r.texts.solution).toBe('4 + 7 = 11');
    expect(r.texts.groups[0].options.map((o) => o.option)).toEqual(['11', '12']);
    expect(checkExercise(r.texts, 'regular', vars).problems).toEqual([]);
  });
  it('refuses values outside the ranges or conditions', () => {
    expect(fixedValues(ex(), vars, { a: 40, b: 7 })).toBeNull();
    expect(fixedValues(ex(), [...vars.slice(0, 2), { name: 'c', formula: 'a + b', max: 5 }], { a: 4, b: 7 })).toBeNull();
  });
  it('keeps LaTeX valid', () => {
    const wide = [{ name: 'a', min: 1, max: 20 }, { name: 'b', min: 1, max: 20 }, { name: 'c', formula: 'a + b' }];
    const r = fixedValues(ex({ question: '$\\frac{{a}}{{b}}$' }), wide, { a: 12, b: 4 })!;
    expect(r.texts.question).toBe('$\\frac{12}{4}$');
  });
});

describe('Regular -> Template proposal', () => {
  it('reads plain arithmetic of Single Choice, Fill in the Blank and Number Pattern', () => {
    const sc = proposeTemplate({ questionType: 2, question: '3 × 4 = ?', questionBody: null, hint: '', solution: '', groups: [{ options: [{ option: '12', isCorrect: true, sequenceNumber: 1 }, { option: '11', isCorrect: false, sequenceNumber: 2 }] }] });
    expect('template' in sc && sc.template.variables.length).toBeTruthy();
    const fb = proposeTemplate(ex({ questionBody: '2 + 3 = [Blank]', groups: [{ options: [{ option: '5', isCorrect: true, sequenceNumber: 1 }] }] }));
    expect('template' in fb && fb.template.questionBody).toMatch(/\{\{/);
    const np = proposeTemplate({ questionType: 10, question: 'Find the missing term', questionBody: null, hint: '', solution: '', groups: [{ options: [2, 4, 6, 8].map((n, i) => ({ option: String(n), isCorrect: i === 3, sequenceNumber: i + 1 })) }] });
    expect('template' in np).toBe(true);
  });
  it('guesses nothing for word questions or other types', () => {
    const word = proposeTemplate({ questionType: 2, question: 'Mia has 3 apples and gets 4 more. How many?', questionBody: null, hint: '', solution: '', groups: [{ options: [{ option: '7', isCorrect: true, sequenceNumber: 1 }] }] });
    expect('reason' in word && word.reason).toMatch(/add variables yourself/);
    expect('reason' in proposeTemplate(ex({ questionType: 7 }))).toBe(true);
  });
});

describe('translations keep the placeholders', () => {
  it('compares the placeholders, not the words', () => {
    expect(samePlaceholders('{{a}} + {{b}} = ?', 'Calculează {{ a }} + {{b}}')).toBe(true);
    expect(samePlaceholders('{{a}} + {{b}}', 'Calculează 3 + {{b}}')).toBe(false);
    expect(samePlaceholders('\\frac{{1}}{{2}}', '\\frac{1}{2}')).toBe(true);
  });
});
