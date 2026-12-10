import { hasDbChange } from '../../common/db-changes';
import type { HookContext, ValidateArgs } from '../records/hooks';

type Row = Record<string, any>;

const DRAFT = 0;
const PUBLISHED = 1;
const CLOSED = 2;

/**
 * The Challenge tick of an exercise (Lessons > micro lesson > exercise > Use as). Exercises saved
 * before the ticks were kept apart (admin_exercise_flags) read it from category_type and is_aha,
 * as the micro lesson page does. Any exercise type can be ticked.
 */
export function isChallengeExercise(row: { has_flag?: unknown; flag_challenge?: unknown; category_type?: unknown; is_aha?: unknown }): boolean {
  if (row.has_flag) return !!row.flag_challenge;
  if (row.is_aha) return false;
  const ct = Number(row.category_type);
  return ct === 1 || ct === 2;
}

/** exerciseIds from a request: positive ids, duplicates dropped, order kept. Null when it is not a list of ids. */
export function parseExerciseIds(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const out: number[] = [];
  for (const v of value) {
    const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

const time = (v: unknown) => (v instanceof Date ? v : v ? new Date(String(v)) : null);

/**
 * Weekly challenge create / edit (records hook): the exercises chosen in the form (exerciseIds)
 * are checked and saved with the challenge, in the same write (weekly_challenges.exercise_ids).
 *  - every exercise must belong to the challenge's lesson;
 *  - they can change only while nobody played it and it is a Draft (or a closed / ended one
 *    that nobody played, which can be edited again like a draft);
 *  - a lesson change without new exercises is refused when exercises of the old lesson are kept.
 * Requests without exerciseIds keep working as before.
 */
async function checkExercises({ prisma }: HookContext, { data, values, input, current, add }: ValidateArgs): Promise<void> {
  const sent = 'exerciseIds' in input && input.exerciseIds !== undefined;
  const lessonChanged = !!current && 'lessonId' in input && String(values.lessonId ?? '') !== String(current.lessonId ?? '');
  if (!sent && !lessonChanged) return;

  const ids = sent ? parseExerciseIds(input.exerciseIds) : null;
  if (!(await hasDbChange(prisma, 'weeklyExercises'))) {
    if (ids?.length) add('exerciseIds', 'Saving the exercises needs database change 010 (weekly_challenges.exercise_ids)');
    return;
  }

  if (!sent) {
    const [row] = await prisma.$queryRawUnsafe<Row[]>(`SELECT cardinality(exercise_ids)::int AS n FROM weekly_challenges WHERE id = $1`, BigInt(current!.id as number));
    if (Number(row?.n) > 0) add('exerciseIds', 'The exercises are from the previous lesson: choose the exercises of the new lesson');
    return;
  }
  if (!ids) return add('exerciseIds', 'Exercises must be a list of exercise ids');

  if (current) {
    const played = await prisma.$queryRawUnsafe<Row[]>(`SELECT 1 FROM weekly_challenge_sessions WHERE weekly_challenge_id = $1 LIMIT 1`, BigInt(current.id as number));
    if (played.length) return add('exerciseIds', 'Students already played this weekly challenge, so its exercises cannot change');
    const end = time(current.weekEndDate);
    const over = Number(current.status) === CLOSED || (!!end && end <= new Date());
    if (Number(current.status) === PUBLISHED && Number(values.status) !== DRAFT && !over) {
      return add('exerciseIds', 'Exercises can only be changed while the weekly challenge is a Draft');
    }
  }
  if (!ids.length) return add('exerciseIds', 'Pick at least one exercise');

  const lessonId = Number(values.lessonId);
  if (!lessonId) return; // "Lesson must exist" is reported by the lesson field
  const rows = await prisma.$queryRawUnsafe<Row[]>(
    `SELECT x.id FROM exercises x JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
      WHERE x.id = ANY($1::bigint[]) AND m.lesson_id = $2`,
    ids.map(String), BigInt(lessonId),
  );
  const missing = ids.length - rows.length;
  if (missing) {
    return add('exerciseIds', `${missing} of the picked exercises ${missing === 1 ? 'is' : 'are'} not in this lesson or no longer exist${missing === 1 ? 's' : ''}`);
  }
  data.exercise_ids = ids.map(String);
}

/**
 * Publishing needs every exercise to have its question: a weekly challenge is not published
 * (created as Published, or a Draft / closed one set to Published) while one of its exercises
 * has none. Checked on the exercises sent with the request, else on the saved ones. Drafts
 * always save; "Needs review" never blocks.
 */
async function checkPublishable({ prisma }: HookContext, { values, input, current, add }: ValidateArgs): Promise<void> {
  if (Number(values.status) !== PUBLISHED) return;
  const sent = 'exerciseIds' in input && input.exerciseIds !== undefined;
  const becoming = !current || Number(current.status) !== PUBLISHED;
  if (!becoming && !sent) return;
  if (!(await hasDbChange(prisma, 'weeklyExercises'))) return;
  const ids = sent ? parseExerciseIds(input.exerciseIds) : null;
  if (sent && !ids) return;
  if (!ids && !current) return;
  const rows = ids
    ? await prisma.$queryRawUnsafe<Row[]>(
      `SELECT q.name FROM exercises q WHERE q.id = ANY($1::bigint[]) AND q.question_id IS NULL ORDER BY q.id`, ids.map(String),
    )
    : await prisma.$queryRawUnsafe<Row[]>(
      `SELECT q.name FROM weekly_challenges w CROSS JOIN LATERAL unnest(w.exercise_ids) WITH ORDINALITY AS e(exercise_id, pos)
         JOIN exercises q ON q.id = e.exercise_id
        WHERE w.id = $1 AND q.question_id IS NULL ORDER BY e.pos`, BigInt(current!.id as number),
    );
  if (!rows.length) return;
  const names = rows.slice(0, 3).map((r) => `“${r.name}”`).join(', ') + (rows.length > 3 ? ` and ${rows.length - 3} more` : '');
  add('status', `It cannot be published: ${rows.length} exercise${rows.length === 1 ? ' has' : 's have'} no question yet (${names}). Add the question or remove ${rows.length === 1 ? 'it' : 'them'}, or keep it as a Draft.`);
}

/**
 * Weekly challenge create / edit (records hook): the picked exercises (checkExercises), then
 * whether it can be published with them (checkPublishable).
 */
export async function validateWeeklyExercises(ctx: HookContext, args: ValidateArgs): Promise<void> {
  let failed = false;
  const add = (field: string, message: string) => {
    if (field === 'exerciseIds') failed = true;
    args.add(field, message);
  };
  await checkExercises(ctx, { ...args, add });
  if (!failed) await checkPublishable(ctx, args);
}
