import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { hasDbChange } from '../../common/db-changes';
import { upcomingWeek } from '../../app-api/weekly-challenge/weekly-challenge.rules';

/** How many weeks ahead the admin can schedule a weekly challenge (the week picker). */
export const WEEKS_AHEAD = 8;

type Row = Record<string, any>;
const n = (v: unknown) => (v == null ? null : Number(v));

/**
 * The exercise of a weekly challenge (weekly_challenges.exercise_ids, db change 010). The admin picks Grade › Subject ›
 * Master › Main › Unit › Lesson (the curriculum lists, as in the Lessons menu), then one AHA exercise of the lesson (unitAha
 * gives the unit's, by lesson); the challenge is saved through the records API with exerciseIds: [id]
 * (admin/weekly-challenges/weekly-challenge-exercises.rules.ts).
 */
@Injectable()
export class WeeklyChallengeExercisesService {
  constructor(private readonly prisma: PrismaService) {}

  private q(sql: string, ...args: unknown[]) {
    return this.prisma.$queryRawUnsafe<Row[]>(sql, ...args);
  }

  /**
   * The other weekly challenges (Draft, Published or Closed) each exercise is in, newest week
   * first, for the "Also in" hint. `exclude` leaves out the challenge being edited.
   */
  private async usage(exerciseIds: number[], exclude?: number) {
    const out = new Map<number, Row[]>();
    if (!exerciseIds.length || !(await hasDbChange(this.prisma, 'weeklyExercises'))) return out;
    const rows = await this.q(
      `SELECT e.exercise_id, w.id, w.title, w.status, w.week_start_date, w.week_end_date
         FROM weekly_challenges w
         CROSS JOIN LATERAL unnest(w.exercise_ids) AS e(exercise_id)
        WHERE e.exercise_id = ANY($1::bigint[]) AND ($2::bigint IS NULL OR w.id <> $2::bigint)
        ORDER BY w.week_start_date DESC NULLS LAST, w.id DESC`,
      exerciseIds.map(String), exclude ? BigInt(exclude) : null,
    );
    for (const r of rows) {
      const key = Number(r.exercise_id);
      const list = out.get(key) ?? out.set(key, []).get(key)!;
      if (!list.some((x) => x.id === Number(r.id))) {
        list.push({ id: n(r.id), title: r.title, status: n(r.status), weekStartDate: r.week_start_date, weekEndDate: r.week_end_date });
      }
    }
    return out;
  }

  /** A grade's units that have AHA exercises (the AHA count of the Unit column in the weekly challenge form), in curriculum order. */
  async ahaUnits(gradeId: number) {
    const rows = await this.q(
      `SELECT u.id, u.name, mn.name AS main_name, c.course_name AS master_name, s.name AS subject_name, COUNT(x.id)::int AS aha
         FROM bx_block_profile_units u
         JOIN bx_block_profile_mains mn ON mn.id = u.main_id
         JOIN bx_block_profile_courses c ON c.id = mn.course_id
         LEFT JOIN sub_categories s ON s.id = c.sub_category_id
         JOIN bx_block_profile_lessons l ON l.unit_id = u.id
         JOIN bx_block_profile_micro_lessons m ON m.lesson_id = l.id
         JOIN exercises x ON x.micro_lesson_id = m.id AND x.is_aha IS TRUE
        WHERE c.category_id = $1
        GROUP BY u.id, u.name, u.position, mn.name, mn.position, mn.id, c.course_name, c.position, c.id, s.name
        ORDER BY s.name NULLS LAST, c.position NULLS LAST, c.id, mn.position NULLS LAST, mn.id, u.position NULLS LAST, u.id`,
      BigInt(gradeId),
    );
    return rows.map((r) => ({ id: n(r.id), name: r.name, path: [r.subject_name, r.master_name, r.main_name].filter(Boolean).join(' › '), aha: n(r.aha) }));
  }

