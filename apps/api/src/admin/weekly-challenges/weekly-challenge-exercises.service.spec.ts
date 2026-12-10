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
  it('removes an exercise from an unplayed Draft', async () => {
    const prisma = fakePrisma([['SELECT id, status FROM weekly_challenges', [{ id: 4n, status: 0 }]]]);
    await expect(service(prisma).remove(4, 9)).resolves.toEqual({ id: 4, exerciseId: 9 });
    expect(prisma.calls.some((c) => c.sql.includes('array_remove'))).toBe(true);
  });

  it('does not remove exercises once students played the challenge', async () => {
    const prisma = fakePrisma([
      ['SELECT id, status FROM weekly_challenges', [{ id: 4n, status: 0 }]],
      ['FROM weekly_challenge_sessions', [{ '?column?': 1 }]],
    ]);
    await expect(service(prisma).remove(4, 9)).rejects.toThrow(/already played/);
    expect(prisma.calls.some((c) => c.sql.includes('array_remove'))).toBe(false);
  });

  it('does not remove exercises from a published challenge', async () => {
    const prisma = fakePrisma([['SELECT id, status FROM weekly_challenges', [{ id: 4n, status: 1 }]]]);
    await expect(service(prisma).remove(4, 9)).rejects.toThrow(/only be removed while the weekly challenge is a Draft/);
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
