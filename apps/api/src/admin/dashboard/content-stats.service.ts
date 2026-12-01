import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ContentCounts, ContentOverview, ContentStats, ContentStatsRow } from './content-stats.types';

export type { ContentCounts, ContentOverview, ContentStats, ContentStatsRow };

type Row = Record<string, unknown>;
const n = (v: unknown) => (v == null ? 0 : Number(v));

const EMPTY: ContentCounts = { lessons: 0, microLessons: 0, emptyMicroLessons: 0, exercises: 0, generated: 0, regular: 0, noQuestion: 0 };

/**
 * Read-only content counts for the Dashboard page: lessons, micro lessons and exercises, with
 * exercises split into generated (template) and regular questions, the same rule the
 * DataAnalytics page uses. Exercises are placed by their micro lesson's grade and subject.
 */
@Injectable()
export class ContentStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async stats(countryId?: number): Promise<ContentStats> {
    const c = countryId ?? null;
    const rows = await this.prisma.$queryRawUnsafe<Row[]>(
      `WITH l AS (
         SELECT country_id, category_id, sub_category_id, COUNT(*) AS lessons
         FROM bx_block_profile_lessons WHERE ($1::bigint IS NULL OR country_id = $1::bigint)
         GROUP BY 1, 2, 3
       ), m AS (
         SELECT m.country_id, m.category_id, m.sub_category_id, COUNT(*) AS micro_lessons,
           COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM exercises e WHERE e.micro_lesson_id = m.id)) AS empty_micro_lessons
         FROM bx_block_profile_micro_lessons m WHERE ($1::bigint IS NULL OR m.country_id = $1::bigint)
         GROUP BY 1, 2, 3
       ), e AS (
         SELECT m.country_id, m.category_id, m.sub_category_id,
           COUNT(*) AS exercises,
           COUNT(*) FILTER (WHERE e.questionbank_type = 'template') AS generated,
           COUNT(*) FILTER (WHERE e.questionbank_type = 'regular') AS regular,
           COUNT(*) FILTER (WHERE e.question_id IS NULL) AS no_question
         FROM exercises e JOIN bx_block_profile_micro_lessons m ON m.id = e.micro_lesson_id
         WHERE ($1::bigint IS NULL OR m.country_id = $1::bigint)
         GROUP BY 1, 2, 3
       ), k AS (
         SELECT country_id, category_id, sub_category_id FROM l
         UNION SELECT country_id, category_id, sub_category_id FROM m
         UNION SELECT country_id, category_id, sub_category_id FROM e
       )
       SELECT k.country_id, co.name AS country_name, k.category_id, g.name AS grade_name, g.position AS grade_pos,
         k.sub_category_id, s.name AS subject_name,
         l.lessons, m.micro_lessons, m.empty_micro_lessons, e.exercises, e.generated, e.regular, e.no_question
       FROM k
       LEFT JOIN l USING (country_id, category_id, sub_category_id)
       LEFT JOIN m USING (country_id, category_id, sub_category_id)
       LEFT JOIN e USING (country_id, category_id, sub_category_id)
       LEFT JOIN account_block_countries co ON co.id = k.country_id
       LEFT JOIN categories g ON g.id = k.category_id
       LEFT JOIN sub_categories s ON s.id = k.sub_category_id
       ORDER BY co.name NULLS LAST, g.position NULLS LAST, g.name, s.name`,
      c,
    );

    const totals = { ...EMPTY };
    const out: ContentStatsRow[] = rows.map((r) => {
      const counts: ContentCounts = {
        lessons: n(r.lessons), microLessons: n(r.micro_lessons), emptyMicroLessons: n(r.empty_micro_lessons),
        exercises: n(r.exercises), generated: n(r.generated), regular: n(r.regular), noQuestion: n(r.no_question),
      };
      for (const key of Object.keys(totals) as Array<keyof ContentCounts>) totals[key] += counts[key];
      return {
        ...counts,
        country: { id: n(r.country_id), name: (r.country_name as string) ?? null },
        grade: { id: n(r.category_id), name: (r.grade_name as string) ?? null, position: r.grade_pos == null ? null : n(r.grade_pos) },
        subject: { id: n(r.sub_category_id), name: (r.subject_name as string) ?? null },
      };
    });

