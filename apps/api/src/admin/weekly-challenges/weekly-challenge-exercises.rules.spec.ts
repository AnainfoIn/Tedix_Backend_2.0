import { parseExerciseIds, validateWeeklyExercises } from './weekly-challenge-exercises.rules';

/** A fake database: answers by the first matching SQL fragment. */
function fakePrisma(answers: Array<[string, unknown[]]>) {
  const calls: Array<{ sql: string; args: unknown[] }> = [];
  return {
    calls,
    async $queryRawUnsafe(sql: string, ...args: unknown[]) {
      calls.push({ sql, args });
      if (sql.includes('information_schema.columns') && sql.includes('exercise_ids')) return [{ ok: true }];
      return answers.find(([fragment]) => sql.includes(fragment))?.[1] ?? [];
    },
  };
}

const EXERCISE = 'JOIN bx_block_profile_courses c';
const GRADE_WEEK = 'category_id = $1 AND week_start_date';
const aha = (extra: Record<string, unknown> = {}) => ({
  id: 5n, is_aha: true, lesson_id: 70n, unit_id: 60n, main_id: 50n, course_id: 40n, category_id: 30n, sub_category_id: 20n, country_id: 10n, ...extra,
});
const start = new Date('2026-12-21T00:00:00+02:00');
const end = new Date('2026-12-27T23:59:59+02:00');

function run(prisma: ReturnType<typeof fakePrisma>, input: Record<string, unknown>, current: Record<string, unknown> | null, values: Record<string, unknown> = {}) {
  const errors: Record<string, string[]> = {};
  const data: Record<string, unknown> = {};
  const all = { status: 0, weekStartDate: start, weekEndDate: end, ...(current ?? {}), ...values };
  const args = { data, input, current, files: {}, values: all, add: (field: string, message: string) => void (errors[field] ??= []).push(message) };
  return validateWeeklyExercises({ prisma: prisma as never }, args).then(() => ({ errors, data, values: all }));
}

const draft = { id: 4, status: 0, categoryId: 30, weekStartDate: start, weekEndDate: end };

