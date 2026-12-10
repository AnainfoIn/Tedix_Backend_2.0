import { isChallengeExercise, parseExerciseIds, validateWeeklyExercises } from './weekly-challenge-exercises.rules';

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

function run(prisma: ReturnType<typeof fakePrisma>, input: Record<string, unknown>, current: Record<string, unknown> | null, values: Record<string, unknown> = {}) {
  const errors: Record<string, string[]> = {};
  const data: Record<string, unknown> = {};
  const args = {
    data, input, current, files: {},
    values: { lessonId: 7, status: 0, ...(current ?? {}), ...values },
    add: (field: string, message: string) => void (errors[field] ??= []).push(message),
  };
  return validateWeeklyExercises({ prisma: prisma as never }, args).then(() => ({ errors, data }));
}

const future = new Date(Date.now() + 7 * 86400000);

describe('weekly challenge exercises', () => {
  it('reads the Challenge tick like the micro lesson page', () => {
    expect(isChallengeExercise({ has_flag: true, flag_challenge: true, category_type: 0 })).toBe(true);
    expect(isChallengeExercise({ has_flag: true, flag_challenge: false, category_type: 1 })).toBe(false);
    expect(isChallengeExercise({ category_type: 1 })).toBe(true);
    expect(isChallengeExercise({ category_type: 2 })).toBe(true);
    expect(isChallengeExercise({ category_type: 0 })).toBe(false);
    expect(isChallengeExercise({ category_type: 1, is_aha: true })).toBe(false);
  });

  it('parses ids, drops duplicates and keeps the order', () => {
    expect(parseExerciseIds([3, '1', 3, 2])).toEqual([3, 1, 2]);
    expect(parseExerciseIds([])).toEqual([]);
    expect(parseExerciseIds('1,2')).toBeNull();
    expect(parseExerciseIds([1, 'x'])).toBeNull();
    expect(parseExerciseIds([0])).toBeNull();
  });

  it('saves the picked exercises with a new challenge when they are all in its lesson', async () => {
    const prisma = fakePrisma([['FROM exercises x', [{ id: 5n }, { id: 9n }]]]);
    const { errors, data } = await run(prisma, { exerciseIds: [9, 5] }, null);
    expect(errors).toEqual({});
    expect(data.exercise_ids).toEqual(['9', '5']);
    const check = prisma.calls.find((c) => c.sql.includes('FROM exercises x'))!;
    expect(check.args).toEqual([['9', '5'], 7n]);
  });

  it('refuses exercises from another lesson and an empty selection', async () => {
    const other = await run(fakePrisma([['FROM exercises x', [{ id: 5n }]]]), { exerciseIds: [5, 6] }, null);
    expect(other.errors.exerciseIds[0]).toMatch(/1 of the picked exercises is not in this lesson/);
    expect(other.data.exercise_ids).toBeUndefined();
    const empty = await run(fakePrisma([]), { exerciseIds: [] }, null);
    expect(empty.errors.exerciseIds).toEqual(['Pick at least one exercise']);
  });

  it('changes the exercises of a Draft, not of a published or played challenge', async () => {
    const draft = { id: 4, status: 0, lessonId: 7, weekEndDate: future };
    const ok = await run(fakePrisma([['FROM exercises x', [{ id: 5n }]]]), { exerciseIds: [5] }, draft);
    expect(ok.errors).toEqual({});
    const published = await run(fakePrisma([['FROM exercises x', [{ id: 5n }]]]), { exerciseIds: [5] }, { ...draft, status: 1 });
    expect(published.errors.exerciseIds).toEqual(['Exercises can only be changed while the weekly challenge is a Draft']);
    const backToDraft = await run(fakePrisma([['FROM exercises x', [{ id: 5n }]]]), { exerciseIds: [5], status: 0 }, { ...draft, status: 1 }, { status: 0 });
    expect(backToDraft.errors).toEqual({});
    const played = await run(fakePrisma([['weekly_challenge_sessions', [{ '?column?': 1 }]]]), { exerciseIds: [5] }, draft);
    expect(played.errors.exerciseIds[0]).toMatch(/already played/);
  });

  it('refuses a lesson change that keeps the old lesson\'s exercises', async () => {
    const current = { id: 4, status: 0, lessonId: 7, weekEndDate: future };
    const kept = await run(fakePrisma([['cardinality(exercise_ids)', [{ n: 3 }]]]), { lessonId: 8 }, current, { lessonId: 8 });
    expect(kept.errors.exerciseIds[0]).toMatch(/previous lesson/);
    const none = await run(fakePrisma([['cardinality(exercise_ids)', [{ n: 0 }]]]), { lessonId: 8 }, current, { lessonId: 8 });
    expect(none.errors).toEqual({});
  });

  it('leaves requests without exerciseIds alone', async () => {
    const prisma = fakePrisma([]);
    const { errors, data } = await run(prisma, { title: 'X' }, null);
    expect(errors).toEqual({});
    expect(data).toEqual({});
    expect(prisma.calls).toHaveLength(0);
  });

  it('does not publish while a picked exercise has no question', async () => {
    const blank = [['question_id IS NULL', [{ name: 'True or false' }]], ['FROM exercises x', [{ id: 5n }, { id: 6n }]]] as Array<[string, unknown[]]>;
    const created = await run(fakePrisma(blank), { exerciseIds: [5, 6], status: 1 }, null, { status: 1 });
    expect(created.errors.status[0]).toMatch(/cannot be published: 1 exercise has no question yet \(“True or false”\)/);
    const draft = await run(fakePrisma(blank), { exerciseIds: [5, 6] }, null, { status: 0 });
    expect(draft.errors).toEqual({});
    expect(draft.data.exercise_ids).toEqual(['5', '6']);
  });

  it('checks the saved exercises when a Draft is published without sending them', async () => {
    const current = { id: 4, status: 0, lessonId: 7, weekEndDate: future };
    const prisma = fakePrisma([['question_id IS NULL', [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]]]);
    const { errors } = await run(prisma, { status: 1 }, current, { status: 1 });
    expect(errors.status[0]).toMatch(/4 exercises have no question yet \(“A”, “B”, “C” and 1 more\)/);
    const check = prisma.calls.find((c) => c.sql.includes('question_id IS NULL'))!;
    expect(check.sql).toContain('unnest(w.exercise_ids)');
    expect(check.args).toEqual([4n]);
  });

  it('publishes when every exercise has its question (Needs review does not block)', async () => {
    const ok = await run(fakePrisma([['FROM exercises x', [{ id: 5n }]]]), { exerciseIds: [5], status: 1 }, null, { status: 1 });
    expect(ok.errors).toEqual({});
    const current = { id: 4, status: 0, lessonId: 7, weekEndDate: future };
    const saved = await run(fakePrisma([]), { status: 1 }, current, { status: 1 });
    expect(saved.errors).toEqual({});
  });

  it('does not re-check a challenge that stays Published with the same exercises', async () => {
    const current = { id: 4, status: 1, lessonId: 7, weekEndDate: future };
    const prisma = fakePrisma([['question_id IS NULL', [{ name: 'A' }]]]);
    const { errors } = await run(prisma, { weekEndDate: future }, current, { status: 1 });
    expect(errors).toEqual({});
    expect(prisma.calls.some((c) => c.sql.includes('question_id IS NULL'))).toBe(false);
  });
});
