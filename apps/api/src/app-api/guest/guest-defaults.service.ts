import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DefaultUnitService, isMathSubject, PLAYABLE_LESSON_SQL, UnitView } from '../accounts/default-unit.service';
import { AppError } from '../common/app-error';

type Db = Prisma.TransactionClient | PrismaService;

/** The preferred content of a guest: Romania, grade 9, Algebra (the course), first unit in curriculum order. */
export const GUEST_PREFERRED = { country: 'Romania', grade: 9, course: 'algebra' } as const;
/** Which rule found the guest's unit (preferred first; each next one only when the one before found nothing). */
export type GuestContentMatch = 'preferred' | 'grade_math' | 'grade_any' | 'nearest_grade' | 'any_country';

export interface UnitCandidate {
  unitId: number;
  unitName: string;
  mainName: string | null;
  countryId: number;
  countryName: string;
  gradeId: number;
  gradeName: string;
  subjectName: string | null;
  courseName: string | null;
}

export const plain = (s: string | null | undefined) => (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
/** The number in a grade name ("9", "Grade 9", "Grade09", "Clasa a 9-a"); null when there is none. */
export const gradeNumber = (name: string | null | undefined) => {
  const m = /(\d+)/.exec(name ?? '');
  return m ? Number(m[1]) : null;
};
/** "3 Tipuri de functii" → 3: units and chapters are numbered in their names; unnumbered ones last. */
const leadingNumber = (name: string | null) => {
  const m = /^\s*(\d+)/.exec(name ?? '');
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
};
/** Curriculum order: chapter number, unit number, then the oldest unit. */
const curriculumOrder = (a: UnitCandidate, b: UnitCandidate) =>
  leadingNumber(a.mainName) - leadingNumber(b.mainName) || leadingNumber(a.unitName) - leadingNumber(b.unitName) || a.unitId - b.unitId;

/**
 * The guest's content, never missing while the database has any playable unit (a unit with a lesson the lesson flow can
 * play). In order, the first rule that finds a unit wins:
 * 1. preferred: Romania, grade 9, the Algebra course;
 * 2. grade_math: Romania, grade 9, a Mathematics unit;
 * 3. grade_any: Romania, grade 9, any subject;
 * 4. nearest_grade: Romania, the nearest other grade (10, 8, 11, 7...), Mathematics first;
 * 5. any_country: any country, Mathematics first.
 * In each rule, the first unit in curriculum order. Pure, so it is unit tested; `pick` loads the candidates.
 */
export function chooseGuestUnit(units: UnitCandidate[]): { unit: UnitCandidate; match: GuestContentMatch } | null {
  const sorted = [...units].sort(curriculumOrder);
  const isMath = (u: UnitCandidate) => isMathSubject(u.subjectName);
  const romania = sorted.filter((u) => plain(u.countryName) === plain(GUEST_PREFERRED.country));
  const grade9 = romania.filter((u) => gradeNumber(u.gradeName) === GUEST_PREFERRED.grade);
  const first = (list: UnitCandidate[], match: GuestContentMatch) => (list.length ? { unit: list[0], match } : null);
  const found =
    first(grade9.filter((u) => plain(u.courseName).startsWith(GUEST_PREFERRED.course)), 'preferred') ??
    first(grade9.filter(isMath), 'grade_math') ??
    first(grade9, 'grade_any');
  if (found) return found;
  // Other grades of Romania: nearest first (the higher one first on a tie), Mathematics first within a grade.
  const distance = (u: UnitCandidate) => {
    const n = gradeNumber(u.gradeName);
    return n == null ? Number.MAX_SAFE_INTEGER : Math.abs(n - GUEST_PREFERRED.grade) * 2 + (n > GUEST_PREFERRED.grade ? 0 : 1);
  };
  const others = romania.filter((u) => gradeNumber(u.gradeName) !== GUEST_PREFERRED.grade);
  const nearest = [...others].sort((a, b) => distance(a) - distance(b) || Number(isMath(b)) - Number(isMath(a)) || curriculumOrder(a, b));
  if (nearest.length) return { unit: nearest[0], match: 'nearest_grade' };
  const anywhere = [...sorted].sort((a, b) => Number(isMath(b)) - Number(isMath(a)) || curriculumOrder(a, b));
  return first(anywhere, 'any_country');
}

const CACHE_MS = 5 * 60 * 1000;

@Injectable()
export class GuestDefaultsService {
  private cached?: { at: number; value: { unit: UnitView; candidate: UnitCandidate; match: GuestContentMatch } };

  constructor(
    private readonly prisma: PrismaService,
    private readonly units: DefaultUnitService,
  ) {}

  /** The guest's country, grade and unit (cached 5 minutes). 503 GUEST_NOT_AVAILABLE only when no unit is playable at all. */
  async pick(db: Db = this.prisma) {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.value;
    const rows = await db.$queryRaw<Record<string, any>[]>`
      SELECT DISTINCT u.id AS unit_id, u.name AS unit_name, m.name AS main_name, co.id AS country_id, co.name AS country_name,
             g.id AS grade_id, g.name AS grade_name, s.name AS subject_name, c.course_name
      FROM bx_block_profile_lessons l
      JOIN bx_block_profile_units u ON u.id = l.unit_id
      JOIN account_block_countries co ON co.id = l.country_id
      JOIN categories g ON g.id = l.category_id AND g.country_id = co.id
      LEFT JOIN sub_categories s ON s.id = u.sub_category_id
      LEFT JOIN bx_block_profile_courses c ON c.id = u.course_id
      LEFT JOIN bx_block_profile_mains m ON m.id = u.main_id
      WHERE ${PLAYABLE_LESSON_SQL}`;
    const candidates: UnitCandidate[] = rows.map((r) => ({
      unitId: Number(r.unit_id),
      unitName: r.unit_name,
      mainName: r.main_name ?? null,
      countryId: Number(r.country_id),
      countryName: r.country_name ?? '',
      gradeId: Number(r.grade_id),
      gradeName: r.grade_name ?? '',
      subjectName: r.subject_name ?? null,
      courseName: r.course_name ?? null,
    }));
    const chosen = chooseGuestUnit(candidates);
    if (!chosen) throw new AppError(503, 'GUEST_NOT_AVAILABLE', 'No lesson can be played yet: the guest flow needs at least one unit with a playable lesson.');
    const unit = await this.units.describe(db, chosen.unit.unitId);
    if (!unit) throw new AppError(503, 'GUEST_NOT_AVAILABLE', 'No lesson can be played yet.');
    const value = { unit, candidate: chosen.unit, match: chosen.match };
    this.cached = { at: Date.now(), value };
    return value;
  }

  /** Forget the cached choice (tests, and after content changes). */
  reset() {
    this.cached = undefined;
  }
}
