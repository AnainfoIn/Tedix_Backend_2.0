import { ExerciseEditorService } from './exercise-editor.service';

/** A fake database for one exercise (id 5) with question 50, answering the editor's SQL and recording writes. */
class FakeDb {
  writes: Array<{ sql: string; args: unknown[] }> = [];
  variables = [{ name: 'a', value_type: 'integer', min_val: 1, max_val: 9, formula: null }, { name: 'b', value_type: 'integer', min_val: 1, max_val: 9, formula: null }, { name: 'c', value_type: 'integer', min_val: null, max_val: null, formula: 'a + b' }];
  $transaction = async (fn: (tx: any) => any) => fn(this);
  $queryRawUnsafe = async (sql: string, ..._args: unknown[]) => {
    const t = sql.replace(/\s+/g, ' ');
    if (t.includes('to_regclass') || t.includes('information_schema')) return [{ ok: false }];
    if (t.startsWith('SELECT id, micro_lesson_id FROM bx_block_assessmenttest_assessments')) return [{ id: 5, micro_lesson_id: 9 }];
    if (t.startsWith('SELECT 1 FROM bx_block_assessmenttest_assessments')) return [];
    if (t.startsWith('SELECT name, value_type, min_val, max_val, formula FROM bx_block_assessmenttest_variables')) return this.variables;
    if (t.startsWith('SELECT id FROM answer_option_groups') || t.startsWith('SELECT o.id FROM')) return [];
    if (t.startsWith('INSERT INTO bx_block_assessmenttest_questionbanks')) return [{ id: 50 }];
    if (t.startsWith('INSERT INTO answer_option_groups')) return [{ id: 70 }];
    throw new Error(`unexpected query: ${t}`);
  };
  $executeRawUnsafe = async (sql: string, ...args: unknown[]) => {
    this.writes.push({ sql: sql.replace(/\s+/g, ' '), args });
    return 1;
  };
  wrote = (start: string) => this.writes.filter((w) => w.sql.trim().startsWith(start));
}

const body = (o: Record<string, unknown> = {}, q: Record<string, unknown> = {}) => ({
  name: 'Addition up to 20',
  isAha: false,
  categoryType: 2,
  question: {
    id: 50,
    questionType: 3,
    question: 'Fill in the blank.',
    questionBody: '{{a}} + {{b}} = [Blank]',
    hint: 'Start at {{a}}.',
    solution: '{{a}} + {{b}} = {{c}}',
    groups: [{ id: null, options: [{ id: null, option: '{{c}}', isCorrect: true, sequenceNumber: 1 }, { id: null, option: '{{c + 1}}', isCorrect: false, sequenceNumber: null }] }],
    ...q,
  },
  ...o,
});
const VARS = [{ name: 'a', min: 1, max: 9 }, { name: 'b', min: 1, max: 9 }, { name: 'c', formula: 'a + b' }];

