import { GenerateQuestionService } from './generate-question.service';
import { TemplateDraft, TemplateOutput } from './template-import';

const v = (name: string, min: number | null, max: number | null, formula: string | null = null) => ({ name, min, max, formula });
const T = (s: string) => `\\text{${s}}`;

/** Memory Card (type 4): a good template, and one whose answer is left written out. */
const good = (a: number, b: number): TemplateDraft => ({
  regular: { question: T(`What is ${a} × ${b}?`), hint: T('Multiply.'), solution: `${a} \\times ${b} = ${a * b}`, back: String(a * b) },
  template: { question: T('What is {{a}} × {{b}}?'), hint: T('Multiply.'), solution: '{{a}} \\times {{b}} = {{a * b}}', back: '{{a * b}}' },
  variables: [v('a', 2, 10), v('b', 2, 10)],
  example: [{ name: 'a', value: a }, { name: 'b', value: b }],
});
const bad = (a: number, b: number): TemplateDraft => ({ ...good(a, b), template: { ...good(a, b).template, back: String(a * b) } });

describe('Generate template retry', () => {
  it('sends only the failed questions back, and keeps the ones that passed', async () => {
    const calls: Array<{ retry?: { previous: TemplateOutput; problems: string } }> = [];
    const writer = {
      readTemplates: async (_type: number, _text: string, retry?: { previous: TemplateOutput; problems: string }) => {
        calls.push({ retry });
        return retry ? { exercises: [good(6, 7)], skipped: [] } : { exercises: [good(7, 8), bad(6, 7), good(3, 4)], skipped: [] };
      },
    };
    const service = new GenerateQuestionService({} as never, {} as never, writer as never);
    const r = await service.importPreview({ type: 4, mode: 'template', text: 'What is 7 × 8? 56\nWhat is 6 × 7? 42\nWhat is 3 × 4? 12' });

    expect(calls).toHaveLength(2);
    expect(calls[1].retry?.previous.exercises).toHaveLength(1);
    expect(calls[1].retry?.problems).toMatch(/^Exercise 1:\n- /);
    const items = r.data.items as Array<{ problems: string[]; question: { question: string } }>;
    expect(items).toHaveLength(3);
    expect(items.every((it) => it.problems.length === 0)).toBe(true);
  });

  it('does not call Claude again when every template passes', async () => {
    let n = 0;
    const writer = { readTemplates: async () => (n++, { exercises: [good(7, 8)], skipped: [] }) };
    const service = new GenerateQuestionService({} as never, {} as never, writer as never);
    await service.importPreview({ type: 4, mode: 'template', text: 'What is 7 × 8? 56' });
    expect(n).toBe(1);
  });
});
