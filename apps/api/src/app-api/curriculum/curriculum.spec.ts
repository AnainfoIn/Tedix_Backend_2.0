import { Prisma } from '@prisma/client';
import { CurriculumService } from './curriculum.service';

/**
 * Which grade GET /curriculum opens. The grade lookup is the first query; the fake database answers
 * it with no row (404), so the test reads which grade id was asked for without building a curriculum.
 */
async function gradeAskedFor(gradeIdParam: number | undefined, selectedUnitGrade: number | null): Promise<number> {
  let asked: number | undefined;
  const prisma = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = Prisma.sql(strings, ...values);
      if (q.text.includes('FROM categories WHERE id =')) asked = Number(q.values[0]);
      return [];
    },
  };
  const profiles = {
    profile: async () => ({ id: 60n, unitid: null, country_id: 1, grade_id: 9 }),
    currentUnit: async () => ({ unit: selectedUnitGrade == null ? null : { id: 120, grade: { id: selectedUnitGrade, name: `Grade ${selectedUnitGrade}` } }, source: 'saved' }),
  };
  const service = new CurriculumService(prisma as any, {} as any, profiles as any);
  await expect(service.get(7n, gradeIdParam, false)).rejects.toMatchObject({ status: 404 });
  return asked!;
}

describe('GET /curriculum: which grade opens (account grade 9)', () => {
  it('without gradeId: the grade of the selected unit (12)', async () => {
    expect(await gradeAskedFor(undefined, 12)).toBe(12);
  });
  it('without gradeId and no selected unit: the account grade (9)', async () => {
    expect(await gradeAskedFor(undefined, null)).toBe(9);
  });
  it('with gradeId: that grade, whatever is selected', async () => {
    expect(await gradeAskedFor(10, 12)).toBe(10);
  });
});
