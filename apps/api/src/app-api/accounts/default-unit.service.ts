import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient;

interface LessonRow {
  unit_id: bigint;
  unit_name: string;
  course_name: string | null;
}

/**
 * The unit a new student starts with (Rails `set_default_unit_for_profile`): a lesson of the student's
 * country and grade, preferring the newest lesson created this month, then last month, then two
 * months ago, else a random one; with no lesson for that grade, the same search over all lessons.
 */
@Injectable()
export class DefaultUnitService {
  async apply(tx: Db, profileId: bigint, countryId: number, gradeId: number): Promise<void> {
    const lesson = (await this.pick(tx, Prisma.sql`l.country_id = ${countryId} AND l.category_id = ${gradeId}`)) ?? (await this.pick(tx, Prisma.sql`TRUE`));
    if (!lesson) return;
    await tx.$executeRaw`
      UPDATE bx_block_profile_profiles SET unitid = ${lesson.unit_id.toString()}, unit_name = ${lesson.unit_name}, topic_name = ${lesson.course_name}
      WHERE id = ${profileId}`;
  }

  private async pick(tx: Db, scope: Prisma.Sql): Promise<LessonRow | null> {
    const base = Prisma.sql`
      SELECT u.id AS unit_id, u.name AS unit_name, c.course_name
      FROM bx_block_profile_lessons l
      JOIN bx_block_profile_units u ON u.id = l.unit_id
      LEFT JOIN bx_block_profile_courses c ON c.id = l.course_id
      WHERE ${scope}`;
    for (const monthsBack of [0, 1, 2]) {
      const [row] = await tx.$queryRaw<LessonRow[]>`
        ${base} AND l.created_at >= date_trunc('month', now() - make_interval(months => ${monthsBack}::int))
                AND l.created_at < date_trunc('month', now() - make_interval(months => ${monthsBack}::int)) + interval '1 month'
        ORDER BY l.created_at DESC LIMIT 1`;
      if (row) return row;
    }
    const [random] = await tx.$queryRaw<LessonRow[]>`${base} ORDER BY random() LIMIT 1`;
    return random ?? null;
  }
}
