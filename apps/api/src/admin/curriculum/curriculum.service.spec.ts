import { CurriculumService } from './curriculum.service';

/**
 * Admin curriculum columns: every level is fetched at once for the path asked, then checked top-down; a pick that is
 * not in its list falls back to the first item and the levels below are fetched again for it. The answer must be the
 * same as fetching level by level.
 */
type Row = Record<string, any>;
const tree = {
  countries: [{ id: 1, name: 'Romania' }, { id: 2, name: 'Empty' }],
  grades: [{ id: 10, country: 1 }, { id: 11, country: 1 }],
  subjects: [{ id: 20, grade: 10 }, { id: 21, grade: 11 }],
  masters: [{ id: 30, grade: 10, subject: 20 }, { id: 31, grade: 11, subject: 21 }],
  mains: [{ id: 40, master: 30 }, { id: 41, master: 31 }],
  units: [{ id: 50, main: 40 }, { id: 51, main: 41 }],
  lessons: [{ id: 60, unit: 50 }, { id: 61, unit: 50 }, { id: 62, unit: 51 }],
  micros: [{ id: 70, lesson: 60 }, { id: 71, lesson: 61 }, { id: 72, lesson: 62 }],
};
const named = (rows: Array<{ id: number }>) => rows.map((r) => ({ id: BigInt(r.id), name: `#${r.id}`, position: null, count: 0n }));

function fakePrisma() {
  const calls: string[] = [];
  const $queryRawUnsafe = async (sql: string, ...a: any[]): Promise<Row[]> => {
    const t = sql.replace(/\s+/g, ' ');
    if (t.includes('FROM account_block_countries')) return (calls.push('countries'), tree.countries.map((c) => ({ id: BigInt(c.id), name: c.name })));
    if (t.includes('FROM categories c WHERE c.country_id')) return (calls.push(`grades:${a[0]}`), named(tree.grades.filter((g) => g.country === a[0])));
    if (t.includes('FROM sub_categories s')) return (calls.push(`subjects:${a[0]}`), named(tree.subjects.filter((s) => s.grade === a[0])).map((r) => ({ ...r, also: null })));
    if (t.includes('FROM bx_block_profile_courses c WHERE')) return (calls.push(`masters:${a[0]}/${a[1]}`), named(tree.masters.filter((m) => m.grade === a[0] && m.subject === a[1])).map((r) => ({ ...r, course_name: r.name })));
    if (t.includes('FROM bx_block_profile_mains m WHERE m.course_id')) return (calls.push(`mains:${a[0]}`), named(tree.mains.filter((m) => m.master === a[0])));
    if (t.includes('FROM bx_block_profile_units u WHERE u.main_id')) return (calls.push(`units:${a[0]}`), named(tree.units.filter((u) => u.main === a[0])));
    if (t.includes('FROM bx_block_profile_lessons l WHERE l.unit_id')) return (calls.push(`lessons:${a[0]}`), named(tree.lessons.filter((l) => l.unit === a[0])).map((r) => ({ ...r, start_date: null, end_date: null })));
    if (t.includes('FROM bx_block_profile_micro_lessons m WHERE m.lesson_id')) return (calls.push(`micros:${a[0]}`), named(tree.micros.filter((m) => m.lesson === a[0])).map((r) => ({ ...r, micro_lesson_type: 1, exercises: 0n, questions: 0n })));
    // summary
    if (t.startsWith('SELECT id, name, position, micro_lesson_type, lesson_id, description')) {
      calls.push(`summary:${a[0]}`);
      const m = tree.micros.find((x) => x.id === a[0]);
      return m ? [{ id: BigInt(m.id), name: `#${m.id}`, position: null, micro_lesson_type: 1, lesson_id: BigInt(m.lesson), description: 'abc' }] : [];
    }
    if (t.includes('COUNT(*) AS total')) return [{ total: 1n }];
    if (t.startsWith('SELECT name FROM bx_block_assessmenttest_assessments')) return [{ name: 'E1' }];
    if (t.includes('AS questions, COUNT(DISTINCT q.question_type)')) return [{ questions: 2n, types: 1n, unreadable: 0n }];
    if (t.includes('AS options, COUNT(DISTINCT g.id)')) return [{ options: 4n, groups: 2n }];
    throw new Error(`unexpected SQL: ${t}`);
  };
  return { prisma: { $queryRawUnsafe }, calls };
}

describe('admin curriculum (all levels at once, checked top-down)', () => {
  const full = { countryId: 1, gradeId: 11, subjectId: 21, masterId: 31, mainId: 41, unitId: 51, lessonId: 62, microLessonId: 72 };

  it('a whole valid path: every level for the ids asked, the micro lesson summary', async () => {
    const { prisma, calls } = fakePrisma();
    const out = await new CurriculumService(prisma as any).load({ ...full });
    expect(out.path).toEqual(full);
    expect(out.lessons.map((l: any) => l.id)).toEqual([62]);
    expect(out.micro).toMatchObject({ id: 72, total: 1, exercises: 1, questions: 2, options: 4, optionGroups: 2, textLength: 3 });
    // Each level once: nothing fetched twice.
    expect(calls.filter((c) => c.startsWith('lessons')).length).toBe(1);
    expect(calls.filter((c) => c.startsWith('summary')).length).toBe(1);
  });

  it('a pick not in its list: the first item instead, the levels below fetched again for it (as level by level)', async () => {
    const { prisma, calls } = fakePrisma();
    // Lesson 99 is not in unit 51: lesson 62 (the first), its micro lessons, and micro 72 (not the asked 70).
    const out = await new CurriculumService(prisma as any).load({ ...full, lessonId: 99, microLessonId: 70 });
    expect(out.path).toEqual({ ...full, lessonId: 62, microLessonId: 72 });
    expect(out.microLessons.map((m: any) => m.id)).toEqual([72]);
    expect(out.micro.id).toBe(72);
    expect(calls).toContain('micros:62');
  });

  it('only the country: the first grade, subject ... micro lesson', async () => {
    const { prisma } = fakePrisma();
    const out = await new CurriculumService(prisma as any).load({ countryId: 1 });
    expect(out.path).toEqual({ countryId: 1, gradeId: 10, subjectId: 20, masterId: 30, mainId: 40, unitId: 50, lessonId: 60, microLessonId: 70 });
    expect(out.micro.id).toBe(70);
  });

  it('a country without grades: empty lists below and no summary, whatever else was asked', async () => {
    const { prisma } = fakePrisma();
    const out = await new CurriculumService(prisma as any).load({ countryId: 2, gradeId: 11, lessonId: 62, microLessonId: 72 });
    expect(out.path).toEqual({ countryId: 2 });
    expect([out.grades, out.subjects, out.lessons, out.microLessons]).toEqual([[], [], [], []]);
    expect(out.micro).toBeNull();
  });

  it('no country: only the countries', async () => {
    const { prisma } = fakePrisma();
    const out = await new CurriculumService(prisma as any).load({});
    expect(out.countries).toHaveLength(2);
    expect(out.path).toEqual({ countryId: undefined });
  });
});
