import { CHALLENGE_CATEGORIES, LESSON_CATEGORIES, loadLessonContent } from './exercise-content';

/** Which exercises each flow selects: the category_type values sent with the exercise query. */
const fakeDb = () => {
  const calls: Array<{ sql: string; args: unknown[] }> = [];
  return {
    calls,
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
      calls.push({ sql, args });
      if (sql.includes('FROM bx_block_profile_lessons')) return [{ id: 42n, name: 'L', unit_id: 7n, country_id: 1n, category_id: 3n }];
      if (sql.includes('FROM bx_block_profile_micro_lessons')) return [{ id: 5n, lesson_id: 42n, name: 'M', description: null, micro_lesson_type: 0, position: 1 }];
      if (sql.includes('information_schema') || sql.includes('to_regclass')) return [{ ok: true }];
      return [];
    },
  };
};
const categoriesSent = (db: ReturnType<typeof fakeDb>) => db.calls.find((c) => c.sql.includes('category_type = ANY'))!.args[1];

describe('exercise categories (the Exercise and Challenge ticks)', () => {
  it('the lesson flow takes the exercises with the Exercise tick (exercise, both), never AHA', async () => {
    const db = fakeDb();
    await loadLessonContent(db as any, 42n, 1n);
    expect(LESSON_CATEGORIES).toEqual([0, 2]);
    expect(categoriesSent(db)).toEqual([0, 2]);
    expect(db.calls.find((c) => c.sql.includes('category_type = ANY'))!.sql).toMatch(/is_aha IS NOT TRUE/);
  });
  it('Challenge and Puzzle Mix take the exercises with the Challenge tick (challenge, both)', async () => {
    const db = fakeDb();
    await loadLessonContent(db as any, 42n, 1n, CHALLENGE_CATEGORIES);
    expect(categoriesSent(db)).toEqual([1, 2]);
  });
});
