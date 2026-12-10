import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { baseError } from '../../common/validation-error';
import { hasDbChange } from '../../common/db-changes';
import { isChallengeExercise } from './weekly-challenge-exercises.rules';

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

  /**
   * Drafts that exercises can still be added to (status Draft, nobody played them). With a lesson,
   * only that lesson's drafts: a weekly challenge's exercises all come from its lesson.
   */
  async drafts(lessonId?: number) {
    const byLesson = Number.isSafeInteger(lessonId) && (lessonId as number) > 0;
    const rows = await this.q(
      `SELECT w.id, w.title, w.week_start_date, w.week_end_date, w.lesson_id, l.name AS lesson_name,
              cardinality(w.exercise_ids) AS exercises
         FROM weekly_challenges w
         LEFT JOIN bx_block_profile_lessons l ON l.id = w.lesson_id
        WHERE w.status = 0 AND NOT EXISTS (SELECT 1 FROM weekly_challenge_sessions s WHERE s.weekly_challenge_id = w.id)
          ${byLesson ? 'AND w.lesson_id = $1' : ''}
        ORDER BY w.week_start_date DESC, w.id DESC LIMIT 100`,
      ...(byLesson ? [BigInt(lessonId as number)] : []),
    );
    return rows.map((r) => ({
      id: n(r.id), title: r.title, weekStartDate: r.week_start_date, weekEndDate: r.week_end_date,
      lessonId: n(r.lesson_id), lessonName: r.lesson_name ?? null, exercises: n(r.exercises),
    }));
  }

  /**
   * The exercises of a lesson a weekly challenge can use, in lesson order (micro lessons, then
   * exercises), each with its Challenge tick, and the lesson's place in the curriculum.
   */
  async lessonExercises(lessonId: number, exclude?: number) {
    const [lesson] = await this.q(
      `SELECT l.id, l.name, l.unit_id, u.main_id, mn.course_id, c.category_id, c.sub_category_id, c.country_id
         FROM bx_block_profile_lessons l
         JOIN bx_block_profile_units u ON u.id = l.unit_id
         JOIN bx_block_profile_mains mn ON mn.id = u.main_id
         JOIN bx_block_profile_courses c ON c.id = mn.course_id
        WHERE l.id = $1`, BigInt(lessonId),
    );
    if (!lesson) throw new NotFoundException('Lesson not found');
    const ordered = await hasDbChange(this.prisma, 'exerciseOrder');
    const [{ flags }] = await this.q(`SELECT to_regclass('admin_exercise_flags') IS NOT NULL AS flags`);
    const rows = await this.q(
      `SELECT x.id, x.name, x.question_type, x.question, x.category_type, x.is_aha,
              (x.question_id IS NOT NULL) AS has_question, ${ordered ? 'x.needs_review' : 'false'} AS needs_review,
              m.id AS micro_lesson_id, m.name AS micro_lesson_name
              ${flags ? ', (f.exercise_id IS NOT NULL) AS has_flag, f.is_challenge AS flag_challenge' : ''}
         FROM exercises x
         JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
         ${flags ? 'LEFT JOIN admin_exercise_flags f ON f.exercise_id = x.id' : ''}
        WHERE m.lesson_id = $1
        ORDER BY m.position NULLS LAST, m.id, ${ordered ? 'x.position NULLS LAST, ' : ''}x.id`, BigInt(lessonId),
    );
    const used = await this.usage(rows.map((r) => Number(r.id)), exclude);
    return {
      lesson: { id: n(lesson.id), name: lesson.name },
      path: {
        country: n(lesson.country_id), grade: n(lesson.category_id), subject: n(lesson.sub_category_id),
        master: n(lesson.course_id), main: n(lesson.main_id), unit: n(lesson.unit_id), lesson: n(lesson.id),
      },
      exercises: rows.map((r) => ({
        id: n(r.id), name: r.name, questionType: n(r.question_type), question: r.question,
        microLessonId: n(r.micro_lesson_id), microLessonName: r.micro_lesson_name, isChallenge: isChallengeExercise(r),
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
    const [played] = await this.q(`SELECT 1 FROM weekly_challenge_sessions WHERE weekly_challenge_id = $1 LIMIT 1`, BigInt(id));
    if (played) baseError('Students already played this weekly challenge, so its exercises cannot change');
    await this.q(`UPDATE weekly_challenges SET exercise_ids = array_remove(exercise_ids, $2::bigint), updated_at = now() WHERE id = $1`, BigInt(id), BigInt(exerciseId));
    return { id, exerciseId };
  }

  private async challenge(id: number) {
    const [w] = await this.q(`SELECT id, status FROM weekly_challenges WHERE id = $1`, BigInt(id));
    if (!w) throw new NotFoundException('Weekly challenge not found');
    return w;
  }
}