describe('weekly challenge AHA exercise', () => {
  it('parses ids, drops duplicates and keeps the order', () => {
    expect(parseExerciseIds([3, '1', 3, 2])).toEqual([3, 1, 2]);
    expect(parseExerciseIds([])).toEqual([]);
    expect(parseExerciseIds('1,2')).toBeNull();
    expect(parseExerciseIds([1, 'x'])).toBeNull();
    expect(parseExerciseIds([0])).toBeNull();
  });

  it('saves one AHA exercise and takes the grade, unit, lesson and the rest from it', async () => {
    const prisma = fakePrisma([[EXERCISE, [aha()]]]);
    const { errors, data, values } = await run(prisma, { exerciseIds: [5] }, null);
    expect(errors).toEqual({});
    expect(data).toEqual({
      exercise_ids: ['5'], country_id: 10, category_id: 30, sub_category_id: 20, course_id: 40, main_id: 50, unit_id: 60, lesson_id: 70,
    });
    expect(values).toMatchObject({ categoryId: 30, unitId: 60, lessonId: 70 });
  });

  it('needs exactly one exercise, and it must be an AHA exercise', async () => {
    expect((await run(fakePrisma([]), {}, null)).errors.exerciseIds).toEqual(['Choose the AHA exercise']);
    expect((await run(fakePrisma([]), { exerciseIds: [] }, null)).errors.exerciseIds).toEqual(['Choose the AHA exercise']);
    expect((await run(fakePrisma([]), { exerciseIds: [5, 6] }, null)).errors.exerciseIds[0]).toMatch(/one AHA exercise: choose only one/);
    expect((await run(fakePrisma([[EXERCISE, [aha({ is_aha: false })]]]), { exerciseIds: [5] }, null)).errors.exerciseIds[0]).toMatch(/Only an AHA exercise/);
    expect((await run(fakePrisma([]), { exerciseIds: [5] }, null)).errors.exerciseIds[0]).toMatch(/no longer exists/);
  });

  it('changes the exercise until the challenge goes live (Draft or scheduled), never once live, closed or played', async () => {
    expect((await run(fakePrisma([[EXERCISE, [aha()]]]), { exerciseIds: [5] }, draft)).errors).toEqual({});
    const later = { ...draft, status: 1, weekStartDate: new Date(Date.now() + 3 * 86400000), weekEndDate: new Date(Date.now() + 10 * 86400000) };
    const scheduled = await run(fakePrisma([[EXERCISE, [aha()]]]), { exerciseIds: [5] }, later, { status: 1 });
    expect(scheduled.errors).toEqual({});
    const live = { ...later, weekStartDate: new Date(Date.now() - 86400000) };
    expect((await run(fakePrisma([[EXERCISE, [aha()]]]), { exerciseIds: [5] }, live, { status: 1 })).errors.exerciseIds).toEqual(['The exercise cannot change once the weekly challenge is live or closed']);
    expect((await run(fakePrisma([[EXERCISE, [aha()]]]), { exerciseIds: [5] }, { ...later, status: 2 }, { status: 2 })).errors.exerciseIds[0]).toMatch(/live or closed/);
    const played = await run(fakePrisma([['weekly_challenge_sessions', [{ '?column?': 1 }]]]), { exerciseIds: [5] }, draft);
    expect(played.errors.exerciseIds[0]).toMatch(/already played/);
  });

  it('keeps one weekly challenge per grade and week: a draft, published or closed one blocks it', async () => {
    for (const status of [0, 1, 2]) {
      const prisma = fakePrisma([[EXERCISE, [aha()]], [GRADE_WEEK, [{ title: 'Taken', status }]]]);
      const { errors, data } = await run(prisma, { exerciseIds: [5] }, null);
      expect(errors.exerciseIds[0]).toMatch(/already has a weekly challenge for this week \(“Taken”/);
      const check = prisma.calls.find((c) => c.sql.includes(GRADE_WEEK))!;
      expect(check.args).toEqual([30n, start.toISOString(), end.toISOString(), null]);
      expect(data.exercise_ids).toEqual(['5']); // refused as a whole: the records service writes nothing
    }
  });

  it('checks the grade again when a draft gets an exercise of another grade or moves to another week', async () => {
    const other = fakePrisma([[EXERCISE, [aha({ category_id: 31n })]], [GRADE_WEEK, [{ title: 'Taken', status: 0 }]]]);
    expect((await run(other, { exerciseIds: [5] }, draft)).errors.exerciseIds[0]).toMatch(/already has a weekly challenge/);
    expect(other.calls.find((c) => c.sql.includes(GRADE_WEEK))!.args[3]).toBe(4n);
    const same = fakePrisma([[EXERCISE, [aha()]], [GRADE_WEEK, [{ title: 'Taken', status: 0 }]]]);
    expect((await run(same, { exerciseIds: [5] }, draft)).errors).toEqual({});
    // Moved to another week: checked again.
    const moved = fakePrisma([[EXERCISE, [aha()]], [GRADE_WEEK, [{ title: 'Taken', status: 2 }]]]);
    const next = new Date(start.getTime() + 7 * 86400000);
    expect((await run(moved, { exerciseIds: [5] }, draft, { weekStartDate: next, weekEndDate: new Date(end.getTime() + 7 * 86400000) })).errors.exerciseIds[0]).toMatch(/“Taken”, closed/);
  });

  it('leaves saved challenges alone when the exercise is not sent (older ones with several exercises keep working)', async () => {
    const prisma = fakePrisma([]);
    const { errors, data } = await run(prisma, { title: 'X' }, { ...draft, status: 2 });
    expect(errors).toEqual({});
    expect(data).toEqual({});
  });

  it('does not publish while the exercise has no question', async () => {
    const blank: Array<[string, unknown[]]> = [['question_id IS NULL', [{ name: 'AHA one' }]], [EXERCISE, [aha()]]];
    const created = await run(fakePrisma(blank), { exerciseIds: [5], status: 1 }, null, { status: 1 });
    expect(created.errors.status[0]).toMatch(/cannot be published: 1 exercise has no question yet \(“AHA one”\)/);
    const asDraft = await run(fakePrisma(blank), { exerciseIds: [5] }, null);
    expect(asDraft.errors).toEqual({});
  });

  it('checks the saved exercise when a Draft is published without sending it', async () => {
    const prisma = fakePrisma([['question_id IS NULL', [{ name: 'A' }]]]);
    const { errors } = await run(prisma, { status: 1 }, draft, { status: 1 });
    expect(errors.status[0]).toMatch(/1 exercise has no question yet/);
    expect(prisma.calls.find((c) => c.sql.includes('question_id IS NULL'))!.args).toEqual([4n]);
    expect((await run(fakePrisma([]), { status: 1 }, draft, { status: 1 })).errors).toEqual({});
  });
});
