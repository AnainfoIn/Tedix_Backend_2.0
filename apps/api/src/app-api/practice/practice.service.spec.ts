import { ExerciseContent } from '../lesson/exercise-content';
import { PracticeService } from './practice.service';
import { readAttempt, signAttempt } from './attempt-token';

const SECRET = 'test-secret-test-secret-test-secret-1234';
let served: ExerciseContent[] = [];
jest.mock('../lesson/exercise-content', () => {
  const real = jest.requireActual('../lesson/exercise-content');
  return { ...real, loadExercisesByIds: jest.fn(async () => served) };
});

const content = (o: Partial<ExerciseContent>): ExerciseContent => ({
  format: 1, exerciseId: 812, questionId: 9001, microLessonId: 5, name: 'E', questionType: 2, questionbankType: 'regular',
  question: '3 + 4 = ?', questionBody: null, hint: 'Start at 3.', solution: '3 + 4 = 7', images: [],
  groups: [{ key: 'g1', shapeType: null, options: [
    { key: 'g1o1', optionId: 1, text: '7', isCorrect: true, sequenceNumber: null },
    { key: 'g1o2', optionId: 2, text: '8', isCorrect: false, sequenceNumber: null },
  ] }],
  ...o,
} as ExerciseContent);
const REGULAR = content({});
const TEMPLATE = content({
  questionbankType: 'template',
  question: '{{a}} + {{b}} = ?', hint: 'Start at {{a}}.', solution: '{{a}} + {{b}} = {{c}}',
  groups: [{ key: 'g1', shapeType: null, options: [
    { key: 'g1o1', optionId: 1, text: '{{c}}', isCorrect: true, sequenceNumber: null },
    { key: 'g1o2', optionId: 2, text: '{{c + 1}}', isCorrect: false, sequenceNumber: null },
  ] }] as any,
  variables: [{ name: 'a', min: 1, max: 50 }, { name: 'b', min: 1, max: 50 }, { name: 'c', formula: 'a + b' }],
});
const LATEX = content({ question: 'Simplify $\\frac{{1}}{{2}} + x^{{2}}$', solution: '$\\frac{1}{2}$' });

const setup = () => {
  const frozen = new Map<string, ExerciseContent>();
  const versions = {
    idFor: async (_db: unknown, _kind: string, _id: number, _lang: bigint, c: ExerciseContent) => (frozen.set('55', c), 55n),
    get: async (_db: unknown, ids: bigint[]) => new Map(ids.map((id) => [String(id), frozen.get(String(id))!])),
  };
  const prisma = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const t = strings.join('?');
      if (t.includes('FROM accounts a')) return [{ app_language_id: 1, country_id: 3 }];
      return [{ id: 812 }];
    },
  };
  const profiles = { currentUnit: async () => ({ unit: { id: 4n } }) };
  const storage = { urlsForBlobs: async () => new Map() };
  return new PracticeService(prisma as any, versions as any, storage as any, profiles as any, { app: { jwtSecret: SECRET } } as any);
};
const optionKey = (r: any, text: string) => r.exercise.options.find((o: any) => o.text === text).key;

describe('Challenge and AHA', () => {
  it('Regular: always the saved values', async () => {
    served = [REGULAR];
    const s = setup();
    const a = await s.challenge(7n, { unitId: 4 });
    const b = await s.challenge(7n, { unitId: 4 });
    expect(a).toMatchObject({ source: 'challenge', mode: 'regular', gradable: true, exercise: { question: '3 + 4 = ?' } });
    expect(b.exercise.question).toBe('3 + 4 = ?');
  });

  it('Template: new values on each fetch, and the answer is graded against those values', async () => {
    served = [TEMPLATE];
    const s = setup();
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const r: any = await s.aha(7n);
      expect(r).toMatchObject({ source: 'aha', mode: 'template' });
      expect(r.exercise.question).toMatch(/^\d+ \+ \d+ = \?$/);
      seen.add(r.exercise.question);
      const [x, y] = r.exercise.question.match(/\d+/g).map(Number);
      const right = await s.answer(7n, r.attemptToken, { optionKeys: [optionKey(r, String(x + y))] });
      expect(right.result).toBe('correct');
      const wrong = await s.answer(7n, r.attemptToken, { optionKeys: [optionKey(r, String(x + y + 1))] });
      expect(wrong.result).toBe('wrong');
      expect((await s.hint(7n, r.attemptToken)).hint).toBe(`Start at ${x}.`);
      expect((await s.solution(7n, r.attemptToken)).solution).toBe(`${x} + ${y} = ${x + y}`);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('LaTeX is served unchanged for a Regular exercise', async () => {
    served = [LATEX];
    const r: any = await setup().challenge(7n, {});
    expect(r.exercise.question).toBe('Simplify $\\frac{{1}}{{2}} + x^{{2}}$');
    expect((await setup().challenge(7n, {})).mode).toBe('regular');
  });

  it('a template that cannot make a question is skipped; none left gives NO_EXERCISE', async () => {
    const broken = { ...TEMPLATE, variables: [{ name: 'a', min: 1, max: 2 }, { name: 'b', min: 1, max: 2 }, { name: 'c', formula: 'a + b', min: 100 }] } as ExerciseContent;
    served = [broken, REGULAR];
    expect((await setup().challenge(7n, {})).mode).toBe('regular');
    served = [broken];
    await expect(setup().challenge(7n, {})).rejects.toMatchObject({ code: 'NO_EXERCISE' });
  });

  it('refuses a token of another account, a forged one or an expired one', async () => {
    served = [REGULAR];
    const s = setup();
    const r: any = await s.challenge(7n, {});
    await expect(s.answer(8n, r.attemptToken, { optionKeys: [optionKey(r, '7')] })).rejects.toMatchObject({ code: 'ATTEMPT_INVALID' });
    await expect(s.answer(7n, r.attemptToken + 'x', { optionKeys: [optionKey(r, '7')] })).rejects.toMatchObject({ code: 'ATTEMPT_INVALID' });
    const claims = readAttempt(SECRET, r.attemptToken)!;
    const expired = signAttempt(SECRET, { ...claims, exp: Math.floor(Date.now() / 1000) - 1 });
    await expect(s.hint(7n, expired)).rejects.toMatchObject({ code: 'ATTEMPT_INVALID' });
  });
});
