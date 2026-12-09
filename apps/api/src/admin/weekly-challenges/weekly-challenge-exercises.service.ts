import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { baseError } from '../../common/validation-error';

type Row = Record<string, any>;
const n = (v: unknown) => (v == null ? null : Number(v));

/** Next Monday 00:00 UTC, and the Sunday 23:59 after it: the week a new draft gets. */
export function nextWeek(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() + (((8 - start.getUTCDay()) % 7) || 7));
  const end = new Date(start.getTime() + 7 * 86400000 - 60000);
  return { start, end };
}

/**
 * The exercises picked for a weekly challenge (weekly_challenges.exercise_ids, db change 010).
 * Export: the ticked exercises of a micro lesson go into a new Draft weekly challenge (lesson
 * taken from the exercises) or into an existing Draft one.
 */
@Injectable()
export class WeeklyChallengeExercisesService {
  constructor(private readonly prisma: PrismaService) {}

  private q(sql: string, ...args: unknown[]) {
    return this.prisma.$queryRawUnsafe<Row[]>(sql, ...args);
  }

  /** Drafts that exercises can still be added to (status Draft, nobody played them). */
  async drafts() {
    const rows = await this.q(
      `SELECT w.id, w.title, w.week_start_date, w.week_end_date,
              cardinality(w.exercise_ids) AS exercises
         FROM weekly_challenges w
        WHERE w.status = 0 AND NOT EXISTS (SELECT 1 FROM weekly_challenge_sessions s WHERE s.weekly_challenge_id = w.id)
        ORDER BY w.week_start_date DESC, w.id DESC LIMIT 100`,
    );
    return rows.map((r) => ({ id: n(r.id), title: r.title, weekStartDate: r.week_start_date, weekEndDate: r.week_end_date, exercises: n(r.exercises) }));
  }

  async list(id: number) {
    await this.challenge(id);
    const rows = await this.q(
      `SELECT x.id, x.name, x.question_type, x.question, m.id AS micro_lesson_id, m.name AS micro_lesson_name, m.lesson_id
         FROM weekly_challenges w
         CROSS JOIN LATERAL unnest(w.exercise_ids) WITH ORDINALITY AS e(exercise_id, pos)
         JOIN exercises x ON x.id = e.exercise_id
         JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
        WHERE w.id = $1
        ORDER BY e.pos`, BigInt(id),
    );
    return rows.map((r) => ({
      id: n(r.id), name: r.name, questionType: n(r.question_type), question: r.question,
      microLessonId: n(r.micro_lesson_id), microLessonName: r.micro_lesson_name, lessonId: n(r.lesson_id),
    }));
  }

  async export(body: Row) {
    const ids = [...new Set((Array.isArray(body.exerciseIds) ? body.exerciseIds : []).map(Number).filter((x: number) => Number.isSafeInteger(x) && x > 0))] as number[];
    if (!ids.length) baseError('Pick at least one exercise');
    const found = await this.q(
      `SELECT x.id, m.name AS micro_lesson_name, l.id AS lesson_id, l.unit_id, u.main_id, mn.course_id, c.category_id, c.sub_category_id, c.country_id
         FROM exercises x
         JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
         JOIN bx_block_profile_lessons l ON l.id = m.lesson_id
         JOIN bx_block_profile_units u ON u.id = l.unit_id
         JOIN bx_block_profile_mains mn ON mn.id = u.main_id
         JOIN bx_block_profile_courses c ON c.id = mn.course_id
        WHERE x.id = ANY($1::bigint[])`, ids.map(String),
    );
    if (found.length !== ids.length) baseError('Some of the picked exercises no longer exist');

    return this.prisma.$transaction(async (tx) => {
      const run = (sql: string, ...args: unknown[]) => tx.$queryRawUnsafe<Row[]>(sql, ...args);
      let id = Number(body.weeklyChallengeId) || 0;
      let created = false;
      if (id) {
        const [w] = await run(`SELECT id, status FROM weekly_challenges WHERE id = $1 FOR UPDATE`, BigInt(id));
        if (!w) throw new NotFoundException('Weekly challenge not found');
        if (Number(w.status) !== 0) baseError('Exercises can only be added to a Draft weekly challenge');
        const [played] = await run(`SELECT 1 FROM weekly_challenge_sessions WHERE weekly_challenge_id = $1 LIMIT 1`, BigInt(id));
        if (played) baseError('Students already played this weekly challenge');
      } else {
        const first = found.find((r) => Number(r.id) === ids[0])!;
        const { start, end } = nextWeek();
        const base = `${first.micro_lesson_name} · week of ${start.toISOString().slice(0, 10)}`.slice(0, 90);
        let title = base;
        for (let i = 2; (await run(`SELECT 1 FROM weekly_challenges WHERE lower(title) = lower($1)`, title)).length; i++) title = `${base} (${i})`;
        const [w] = await run(
          `INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, now(), now()) RETURNING id`,
          title, first.country_id, first.category_id, first.sub_category_id, first.course_id, first.main_id, first.unit_id, first.lesson_id, start, end,
        );
        id = Number(w.id);
        created = true;
      }
      const [{ have }] = await run(`SELECT exercise_ids::text[] AS have FROM weekly_challenges WHERE id = $1`, BigInt(id));
      const existing = new Set((have as string[]).map(Number));
      const fresh = ids.filter((x) => !existing.has(x));
      const added = fresh.length;
      await run(`UPDATE weekly_challenges SET exercise_ids = exercise_ids || $2::bigint[], updated_at = now() WHERE id = $1`, BigInt(id), fresh.map(String));
      return { id, created, added, skipped: ids.length - added };
    });
  }
  async remove(id: number, exerciseId: number) {
    const w = await this.challenge(id);
    if (Number(w.status) !== 0) baseError('Exercises can only be removed while the weekly challenge is a Draft');
    await this.q(`UPDATE weekly_challenges SET exercise_ids = array_remove(exercise_ids, $2::bigint), updated_at = now() WHERE id = $1`, BigInt(id), BigInt(exerciseId));
    return { id, exerciseId };
  }

  private async challenge(id: number) {
    const [w] = await this.q(`SELECT id, status FROM weekly_challenges WHERE id = $1`, BigInt(id));
    if (!w) throw new NotFoundException('Weekly challenge not found');
    return w;
  }
}