describe('editor save with Regular / Template', () => {
  it('Template: saves the type and replaces the variable rows in the same transaction', async () => {
    const db = new FakeDb();
    await new ExerciseEditorService(db as any).save(5, body({ questionbankType: 'template', variables: VARS }));
    const update = db.wrote('UPDATE bx_block_assessmenttest_questionbanks')[0];
    expect(update.sql).toContain('questionbank_type = COALESCE($8, questionbank_type)');
    expect(update.args[7]).toBe('template');
    expect(db.wrote('DELETE FROM bx_block_assessmenttest_variables')).toHaveLength(1);
    expect(db.wrote('INSERT INTO bx_block_assessmenttest_variables').map((w) => w.args[1])).toEqual(['a', 'b', 'c']);
  });

  it('Template: refuses an unused variable, with the same message as the editor; nothing is written', async () => {
    const db = new FakeDb();
    await expect(new ExerciseEditorService(db as any).save(5, body({ questionbankType: 'template', variables: [...VARS, { name: 'd', min: 1, max: 5 }] }))).rejects.toMatchObject({
      response: { problems: ['Variable d is not used in any {{placeholder}} or formula: use it or remove it.'] },
    });
    expect(db.writes).toHaveLength(0);
  });

  it('Regular: refuses placeholders left in, naming each field', async () => {
    const db = new FakeDb();
    const p = new ExerciseEditorService(db as any).save(5, body({ questionbankType: 'regular' }));
    await expect(p).rejects.toMatchObject({ response: { problems: expect.arrayContaining([expect.stringMatching(/^Question body: replace \{\{a\}\}/), expect.stringMatching(/^Answer 1: replace \{\{c\}\}/)]) } });
    expect(db.writes).toHaveLength(0);
  });

  it('Regular with fixed values: saved as regular, variables kept unless deleteVariables', async () => {
    const fixed = { questionBody: '4 + 7 = [Blank]', hint: 'Start at 4.', solution: '4 + 7 = 11', groups: [{ id: null, options: [{ id: null, option: '11', isCorrect: true, sequenceNumber: 1 }, { id: null, option: '12', isCorrect: false, sequenceNumber: null }] }] };
    const keep = new FakeDb();
    await new ExerciseEditorService(keep as any).save(5, body({ questionbankType: 'regular' }, fixed));
    expect(keep.wrote('UPDATE bx_block_assessmenttest_questionbanks')[0].args[7]).toBe('regular');
    expect(keep.wrote('DELETE FROM bx_block_assessmenttest_variables')).toHaveLength(0);
    const drop = new FakeDb();
    await new ExerciseEditorService(drop as any).save(5, body({ questionbankType: 'regular', deleteVariables: true }, fixed));
    expect(drop.wrote('DELETE FROM bx_block_assessmenttest_variables')).toHaveLength(1);
  });

  it('Regular keeps LaTeX: \\frac{{1}}{{2}} and x^{{2}} are not placeholders', async () => {
    const db = new FakeDb();
    db.variables = [];
    await new ExerciseEditorService(db as any).save(5, body({ questionbankType: 'regular' }, { questionBody: '$\\frac{{1}}{{2}} + x^{{2}}$ = [Blank]', hint: 'h', solution: 's', groups: [{ id: null, options: [{ id: null, option: '\\frac{1}{2}', isCorrect: true, sequenceNumber: 1 }] }] }));
    expect(db.wrote('UPDATE bx_block_assessmenttest_questionbanks')[0].args[2]).toBe('$\\frac{{1}}{{2}} + x^{{2}}$ = [Blank]');
  });

  it('Number Line cannot be a Template', async () => {
    const db = new FakeDb();
    await expect(new ExerciseEditorService(db as any).save(5, body({ questionbankType: 'template', variables: VARS }, { questionType: 13 }))).rejects.toMatchObject({ response: { problems: [expect.stringMatching(/Number Line can only be Regular/)] } });
  });

  it('without questionbankType (older callers) nothing about the type or variables changes', async () => {
    const db = new FakeDb();
    await new ExerciseEditorService(db as any).save(5, body());
    expect(db.wrote('UPDATE bx_block_assessmenttest_questionbanks')[0].args[7]).toBeNull();
    expect(db.wrote('DELETE FROM bx_block_assessmenttest_variables')).toHaveLength(0);
  });

  it('refuses a bad mode or a variable without a name or with a non-number range', () => {
    expect(() => ExerciseEditorService.parse(body({ questionbankType: 'other' }))).toThrow(/Choose Regular or Template/);
    expect(() => ExerciseEditorService.parse(body({ questionbankType: 'template', variables: [{ name: '', min: 1, max: 2 }] }))).toThrow(/Variable 1 has no name/);
    expect(() => ExerciseEditorService.parse(body({ questionbankType: 'template', variables: [{ name: 'a', min: 'x', max: 2 }] }))).toThrow(/a: min must be a number/);
  });
});
