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

export interface ContentStats {
  totals: ContentCounts;
  /** One row per country, grade and subject that has lessons, micro lessons or exercises. */
  rows: ContentStatsRow[];
  /** Exercises whose micro lesson no longer exists (all countries only). Not in `rows`, but in `totals`. */
  unplaced: Pick<ContentCounts, 'exercises' | 'generated' | 'regular' | 'noQuestion'>;
}
