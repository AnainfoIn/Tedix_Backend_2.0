import { samplesOf } from './exercise-mode';
import { templatize } from './templatize';

const q = (question: string, options: Array<[string, boolean]>, extra: Record<string, unknown> = {}) => ({
  questionType: 2, question, questionBody: null, hint: 'Gandeste', solution: '',
  groups: [{ shapeType: null, options: options.map(([option, isCorrect], i) => ({ option, isCorrect, sequenceNumber: i + 1 })) }],
  ...extra,
});

describe('Generate template from a pasted question', () => {
  it('Memory Card: 7 × 8 with 56 on the back becomes {{a}} × {{b}} and {{a * b}}', () => {
    const r = templatize(q('Cat face 7 × 8?', [['56', true]], { questionType: 9 }));
    expect(r.question.question).toBe('Cat face {{a}} × {{b}}?');
    expect(r.question.groups[0].options[0].option).toBe('{{a * b}}');
    expect(r.variables.map((v) => [v.name, v.min, v.max])).toEqual([['a', 1, 10], ['b', 1, 10]]);
    expect(r.problems).toEqual([]);
  });

  it('distractors follow the correct answer as offsets', () => {
    const r = templatize(q('12 + 5 = ?', [['17', true], ['16', false], ['18', false]]));
    expect(r.question.groups[0].options.map((o) => o.option)).toEqual(['{{a + b}}', '{{a + b - 1}}', '{{a + b + 1}}']);
    expect(r.variables[0]).toMatchObject({ name: 'a', min: 10, max: 99 });
  });

  it('keeps LaTeX arguments as placeholders and compiles', () => {
    const r = templatize(q('\\frac{6}{3} = ?', [['2', true]]));
    expect(r.question.question).toBe('\\frac{{a}}{{b}} = ?');
    expect(r.question.groups[0].options[0].option).toBe('{{a / b}}');
    const [s] = samplesOf(r.question as never, r.variables, 1, 1);
    expect(s.question).toMatch(/^\\frac\{\d+\}\{\d+\} = \?$/);
  });

  it('says so when nothing can vary or no answer follows', () => {
    expect(templatize(q('Capitala Frantei?', [['Paris', true]])).problems[0]).toMatch(/no number/);
    expect(templatize(q('How many legs has a cat with 1 tail?', [['4', true]])).problems[0]).toMatch(/No answer follows/);
  });
});

describe('Generate template for pasted Memory Card questions (import preview)', () => {
  it('reads with Claude, then turns the numbers into variables', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { GenerateQuestionService } = require('./generate-question.service');
    const writer = { read: jest.fn().mockResolvedValue({ exercises: [{ question: 'Cat face 7 × 8?', back: '56', hint: 'Inmulteste', solution: '7 × 8 = 56' }], skipped: [] }) };
    const service = new GenerateQuestionService({} as never, {} as never, writer as never);
    const r = await service.importPreview({ type: 4, text: 'Cat face 7 × 8? Answer: 56', mode: 'template' });
    const item = r.data.items[0];
    expect(item).toMatchObject({ kind: 'exercise', mode: 'template' });
    expect(item.question.question).toContain('Cat face {{a}} × {{b}}?');
    expect(item.question.groups[0].options[0].option).toContain('{{a * b}}');
    expect(item.question.solution).toContain('{{a}} × {{b}} = {{a * b}}');
    expect(item.variables.map((v: { name: string }) => v.name)).toEqual(['a', 'b']);
  });
});
