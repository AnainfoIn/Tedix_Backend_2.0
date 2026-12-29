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

describe('GET /curriculum: images', () => {
  /** One grade with two units; the files are answered per record type, as StorageService does. */
  async function units(withPicture: boolean) {
    const prisma = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const t = Prisma.sql(strings, ...values).text;
        if (t.includes('FROM categories WHERE id =')) return [{ id: 9n, name: '9', position: 1 }];
        if (t.includes('FROM sub_categories s')) return [{ id: 3n, name: 'Math' }];
        if (t.includes('FROM bx_block_profile_courses')) return [{ id: 30n, name: 'Algebra', sub_category_id: 3n, position: 1 }];
        if (t.includes('FROM bx_block_profile_mains')) return [{ id: 300n, name: 'Sets', course_id: 30n, position: 1 }];
        if (t.includes('FROM bx_block_profile_units')) return [1n, 2n].map((id) => ({ id, name: `Unit ${id}`, main_id: 300n, position: Number(id) }));
        return [];
      },
    };
    const asked: Record<string, string[]> = {};
    const storage = {
      filesForMany: async (type: string, ids: bigint[], names: string[]) => {
        asked[type] = names;
        return new Map(ids.map((id) => [String(id), { image: { url: `icon-${id}` }, background_image: withPicture && id === 1n && type.endsWith('Unit') ? { url: 'bg-1' } : null }]));
      },
    };
    const profiles = { profile: async () => ({ country_id: 1, grade_id: 9 }), currentUnit: async () => ({ unit: null }) };
    const data = await new CurriculumService(prisma as any, storage as any, profiles as any).get(7n, undefined, false);
    return { units: data.subjects[0].masters[0].mains[0].units, main: data.subjects[0].masters[0].mains[0], asked };
  }

  it('a unit has its background image, or null; the display icon stays as it was', async () => {
    const r = await units(true);
    expect(r.units.map((u) => [u.image, u.backgroundImage])).toEqual([['icon-1', 'bg-1'], ['icon-2', null]]);
    expect((await units(false)).units.map((u) => u.backgroundImage)).toEqual([null, null]);
  });
  it('only units have the field, and only their files are asked for it', async () => {
    const r = await units(true);
    expect(r.main).not.toHaveProperty('backgroundImage');
    expect(Object.entries(r.asked).filter(([, names]) => names.includes('background_image')).map(([type]) => type)).toEqual(['BxBlockProfile::Unit']);
  });
});