    const unplaced = { exercises: 0, generated: 0, regular: 0, noQuestion: 0 };
    if (c == null) {
      // Exercises pointing at a deleted micro lesson: counted apart, never hidden.
      const [o] = await this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT COUNT(*) AS exercises,
           COUNT(*) FILTER (WHERE questionbank_type = 'template') AS generated,
           COUNT(*) FILTER (WHERE questionbank_type = 'regular') AS regular,
           COUNT(*) FILTER (WHERE question_id IS NULL) AS no_question
         FROM exercises e WHERE NOT EXISTS (SELECT 1 FROM bx_block_profile_micro_lessons m WHERE m.id = e.micro_lesson_id)`,
      );
      Object.assign(unplaced, { exercises: n(o.exercises), generated: n(o.generated), regular: n(o.regular), noQuestion: n(o.no_question) });
      for (const key of Object.keys(unplaced) as Array<keyof typeof unplaced>) totals[key] += unplaced[key];
    }
    return { totals, overview: await this.overview(c), rows: out, unplaced };
  }

  /** Counts of the other curriculum levels and of exercise kinds, for the same country filter. */
  private async overview(c: number | null): Promise<ContentOverview> {
    const where = '($1::bigint IS NULL OR country_id = $1::bigint)';
    const [[s], types, [cols]] = await Promise.all([
      this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT
           (SELECT COUNT(*) FROM account_block_countries WHERE ($1::bigint IS NULL OR id = $1::bigint)) AS countries,
           (SELECT COUNT(*) FROM categories WHERE ${where}) AS grades,
           (SELECT COUNT(*) FROM sub_categories WHERE ${where}) AS subjects,
           (SELECT COUNT(*) FROM bx_block_profile_courses WHERE ${where}) AS masters,
           (SELECT COUNT(*) FROM bx_block_profile_mains WHERE ${where}) AS mains,
           (SELECT COUNT(*) FROM bx_block_profile_units WHERE ${where}) AS units,
           (SELECT COUNT(*) FROM bx_block_profile_micro_lessons WHERE ${where} AND micro_lesson_type = 0) AS video,
           (SELECT COUNT(*) FROM bx_block_profile_micro_lessons WHERE ${where} AND micro_lesson_type = 1) AS text,
           (SELECT COUNT(*) FROM bx_block_profile_micro_lessons WHERE ${where} AND micro_lesson_type NOT IN (0, 1)) AS other,
           (SELECT COUNT(*) FROM exercises e JOIN bx_block_profile_micro_lessons m ON m.id = e.micro_lesson_id
             WHERE ($1::bigint IS NULL OR m.country_id = $1::bigint) AND e.is_aha) AS aha`,
        c,
      ),
      this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT e.question_type AS type, COUNT(*) AS count, COUNT(*) FILTER (WHERE e.questionbank_type = 'template') AS generated
         FROM exercises e JOIN bx_block_profile_micro_lessons m ON m.id = e.micro_lesson_id
         WHERE ($1::bigint IS NULL OR m.country_id = $1::bigint) AND e.question_type IS NOT NULL
         GROUP BY 1 ORDER BY 2 DESC, 1`,
        c,
      ),
      this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exercises' AND column_name = 'needs_review') AS review,
           to_regclass('public.question_template_links') IS NOT NULL AS links`,
      ),
    ]);

    let needsReview: number | null = null;
    if (cols.review) {
      const [r] = await this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT COUNT(*) AS n FROM exercises e JOIN bx_block_profile_micro_lessons m ON m.id = e.micro_lesson_id
         WHERE ($1::bigint IS NULL OR m.country_id = $1::bigint) AND e.needs_review`,
        c,
      );
      needsReview = n(r.n);
    }
    let templateLinks: ContentOverview['templateLinks'] = null;
    if (cols.links) {
      const [r] = await this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT COUNT(*) AS links, COUNT(DISTINCT t.micro_lesson_id) AS quizzes
         FROM question_template_links t JOIN bx_block_profile_micro_lessons m ON m.id = t.micro_lesson_id
         WHERE ($1::bigint IS NULL OR m.country_id = $1::bigint)`,
        c,
      );
      templateLinks = { links: n(r.links), quizzes: n(r.quizzes) };
    }

    return {
      structure: { countries: n(s.countries), grades: n(s.grades), subjects: n(s.subjects), masters: n(s.masters), mains: n(s.mains), units: n(s.units) },
      microLessonTypes: { video: n(s.video), text: n(s.text), other: n(s.other) },
      exerciseTypes: types.map((t) => ({ type: n(t.type), count: n(t.count), generated: n(t.generated) })),
      needsReview,
      aha: n(s.aha),
      templateLinks,
    };
  }
}
