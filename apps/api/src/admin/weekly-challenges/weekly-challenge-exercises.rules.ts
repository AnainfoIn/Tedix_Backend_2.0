import { hasDbChange } from '../../common/db-changes';
import type { HookContext, ValidateArgs } from '../records/hooks';
import { checkOnePerGradeWeek, isFixed } from './weekly-challenge-lifecycle';

type Row = Record<string, any>;

const PUBLISHED = 1;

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

/** The curriculum columns of a weekly challenge, taken from its exercise: form field → column. */
const CHAIN: Array<[string, string]> = [
  ['countryId', 'country_id'], ['categoryId', 'category_id'], ['subCategoryId', 'sub_category_id'], ['courseId', 'course_id'],
  ['mainId', 'main_id'], ['unitId', 'unit_id'], ['lessonId', 'lesson_id'],
];

/**
 * Weekly challenge create / edit (records hook): the one AHA exercise chosen in the form (exerciseIds: [id]) is checked
 * and saved with the challenge, in the same write (weekly_challenges.exercise_ids), and the challenge's country, grade,
 * subject, master, main, unit and lesson are taken from it (the admin picks Grade › Subject ›
 * Master › Main › Unit › Lesson, then the exercise).
 *  - exactly one exercise, and it must be an AHA exercise (exercises.is_aha); the same one can be used in other weeks;
 *  - it is required on create; it can change until the challenge goes live (Draft or scheduled), never once played.
 * Challenges saved before this rule (several exercises of one lesson) stay as they are and keep working.
 */
async function checkExercises({ prisma }: HookContext, { data, values, input, current, add }: ValidateArgs): Promise<void> {
  const sent = 'exerciseIds' in input && input.exerciseIds !== undefined;
  if (!sent) {
    if (!current) add('exerciseIds', 'Choose the AHA exercise');
    return;
  }
  const ids = parseExerciseIds(input.exerciseIds);
  if (!(await hasDbChange(prisma, 'weeklyExercises'))) {
    if (ids?.length) add('exerciseIds', 'Saving the exercise needs database change 010 (weekly_challenges.exercise_ids)');
    return;
  }
  if (!ids) return add('exerciseIds', 'Exercises must be a list of exercise ids');

  if (current) {
    const played = await prisma.$queryRawUnsafe<Row[]>(`SELECT 1 FROM weekly_challenge_sessions WHERE weekly_challenge_id = $1 LIMIT 1`, BigInt(current.id as number));
    if (played.length) return add('exerciseIds', 'Students already played this weekly challenge, so its exercise cannot change');
    if (isFixed(current)) return add('exerciseIds', 'The exercise cannot change once the weekly challenge is live or closed');
  }
  if (ids.length !== 1) return add('exerciseIds', ids.length ? 'A weekly challenge has one AHA exercise: choose only one' : 'Choose the AHA exercise');

  const [x] = await prisma.$queryRawUnsafe<Row[]>(
    `SELECT x.id, x.is_aha, l.id AS lesson_id, l.unit_id, u.main_id, mn.course_id, c.category_id, c.sub_category_id, c.country_id
       FROM exercises x
       JOIN bx_block_profile_micro_lessons m ON m.id = x.micro_lesson_id
       JOIN bx_block_profile_lessons l ON l.id = m.lesson_id
       JOIN bx_block_profile_units u ON u.id = l.unit_id
       JOIN bx_block_profile_mains mn ON mn.id = u.main_id
       JOIN bx_block_profile_courses c ON c.id = mn.course_id
      WHERE x.id = $1`,
    BigInt(ids[0]),
  );
  if (!x) return add('exerciseIds', 'The chosen exercise no longer exists');
  if (x.is_aha !== true) return add('exerciseIds', 'Only an AHA exercise can be used in a weekly challenge');
  data.exercise_ids = ids.map(String);
  for (const [field, column] of CHAIN) {
    const value = x[column] == null ? null : Number(x[column]);
    data[column] = value;
    values[field] = value;
  }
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
 * Weekly challenge create / edit (records hook): the AHA exercise (checkExercises), one challenge per grade and week
 * (with the grade it gives), then whether it can be published (checkPublishable).
 */
export async function validateWeeklyExercises(ctx: HookContext, args: ValidateArgs): Promise<void> {
  let failed = false;
  const add = (field: string, message: string) => {
    if (field === 'exerciseIds') failed = true;
    args.add(field, message);
  };
  await checkExercises(ctx, { ...args, add });
  if (!failed) await checkOnePerGradeWeek(ctx, { ...args, add });
  if (!failed) await checkPublishable(ctx, args);
}
