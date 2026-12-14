import { Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { CAMPAIGN_QUESTION_COUNT, campaignPlanOf, readStoredPlan } from '../../app-api/campaign-arena/campaign-plan';

type Row = Record<string, any>;

/** Today in India time (the Rails time zone), YYYY-MM-DD. */
const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** How many lessons the automatic selection picks at most (Rails auto_lessons_by_subject). */
export const AUTO_LESSONS = 10;

/**
 * The automatic lesson selection of a campaign, from the lessons in its scope (Rails auto_lessons_by_subject, only
 * lessons that can be used): the eligible lessons (with Challenge exercises) that ran in the last 3 months (start on or
 * before today, end on or after 3 months ago), the most recent first, 10 at most. When none ran then: the most recently
 * started eligible lessons (dated lessons first, then curriculum order), 10 at most, so the selection is never empty
 * while eligible lessons exist. The admin can then add or remove lessons.
 */
export function autoLessonIds(
  lessons: Array<{ id: number; eligible: boolean; startDate: string | null; endDate: string | null }>,
  today: string,
): number[] {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 3);
  const from = d.toISOString().slice(0, 10);
  const eligible = lessons.filter((l) => l.eligible);
  const byStartDesc = (a: { startDate: string | null }, b: { startDate: string | null }) => String(b.startDate ?? '').localeCompare(String(a.startDate ?? ''));
  const recent = eligible.filter((l) => l.startDate && l.endDate && l.startDate <= today && l.endDate >= from).sort(byStartDesc);
  if (recent.length) return recent.slice(0, AUTO_LESSONS).map((l) => l.id);
  const started = eligible.filter((l) => l.startDate && l.startDate <= today).sort(byStartDesc);
  const rest = eligible.filter((l) => !started.includes(l));
  return [...started, ...rest].slice(0, AUTO_LESSONS).map((l) => l.id);
}