  /**
   * A unit's AHA exercises, in lesson order (lessons, micro lessons, then exercises), each with its question / review state
   * and the other weekly challenges using it (an AHA exercise can be used again in another week). Also the weeks that can be
   * picked (the upcoming one, then the next ones), each with the grade's challenge in it, if any. ?exclude= leaves out the
   * challenge being edited.
   */
  async unitAha(unitId: number, exclude?: number) {
    const [unit] = await this.q(
      `SELECT u.id, u.name, u.main_id, mn.course_id, c.category_id, c.sub_category_id, c.country_id, g.name AS grade_name
         FROM bx_block_profile_units u
         JOIN bx_block_profile_mains mn ON mn.id = u.main_id
         JOIN bx_block_profile_courses c ON c.id = mn.course_id
         LEFT JOIN categories g ON g.id = c.category_id
        WHERE u.id = $1`, BigInt(unitId),
    );
    if (!unit) throw new NotFoundException('Unit not found');
    const ordered = await hasDbChange(this.prisma, 'exerciseOrder');
    const rows = await this.q(
      `SELECT x.id, x.name, x.question_type, x.question, (x.question_id IS NOT NULL) AS has_question,
              ${ordered ? 'x.needs_review' : 'false'} AS needs_review,
              m.id AS micro_lesson_id, m.name AS micro_lesson_name, l.id AS lesson_id, l.name AS lesson_name
         FROM exercises x
         JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
         JOIN bx_block_profile_lessons l ON l.id = m.lesson_id
        WHERE l.unit_id = $1 AND x.is_aha IS TRUE
        ORDER BY l.position NULLS LAST, l.id, m.position NULLS LAST, m.id, ${ordered ? 'x.position NULLS LAST, ' : ''}x.id`, BigInt(unitId),
    );
    const used = await this.usage(rows.map((r) => Number(r.id)), exclude);
    // The weeks that can be picked (upcoming first), each with the grade's challenge in it, if any (any status).
    const weeks: Array<{ start: Date; end: Date }> = [];
    for (let i = 0, at = new Date(); i < WEEKS_AHEAD; i++) {
      const w = upcomingWeek(at);
      weeks.push(w);
      at = new Date(w.start.getTime() + 3600_000);
    }
    const taken = await this.q(
      `SELECT id, title, status, week_start_date, week_end_date FROM weekly_challenges
        WHERE category_id = $1 AND week_start_date < $3::timestamp AND week_end_date > $2::timestamp AND ($4::bigint IS NULL OR id <> $4::bigint)
        ORDER BY id`,
      unit.category_id, weeks[0].start.toISOString(), weeks[weeks.length - 1].end.toISOString(), exclude ? BigInt(exclude) : null,
    );
    const takenIn = (w: { start: Date; end: Date }) => {
      const t = taken.find((r) => new Date(r.week_start_date) < w.end && new Date(r.week_end_date) > w.start);
      return t ? { id: n(t.id), title: t.title, status: n(t.status) } : null;
    };
    const choices = weeks.map((w) => ({ start: w.start, end: w.end, taken: takenIn(w) }));
    return {
      unit: { id: n(unit.id), name: unit.name, gradeId: n(unit.category_id), gradeName: unit.grade_name ?? null },
      upcomingWeek: choices[0],
      weeks: choices,
      exercises: rows.map((r) => ({
        id: n(r.id), name: r.name, questionType: n(r.question_type), question: r.question,
        lessonId: n(r.lesson_id), lessonName: r.lesson_name, microLessonId: n(r.micro_lesson_id), microLessonName: r.micro_lesson_name,
        hasQuestion: !!r.has_question, needsReview: !!r.needs_review, usedIn: used.get(Number(r.id)) ?? [],
      })),
    };
  }

  async list(id: number) {
    await this.challenge(id);
    const ordered = await hasDbChange(this.prisma, 'exerciseOrder');
    const rows = await this.q(
      `SELECT x.id, x.name, x.question_type, x.question, m.id AS micro_lesson_id, m.name AS micro_lesson_name, m.lesson_id,
              (x.question_id IS NOT NULL) AS has_question, ${ordered ? 'x.needs_review' : 'false'} AS needs_review
         FROM weekly_challenges w
         CROSS JOIN LATERAL unnest(w.exercise_ids) WITH ORDINALITY AS e(exercise_id, pos)
         JOIN exercises x ON x.id = e.exercise_id
         JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
        WHERE w.id = $1
        ORDER BY e.pos`, BigInt(id),
    );
    const used = await this.usage(rows.map((r) => Number(r.id)), id);
    return rows.map((r) => ({
      id: n(r.id), name: r.name, questionType: n(r.question_type), question: r.question,
      microLessonId: n(r.micro_lesson_id), microLessonName: r.micro_lesson_name, lessonId: n(r.lesson_id),
      hasQuestion: !!r.has_question, needsReview: !!r.needs_review, usedIn: used.get(Number(r.id)) ?? [],
    }));
  }

  private async challenge(id: number) {
    const [w] = await this.q(`SELECT id, status FROM weekly_challenges WHERE id = $1`, BigInt(id));
    if (!w) throw new NotFoundException('Weekly challenge not found');
    return w;
  }
}
