import { analysePaste } from './paste-analysis';

describe('paste analysis', () => {
  it('suggests Template for arithmetic and number patterns, Regular for words, options and True/False', () => {
    const r = analysePaste(['2+3=5', '12 - ? = 7', '2, 4, 6, ?', 'Mia has 3 apples and gets 4 more. How many? 7', 'Capital of France? a) Paris b) Lyon. Answer: a', 'Which are even? a) 2 b) 3 c) 4. Answers: a, c', 'True or false: 7 is prime. Answer: true']);
    expect(r.lines.map((l) => [l.kind, l.suggestions[0].type, l.suggestions[0].mode])).toEqual([
      ['arithmetic', 7, 'template'],
      ['arithmetic', 7, 'template'],
      ['number_pattern', 10, 'template'],
      ['word', 2, 'regular'],
      ['choice', 2, 'regular'],
      ['multiple_choice', 3, 'regular'],
      ['true_false', 2, 'regular'],
    ]);
    // the most common suggestion wins: 3 lines read as Regular Single Choice, 2 as Template Fill in the Blank
    expect(r.overall).toMatchObject({ type: 2, mode: 'regular', lines: 3 });
  });
  it('arithmetic lines also offer Single Choice as a Template and a Regular choice', () => {
    const [l] = analysePaste(['7 × 8 = 56']).lines;
    expect(l.suggestions.map((s) => `${s.type}:${s.mode}`)).toEqual(['7:template', '2:template', '7:regular']);
  });
  it('LaTeX lines stay Regular suggestions (no template guessing)', () => {
    const [l] = analysePaste(['Simplify $\\frac{6}{8}$. Answer: $\\frac{3}{4}$']).lines;
    expect(l.suggestions[0].mode).toBe('regular');
  });
});

describe('template skip reasons', () => {
  it('explains a line that is not plain arithmetic', () => {
    const { templateSkipReason } = jest.requireActual('./generate-question.service');
    expect(templateSkipReason('cannot read "M"')).toMatch(/not plain arithmetic/);
    expect(templateSkipReason('the answer is wrong')).toBe('the answer is wrong');
  });
});
