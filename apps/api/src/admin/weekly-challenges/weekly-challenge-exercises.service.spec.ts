import { WeeklyChallengeExercisesService } from './weekly-challenge-exercises.service';

/** A fake database: answers by the first matching SQL fragment; db-change checks pass. */
function fakePrisma(answers: Array<[string, unknown[]]>) {
  const calls: Array<{ sql: string; args: unknown[] }> = [];
  return {
    calls,
    async $queryRawUnsafe(sql: string, ...args: unknown[]) {
      calls.push({ sql, args });
      if (sql.includes('information_schema.columns') || sql.includes(' AS ok')) return [{ ok: true }];
      return answers.find(([fragment]) => sql.includes(fragment))?.[1] ?? [];
    },
  };
}
const service = (prisma: ReturnType<typeof fakePrisma>) => new WeeklyChallengeExercisesService(prisma as never);

describe('WeeklyChallengeExercisesService', () => {
  it('lists a unit\'s AHA exercises with the upcoming week and whether the grade already has a challenge then', async () => {
    const prisma = fakePrisma([
      ['FROM bx_block_profile_units u', [{ id: 60n, name: 'Fractions', category_id: 30n, grade_name: 'Grade 5' }]],
      ['x.is_aha IS TRUE', [
        { id: 9n, name: 'AHA one', question_type: 1, question: 'q', has_question: true, needs_review: false, micro_lesson_id: 2n, micro_lesson_name: 'M', lesson_id: 7n, lesson_name: 'L' },
      ]],
      ['unnest(w.exercise_ids) AS e(exercise_id)', [{ exercise_id: 9n, id: 3n, title: 'Earlier', status: 2, week_start_date: '2026-11-30', week_end_date: '2026-12-06' }]],
      ['WHERE category_id = $1', [{ id: 6n, title: 'Taken', status: 0, week_start_date: new Date(Date.now() + 8 * 86400000), week_end_date: new Date(Date.now() + 8 * 86400000 + 3600_000) }]],
    ]);
    const r = await service(prisma).unitAha(60, 4);
    expect(r.unit).toEqual({ id: 60, name: 'Fractions', gradeId: 30, gradeName: 'Grade 5' });
    expect(r.exercises.map((x) => [x.id, x.lessonName, x.hasQuestion, x.usedIn.map((u: Record<string, unknown>) => u.id)])).toEqual([[9, 'L', true, [3]]]);
    expect(r.weeks).toHaveLength(8);
    // Monday 00:00 India time is Sunday 18:30 UTC; a week is 7 days less a second (no summer time in India).
    expect(r.weeks.every((w) => w.start.toISOString().endsWith('T18:30:00.000Z') && w.start.getUTCDay() === 0 && w.end.getTime() - w.start.getTime() === 7 * 86400000 - 1000)).toBe(true);
    expect(r.weeks.map((w) => w.start.getTime())).toEqual([...r.weeks.map((w) => w.start.getTime())].sort());
    expect(r.weeks.filter((w) => w.taken).map((w) => w.taken)).toEqual([{ id: 6, title: 'Taken', status: 0 }]);
    expect(r.upcomingWeek).toBe(r.weeks[0]);
    const taken = prisma.calls.find((c) => c.sql.includes('WHERE category_id = $1'))!;
    expect(taken.args[0]).toBe(30n);
    expect(taken.args[3]).toBe(4n);
  });

  it('lists a grade\'s units that have AHA exercises, with their place in the curriculum', async () => {
    const prisma = fakePrisma([['x.is_aha IS TRUE\n        WHERE c.category_id', [{ id: 60n, name: 'Fractions', main_name: 'Numbers', master_name: 'Math 5', subject_name: 'Math', aha: 2 }]]]);
    await expect(service(prisma).ahaUnits(30)).resolves.toEqual([{ id: 60, name: 'Fractions', path: 'Math › Math 5 › Numbers', aha: 2 }]);
    expect(prisma.calls.at(-1)!.args).toEqual([30n]);
  });

  it('answers 404 for an unknown unit', async () => {
    await expect(service(fakePrisma([])).unitAha(99)).rejects.toThrow(/Unit not found/);
  });

  it('lists the saved exercises with question, review and the other challenges using them', async () => {
    const prisma = fakePrisma([
      ['SELECT id, status FROM weekly_challenges', [{ id: 4n, status: 0 }]],
      ['WITH ORDINALITY', [
        { id: 9n, name: 'Find the LCD', question_type: 1, question: 'q', micro_lesson_id: 2n, micro_lesson_name: 'M', lesson_id: 7n, has_question: true, needs_review: true },
        { id: 8n, name: 'True or false', question_type: null, question: null, micro_lesson_id: 2n, micro_lesson_name: 'M', lesson_id: 7n, has_question: false, needs_review: false },
      ]],
      ['unnest(w.exercise_ids) AS e(exercise_id)', [
        { exercise_id: 9n, id: 6n, title: 'Later', status: 0, week_start_date: '2026-12-21', week_end_date: '2026-12-27' },
        { exercise_id: 9n, id: 3n, title: 'Earlier', status: 2, week_start_date: '2026-11-30', week_end_date: '2026-12-06' },
      ]],
    ]);
    const rows = await service(prisma).list(4);
    expect(rows.map((r) => [r.id, r.hasQuestion, r.needsReview, r.usedIn.map((u: Record<string, unknown>) => [u.id, u.status])])).toEqual([
      [9, true, true, [[6, 0], [3, 2]]],
      [8, false, false, []],
    ]);
    const usage = prisma.calls.find((c) => c.sql.includes('AS e(exercise_id)'))!;
    expect(usage.args).toEqual([['9', '8'], 4n]);
  });
});
