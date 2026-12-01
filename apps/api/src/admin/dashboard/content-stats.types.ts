/** Shapes of GET /admin/api/dashboard/content, shared with the admin panel (no imports, so the panel can use it). */

/** Content counts for one place in the curriculum (or for everything). */
export interface ContentCounts {
  lessons: number;
  microLessons: number;
  /** Micro lessons that have no exercise yet. */
  emptyMicroLessons: number;
  exercises: number;
  /** questionbank_type = 'template': values are generated from the question's variables each time. */
  generated: number;
  /** questionbank_type = 'regular': fixed values. */
  regular: number;
  /** Exercises with no question yet. */
  noQuestion: number;
}

export interface ContentStatsRow extends ContentCounts {
  country: { id: number; name: string | null };
  grade: { id: number; name: string | null; position: number | null };
  subject: { id: number; name: string | null };
}

/** Everything else the Dashboard shows, for the same country filter. */
export interface ContentOverview {
  /** Curriculum levels above the lesson. countries is 1 when a country is picked. */
  structure: { countries: number; grades: number; subjects: number; masters: number; mains: number; units: number };
  /** micro_lesson_type: 0 = video, 1 = text. */
  microLessonTypes: { video: number; text: number; other: number };
  /** Exercises per question type (question_type), most used first. Exercises with no question are not listed. */
  exerciseTypes: Array<{ type: number; count: number; generated: number }>;
  /** Exercises tagged "Check type" (needs_review); null when the database has no such column yet. */
  needsReview: number | null;
  /** Aha exercises. */
  aha: number;
  /** Template exercises linked to quizzes (question_template_links); null when that table does not exist yet. */
  templateLinks: { links: number; quizzes: number } | null;
}

export interface ContentStats {
  totals: ContentCounts;
  overview: ContentOverview;
  /** One row per country, grade and subject that has lessons, micro lessons or exercises. */
  rows: ContentStatsRow[];
  /** Exercises whose micro lesson no longer exists (all countries only). Not in `rows`, but in `totals`. */
  unplaced: Pick<ContentCounts, 'exercises' | 'generated' | 'regular' | 'noQuestion'>;
}
