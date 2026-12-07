import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

type Db = Prisma.TransactionClient | PrismaService;
type Row = Record<string, any>;

/** Subject names treated as Mathematics (compared without accents and case), e.g. "Matematică". */
export const MATH_SUBJECT_NAMES = ['mathematics', 'matematica', 'matematika', 'mathematik', 'mathematiques', 'maths', 'math'];

/**
 * A lesson the lesson flow can play: at least one exercise with a question that a normal lesson
 * includes (not AHA, category exercise or both). `l` is the lessons alias.
 */
export const PLAYABLE_LESSON_SQL = Prisma.sql`EXISTS (
  SELECT 1 FROM bx_block_profile_micro_lessons m
  JOIN bx_block_assessmenttest_assessments a ON a.micro_lesson_id = m.id
  JOIN bx_block_assessmenttest_questionbanks q ON q.assessment_id = a.id
  WHERE m.lesson_id = l.id AND a.is_aha IS NOT TRUE AND a.category_type IN (0, 2))`;

export interface UnitView {
  id: number;
  name: string;
  countryId: number | null;
  grade: { id: number; name: string } | null;
  subject: { id: number; name: string } | null;
  master: { id: number; name: string } | null;
  main: { id: number; name: string } | null;
}

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
export const isMathSubject = (name: string | null | undefined) => !!name && MATH_SUBJECT_NAMES.includes(plain(name));

/**
 * The unit a student starts with, replacing Rails `set_default_unit_for_profile`, which picked by month
 * of creation, then at random, then from any country or grade, and never preferred Mathematics.
 * Now: among the playable lessons of the student's country and grade, the Mathematics ones first,
 * then the most recently created; the unit is that lesson's unit. No such lesson: no unit (the app
 * asks the student to choose). Never random, never another grade.
 */
@Injectable()
export class DefaultUnitService {
  /** Used at signup: saves the default unit on the new profile (when there is one). */
  async apply(tx: Db, profileId: bigint, countryId: number, gradeId: number): Promise<void> {
    const unit = await this.pick(tx, countryId, gradeId);
    if (unit) await this.save(tx, profileId, unit);
  }

  async pick(db: Db, countryId: number, gradeId: number): Promise<UnitView | null> {
    const subjects = await db.$queryRaw<Row[]>`SELECT id, name FROM sub_categories WHERE country_id = ${countryId}`;
    const mathIds = subjects.filter((s) => isMathSubject(s.name)).map((s) => BigInt(s.id));
    const [row] = await db.$queryRaw<{ unit_id: bigint }[]>`
      SELECT l.unit_id FROM bx_block_profile_lessons l
      WHERE l.country_id = ${countryId} AND l.category_id = ${gradeId} AND ${PLAYABLE_LESSON_SQL}
      ORDER BY (l.sub_category_id = ANY(${mathIds}::bigint[])) DESC, l.created_at DESC, l.id DESC
      LIMIT 1`;
    return row ? this.describe(db, Number(row.unit_id)) : null;
  }

  async describe(db: Db, unitId: number): Promise<UnitView | null> {
    const [u] = await db.$queryRaw<Row[]>`
      SELECT u.id, u.name, u.country_id, g.id AS grade_id, g.name AS grade_name, s.id AS subject_id, s.name AS subject_name,
             c.id AS master_id, c.course_name AS master_name, m.id AS main_id, m.name AS main_name
      FROM bx_block_profile_units u
      LEFT JOIN categories g ON g.id = u.category_id
      LEFT JOIN sub_categories s ON s.id = u.sub_category_id
      LEFT JOIN bx_block_profile_courses c ON c.id = u.course_id
      LEFT JOIN bx_block_profile_mains m ON m.id = u.main_id
      WHERE u.id = ${unitId}`;
    if (!u) return null;
    const ref = (id: unknown, name: unknown) => (id == null ? null : { id: Number(id), name: String(name ?? '') });
    return {
      id: Number(u.id),
      name: u.name,
      countryId: u.country_id == null ? null : Number(u.country_id),
      grade: ref(u.grade_id, u.grade_name),
      subject: ref(u.subject_id, u.subject_name),
      master: ref(u.master_id, u.master_name),
      main: ref(u.main_id, u.main_name),
    };
  }

  /** Whether the unit belongs to this country and grade. */
  fits(unit: UnitView, countryId: number | null, gradeId: number | null): boolean {
    return countryId != null && gradeId != null && unit.countryId === countryId && unit.grade?.id === gradeId;
  }

  /** Saves the unit as Rails keeps it (the current app and the Rails curriculum read these columns). */
  async save(db: Db, profileId: bigint, unit: UnitView): Promise<void> {
    await db.$executeRaw`
      UPDATE bx_block_profile_profiles SET unitid = ${String(unit.id)}, unit_name = ${unit.name}, topic_name = ${unit.master?.name ?? null},
        updated_at = (now() AT TIME ZONE 'UTC')
      WHERE id = ${profileId}`;
  }
}
