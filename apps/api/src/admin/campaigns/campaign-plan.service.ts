import { Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { CAMPAIGN_QUESTION_COUNT, campaignPlanOf, readStoredPlan } from '../../app-api/campaign-arena/campaign-plan';

type Row = Record<string, any>;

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

  /** Lessons of some units (or by id) with how many Challenge exercises they have: 0 means not eligible. */
  async lessons(query: { unitIds?: unknown; ids?: unknown }) {
    const unitIds = idsOf(query.unitIds);
    const ids = idsOf(query.ids);
    if (!unitIds.length && !ids.length) return [];
    const rows = await this.prisma.$queryRawUnsafe<Row[]>(
      `SELECT l.id, l.name, l.unit_id, u.name AS unit_name, l.start_date, l.end_date,
         (SELECT COUNT(*)::int FROM bx_block_assessmenttest_assessments x JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
           WHERE m.lesson_id = l.id AND x.is_aha IS NOT TRUE AND x.category_type IN (1, 2)) AS challenge_exercises
       FROM bx_block_profile_lessons l LEFT JOIN bx_block_profile_units u ON u.id = l.unit_id
       WHERE ($1::bigint[] = '{}' OR l.unit_id = ANY($1::bigint[])) AND ($2::bigint[] = '{}' OR l.id = ANY($2::bigint[]))
       ORDER BY l.unit_id, l.position NULLS LAST, l.id`,
      unitIds.map(String),
      ids.map(String),
    );
    return rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      unitId: r.unit_id == null ? null : Number(r.unit_id),
      unitName: r.unit_name ?? null,
      startDate: r.start_date ?? null,
      endDate: r.end_date ?? null,
      challengeExercises: Number(r.challenge_exercises),
      eligible: Number(r.challenge_exercises) > 0,
    }));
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