/** Ids from a query string or body ("1,2,3", [1, 2]): positive integers, duplicates dropped, order kept. */
export function idsOf(value: unknown): number[] {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const out: number[] = [];
  for (const v of list) {
    const n = Number(String(v).trim());
    if (Number.isSafeInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * The questions of Periodic / Special Arena campaigns, for the admin: which lessons can be used (their Challenge exercises),
 * the 20 questions a selection makes with the breakdown by lesson and Template, and the plan a campaign has frozen.
 */
@Injectable()
export class CampaignPlanService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Lessons with how many Challenge exercises they have (0: not eligible), and which ones the automatic selection picks
   * (`auto`, see autoLessonIds). Either a scope (countryIds + gradeIds + subjectIds, narrowed by masterIds, mainIds,
   * unitIds when given; each a list), or unitIds alone, or ids (saved lessons). Curriculum order.
   */
  async lessons(query: Record<string, unknown>) {
    const scope = {
      countryIds: idsOf(query.countryIds),
      gradeIds: idsOf(query.gradeIds),
      subjectIds: idsOf(query.subjectIds),
      masterIds: idsOf(query.masterIds),
      mainIds: idsOf(query.mainIds),
      unitIds: idsOf(query.unitIds),
    };
    const ids = idsOf(query.ids);
    const scoped = scope.countryIds.length > 0 && scope.gradeIds.length > 0 && scope.subjectIds.length > 0;
    if (!scoped && !scope.unitIds.length && !ids.length) return [];
    const list = (v: number[]) => v.map(String);
    const rows = await this.prisma.$queryRawUnsafe<Row[]>(
      `SELECT l.id, l.name, l.country_id, l.category_id, l.sub_category_id, l.course_id, l.main_id, l.unit_id, u.name AS unit_name,
         l.start_date, l.end_date, COALESCE(c.n, 0)::int AS challenge_exercises
       FROM bx_block_profile_lessons l
       LEFT JOIN bx_block_profile_units u ON u.id = l.unit_id
       LEFT JOIN (SELECT m.lesson_id, COUNT(*) AS n FROM bx_block_assessmenttest_assessments x JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
                  WHERE x.is_aha IS NOT TRUE AND x.category_type IN (1, 2) GROUP BY m.lesson_id) c ON c.lesson_id = l.id
       WHERE ($1::bigint[] = '{}' OR l.country_id = ANY($1::bigint[])) AND ($2::bigint[] = '{}' OR l.category_id = ANY($2::bigint[]))
         AND ($3::bigint[] = '{}' OR l.sub_category_id = ANY($3::bigint[])) AND ($4::bigint[] = '{}' OR l.course_id = ANY($4::bigint[]))
         AND ($5::bigint[] = '{}' OR l.main_id = ANY($5::bigint[])) AND ($6::bigint[] = '{}' OR l.unit_id = ANY($6::bigint[]))
         AND ($7::bigint[] = '{}' OR l.id = ANY($7::bigint[]))
       ORDER BY l.unit_id, l.position NULLS LAST, l.id`,
      list(scope.countryIds), list(scope.gradeIds), list(scope.subjectIds), list(scope.masterIds), list(scope.mainIds), list(scope.unitIds), list(ids),
    );
    const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? null : String(v).slice(0, 10));
    const out = rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      countryId: r.country_id == null ? null : Number(r.country_id),
      gradeId: r.category_id == null ? null : Number(r.category_id),
      subjectId: r.sub_category_id == null ? null : Number(r.sub_category_id),
      masterId: r.course_id == null ? null : Number(r.course_id),
      mainId: r.main_id == null ? null : Number(r.main_id),
      unitId: r.unit_id == null ? null : Number(r.unit_id),
      unitName: r.unit_name ?? null,
      startDate: day(r.start_date),
      endDate: day(r.end_date),
      challengeExercises: Number(r.challenge_exercises),
      eligible: Number(r.challenge_exercises) > 0,
    }));
    const auto = new Set(scoped ? autoLessonIds(out, todayIst()) : []);
    return out.map((l) => ({ ...l, auto: auto.has(l.id) }));
  }

  /**
   * The choices of one curriculum level for several parents at once (one call instead of one per parent):
   * grades of countryIds, subjects of gradeIds (and countryIds), masters of gradeIds + subjectIds, mains of masterIds,
   * units of mainIds. Each with the parent names that tell same-named items apart.
   */
  async levels(level: string, query: Record<string, unknown>) {
    const ids = (k: string) => idsOf(query[k]).map(String);
    const run = (sql: string, ...args: unknown[]) => this.prisma.$queryRawUnsafe<Row[]>(sql, ...args);
    let rows: Row[] = [];
    switch (level) {
      case 'grades':
        if (!ids('countryIds').length) return [];
        rows = await run(`SELECT c.id, c.name, c.country_id, co.name AS country_name FROM categories c LEFT JOIN account_block_countries co ON co.id = c.country_id
          WHERE c.country_id = ANY($1::bigint[]) ORDER BY co.name, c.position NULLS LAST, c.id`, ids('countryIds'));
        return rows.map((r) => ({ id: Number(r.id), name: r.name, countryId: Number(r.country_id), countryName: r.country_name ?? null }));
      case 'subjects':
        if (!ids('gradeIds').length) return [];
        rows = await run(`SELECT DISTINCT s.id, s.name, s.country_id, co.name AS country_name FROM sub_categories s
          JOIN categories_sub_categories l ON l.sub_category_id = s.id LEFT JOIN account_block_countries co ON co.id = s.country_id
          WHERE l.category_id = ANY($1::bigint[]) AND ($2::bigint[] = '{}' OR s.country_id = ANY($2::bigint[])) ORDER BY s.name, s.id`, ids('gradeIds'), ids('countryIds'));
        return rows.map((r) => ({ id: Number(r.id), name: r.name, countryId: r.country_id == null ? null : Number(r.country_id), countryName: r.country_name ?? null }));
      case 'masters':
        if (!ids('gradeIds').length || !ids('subjectIds').length) return [];
        rows = await run(`SELECT c.id, c.course_name AS name, g.name AS grade_name FROM bx_block_profile_courses c LEFT JOIN categories g ON g.id = c.category_id
          WHERE c.category_id = ANY($1::bigint[]) AND c.sub_category_id = ANY($2::bigint[]) ORDER BY g.name, c.position NULLS LAST, c.id`, ids('gradeIds'), ids('subjectIds'));
        return rows.map((r) => ({ id: Number(r.id), name: r.name, gradeName: r.grade_name ?? null }));
      case 'mains':
        if (!ids('masterIds').length) return [];
        rows = await run(`SELECT m.id, m.name, c.course_name AS master_name FROM bx_block_profile_mains m LEFT JOIN bx_block_profile_courses c ON c.id = m.course_id
          WHERE m.course_id = ANY($1::bigint[]) ORDER BY c.course_name, m.position NULLS LAST, m.id`, ids('masterIds'));
        return rows.map((r) => ({ id: Number(r.id), name: r.name, masterName: r.master_name ?? null }));
      case 'units':
        if (!ids('mainIds').length) return [];
        rows = await run(`SELECT u.id, u.name, m.name AS main_name FROM bx_block_profile_units u LEFT JOIN bx_block_profile_mains m ON m.id = u.main_id
          WHERE u.main_id = ANY($1::bigint[]) ORDER BY m.name, u.position NULLS LAST, u.id`, ids('mainIds'));
        return rows.map((r) => ({ id: Number(r.id), name: r.name, mainName: r.main_name ?? null }));
      default:
        return [];
    }
  }

  /** The 20 questions these lessons would make (nothing saved): breakdown, problems that block saving, notes. */
  async preview(body: { lessonIds?: unknown }) {
    const plan = await campaignPlanOf(this.prisma, idsOf(body?.lessonIds), randomInt(1, 2 ** 31 - 1));
    return { ...plan, slots: await this.describe(plan.slots) };
  }

  /** The plan a campaign has frozen (its 20 questions in order, by lesson and Template), or null when none yet. */
  async stored(campaignId: number) {
    if (!(await hasDbChange(this.prisma, 'campaignArenas'))) return { available: false, plan: null, count: CAMPAIGN_QUESTION_COUNT };
    const [c] = await this.prisma.$queryRawUnsafe<Row[]>(`SELECT question_plan, question_plan_at FROM campaigns WHERE id = $1`, BigInt(campaignId));
    const plan = readStoredPlan(c?.question_plan ?? null);
    return { available: true, frozenAt: c?.question_plan_at ?? null, count: CAMPAIGN_QUESTION_COUNT, plan: plan ? { ...plan, slots: await this.describe(plan.slots) } : null };
  }

  private async describe<T extends { exerciseId: number; lessonId: number }>(slots: T[]) {
    if (!slots.length) return [];
    const rows = await this.prisma.$queryRawUnsafe<Row[]>(
      `SELECT x.id, x.name, l.id AS lesson_id, l.name AS lesson_name
       FROM bx_block_assessmenttest_assessments x JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
       JOIN bx_block_profile_lessons l ON l.id = m.lesson_id WHERE x.id = ANY($1::bigint[])`,
      [...new Set(slots.map((s) => String(s.exerciseId)))],
    ).catch(() => [] as Row[]);
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    return slots.map((s) => ({ ...s, exerciseName: byId.get(s.exerciseId)?.name ?? `Exercise #${s.exerciseId}`, lessonName: byId.get(s.exerciseId)?.lesson_name ?? `Lesson #${s.lessonId}` }));
  }
}
