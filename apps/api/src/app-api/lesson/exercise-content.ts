import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { samePlaceholders, usesTemplate } from '../../generate-question/exercise-mode';
import { generate, placeholdersIn, QuestionTemplate, TemplateVariable } from '../../generate-question/template';
import { PrismaService } from '../../prisma/prisma.service';

type Db = Prisma.TransactionClient | PrismaService;
type Row = Record<string, any>;

/** How an exercise type is answered and graded. One grader and one public view per kind. */
export type ExerciseKind = 'choice' | 'blanks' | 'match' | 'pairs' | 'mistake' | 'memory' | 'value' | 'numberLine';

/** Legacy question types (bx_block_assessmenttest_questionbanks.question_type), as the editor and the app name them. */
export const EXERCISE_TYPES: Record<number, { name: string; kind: ExerciseKind }> = {
  0: { name: 'mcq', kind: 'choice' },
  1: { name: 'challenge', kind: 'choice' },
  2: { name: 'true_false', kind: 'choice' },
  3: { name: 'fill_in_the_blank', kind: 'blanks' },
  4: { name: 'match_the_column', kind: 'match' },
  5: { name: 'sequence', kind: 'blanks' },
  6: { name: 'multiple_choice', kind: 'choice' },
  7: { name: 'match_the_pairs', kind: 'pairs' },
  8: { name: 'find_the_mistake', kind: 'mistake' },
  9: { name: 'memory_card', kind: 'memory' },
  10: { name: 'number_pattern', kind: 'value' },
  11: { name: 'shape_pattern', kind: 'value' },
  12: { name: 'rule_discovery', kind: 'value' },
  13: { name: 'number_line', kind: 'numberLine' },
};

/** Exercise category (bx_block_assessmenttest_assessments.category_type): lessons show exercise and both. */
export const LESSON_CATEGORIES = [0, 2];
/** Challenge, Puzzle Mix: exercises with the Challenge tick (challenge and both). */
export const CHALLENGE_CATEGORIES = [1, 2];

export interface ContentOption {
  /** Internal key, stable within one content version: g<group>o<option>, 1-based, in stored order. Never sent to the app (option-keys.ts). */
  key: string;
  optionId: number | null;
  text: string;
  isCorrect: boolean;
  sequenceNumber: number | null;
}
export interface ContentGroup {
  key: string;
  shapeType: string | null;
  options: ContentOption[];
}

/**
 * Everything about one exercise, as frozen in a content version: what the app is shown AND the answer
 * key. Only `toPublic` (public-view.ts) decides what leaves the server.
 */
export interface ExerciseContent {
  format: 1;
  exerciseId: number;
  questionId: number;
  microLessonId: number;
  name: string;
  questionType: number;
  questionbankType: string;
  question: string;
  questionBody: string | null;
  hint: string;
  solution: string;
  groups: ContentGroup[];
  /** content_images rows: `keyName` in the text is replaced by the image link when a response is built. */
  images: Array<{ contentImageId: number; keyName: string; blobId: number | null }>;
  /** Template exercises only: generated per session item from these (see generateVariant). */
  variables?: TemplateVariable[];
  shuffleOptions?: boolean;
}

export interface MicroLessonContent {
  format: 1;
  microLessonId: number;
  lessonId: number;
  name: string;
  description: string | null;
  microLessonType: number;
  position: number | null;
  /** active_storage_blobs ids of the micro lesson's files (links are signed when a response is built). */
  files: { summaryVideo: number | null; summaryPdf: number | null; cheatsheetPdf: number | null };
}

export interface LessonContent {
  lesson: { id: number; name: string; unitId: number; countryId: number; gradeId: number };
  microLessons: MicroLessonContent[];
  /** Exercises included in a normal lesson, in micro lesson then exercise order. */
  exercises: ExerciseContent[];
}

export const kindOf = (questionType: number): ExerciseKind | null => EXERCISE_TYPES[questionType]?.kind ?? null;
/** Memory cards have no answer the user gives: they close on reveal and are not graded. */
export const isGradable = (c: Pick<ExerciseContent, 'questionType'>) => kindOf(c.questionType) !== 'memory';

const groupKey = (gi: number) => `g${gi + 1}`;
const optionKey = (gi: number, oi: number) => `g${gi + 1}o${oi + 1}`;
const ids = (rows: Row[], col = 'id') => rows.map((r) => BigInt(r[col]));
const num = (v: unknown) => (v == null ? null : Number(v));

const logger = new Logger('LessonContent');
const hasPlaceholders = (texts: Array<string | null | undefined>) => texts.some((t) => placeholdersIn(t).some((p) => !p.latexArgument));

/**
 * Reads a lesson's micro lessons and the exercises a normal lesson includes, in the given language
 * (exercise translations, change 002, when present). Works before and after changes 001 and 003.
 */
export async function loadLessonContent(db: Db, lessonId: bigint, languageId: bigint | null, categories: number[] = LESSON_CATEGORIES): Promise<LessonContent | null> {
  const [lesson] = await db.$queryRawUnsafe<Row[]>('SELECT id, name, unit_id, country_id, category_id FROM bx_block_profile_lessons WHERE id = $1', lessonId);
  if (!lesson) return null;
  const mls = await db.$queryRawUnsafe<Row[]>(
    'SELECT id, lesson_id, name, description, micro_lesson_type, position FROM bx_block_profile_micro_lessons WHERE lesson_id = $1 ORDER BY position NULLS LAST, id',
    lessonId,
  );
  const files = mls.length
    ? await db.$queryRawUnsafe<Row[]>(
        `SELECT record_id, name, blob_id FROM active_storage_attachments
         WHERE record_type = 'BxBlockProfile::MicroLesson' AND record_id = ANY($1::bigint[]) AND name IN ('summary_video', 'summary_pdf', 'cheatsheet_pdf')`,
        ids(mls),
      )
    : [];
  const fileOf = (mlId: unknown, name: string) => num(files.find((f) => String(f.record_id) === String(mlId) && f.name === name)?.blob_id);
  const microLessons: MicroLessonContent[] = mls.map((m) => ({
    format: 1,
    microLessonId: Number(m.id),
    lessonId: Number(m.lesson_id),
    name: m.name,
    description: m.description ?? null,
    microLessonType: Number(m.micro_lesson_type),
    position: num(m.position),
    files: { summaryVideo: fileOf(m.id, 'summary_video'), summaryPdf: fileOf(m.id, 'summary_pdf'), cheatsheetPdf: fileOf(m.id, 'cheatsheet_pdf') },
  }));

  const ordered = await hasDbChange(db as PrismaService, 'exerciseOrder');
  const exRows = mls.length
    ? await db.$queryRawUnsafe<Row[]>(
        ordered
          ? `SELECT id, micro_lesson_id, name, position FROM exercises
             WHERE micro_lesson_id = ANY($1::bigint[]) AND is_aha IS NOT TRUE AND category_type = ANY($2::int[])`
          : `SELECT id, micro_lesson_id, name, NULL::int AS position FROM bx_block_assessmenttest_assessments
             WHERE micro_lesson_id = ANY($1::bigint[]) AND is_aha IS NOT TRUE AND category_type = ANY($2::int[])`,
        ids(mls),
        categories,
      )
    : [];
  const mlOrder = new Map(microLessons.map((m, i) => [m.microLessonId, i]));
  exRows.sort(
    (a, b) =>
      mlOrder.get(Number(a.micro_lesson_id))! - mlOrder.get(Number(b.micro_lesson_id))! ||
      (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) ||
      Number(a.id) - Number(b.id),
  );
  const exercises = await loadExercises(db, exRows, languageId);
  return {
    lesson: { id: Number(lesson.id), name: lesson.name, unitId: Number(lesson.unit_id), countryId: Number(lesson.country_id), gradeId: Number(lesson.category_id) },
    microLessons,
    exercises,
  };
}

/**
 * Exercises by id, in the given order and language, with the same rules as a lesson (Template or
 * served as saved). Used by Challenge and AHA, which pick their own exercises.
 */
export async function loadExercisesByIds(db: Db, exerciseIds: bigint[], languageId: bigint | null): Promise<ExerciseContent[]> {
  if (!exerciseIds.length) return [];
  const rows = await db.$queryRawUnsafe<Row[]>(
    'SELECT id, micro_lesson_id, name FROM bx_block_assessmenttest_assessments WHERE id = ANY($1::bigint[])',
    exerciseIds,
  );
  const order = new Map(exerciseIds.map((id, i) => [String(id), i]));
  rows.sort((a, b) => order.get(String(a.id))! - order.get(String(b.id))!);
  return loadExercises(db, rows, languageId);
}

async function loadExercises(db: Db, exRows: Row[], languageId: bigint | null): Promise<ExerciseContent[]> {
  if (!exRows.length) return [];
  const qs = await db.$queryRawUnsafe<Row[]>(
    `SELECT DISTINCT ON (assessment_id) id, assessment_id, question_type, questionbank_type, question, question_body, hint, solution
     FROM bx_block_assessmenttest_questionbanks WHERE assessment_id = ANY($1::bigint[]) ORDER BY assessment_id, id`,
    ids(exRows),
  );
  const qByEx = new Map(qs.map((q) => [String(q.assessment_id), q]));
  const qIds = ids(qs);
  const [opts, vars, imgs] = qIds.length
    ? await Promise.all([
        db.$queryRawUnsafe<Row[]>(
          `SELECT g.questionbank_id, g.id AS group_id, g.shape_type, o.id AS option_id, o.option, o.is_correct, o.sequence_number
           FROM answer_option_groups g JOIN bx_block_assessmenttest_answer_options o ON o.answer_option_group_id = g.id
           WHERE g.questionbank_id = ANY($1::bigint[]) ORDER BY g.id, o.id`,
          qIds,
        ),
        db.$queryRawUnsafe<Row[]>(
          'SELECT questionbank_id, name, value_type, min_val, max_val, formula FROM bx_block_assessmenttest_variables WHERE questionbank_id = ANY($1::bigint[]) ORDER BY id',
          qIds,
        ),
        db.$queryRawUnsafe<Row[]>(
          `SELECT ci.id, ci.contentable_id, ci.key_name, a.blob_id FROM content_images ci
           LEFT JOIN active_storage_attachments a ON a.record_type = 'BxBlockProfile::ContentImage' AND a.record_id = ci.id AND a.name = 'image'
           WHERE ci.contentable_type = 'BxBlockAssessmenttest::Questionbank' AND ci.contentable_id = ANY($1::bigint[]) AND ci.key_name IS NOT NULL ORDER BY ci.id`,
          qIds,
        ),
      ])
    : [[], [], []];
  const translations = languageId != null ? await loadTranslations(db, ids(exRows), opts.map((o) => BigInt(o.option_id)), languageId) : null;

  const out: ExerciseContent[] = [];
  for (const ex of exRows) {
    const q = qByEx.get(String(ex.id));
    if (!q) continue; // an exercise without a question cannot be answered
    const questionType = Number(q.question_type);
    if (!EXERCISE_TYPES[questionType]) {
      logger.warn(`Exercise ${ex.id} has unknown question type ${questionType}: left out of the lesson`);
      continue;
    }
    const tr = translations?.exercises.get(String(ex.id));
    // A translation is used only when it keeps the original's {{placeholders}} (machine translations may drop them).
    const pick = (own: string | null, t: string | null | undefined) => (t != null && String(t).trim() && samePlaceholders(own, String(t)) ? String(t) : own);
    const groups: ContentGroup[] = [];
    const byGroup = new Map<string, ContentGroup>();
    for (const o of opts.filter((o) => String(o.questionbank_id) === String(q.id))) {
      let g = byGroup.get(String(o.group_id));
      if (!g) {
        g = { key: groupKey(groups.length), shapeType: o.shape_type ?? null, options: [] };
        byGroup.set(String(o.group_id), g);
        groups.push(g);
      }
      const gi = groups.indexOf(g);
      g.options.push({
        key: optionKey(gi, g.options.length),
        optionId: Number(o.option_id),
        text: pick(o.option ?? '', translations?.options.get(String(o.option_id))) ?? '',
        isCorrect: !!o.is_correct,
        sequenceNumber: num(o.sequence_number),
      });
    }
    const variables: TemplateVariable[] = vars
      .filter((v) => String(v.questionbank_id) === String(q.id))
      .map((v) => ({
        name: String(v.name).trim(),
        type: v.value_type === 'float' ? 'float' : 'integer',
        min: num(v.min_val),
        max: num(v.max_val),
        formula: v.formula?.trim() ? String(v.formula).trim() : null,
      }));
    const questionbankType = q.questionbank_type ?? 'regular';
    const texts = {
      question: pick(q.question ?? '', tr?.question) ?? '',
      questionBody: pick(q.question_body ?? null, tr?.question_body),
      hint: pick(q.hint ?? '', tr?.hint) ?? '',
      solution: pick(q.solution ?? '', tr?.solution) ?? '',
    };
    // One rule for every section: a Template generates, everything else is served exactly as saved.
    const template = usesTemplate(questionbankType, variables);
    if (!template && hasPlaceholders([texts.question, texts.questionBody, texts.hint, texts.solution, ...groups.flatMap((g) => g.options.map((o) => o.text))])) {
      logger.warn(`Exercise ${ex.id} has unfilled {{placeholders}} but is not a usable Template (${questionbankType}, ${variables.length} variables): left out`);
      continue;
    }
    out.push({
      format: 1,
      exerciseId: Number(ex.id),
      questionId: Number(q.id),
      microLessonId: Number(ex.micro_lesson_id),
      name: pick(ex.name, tr?.name) ?? ex.name,
      questionType,
      questionbankType,
      ...texts,
      groups,
      images: imgs.filter((i) => String(i.contentable_id) === String(q.id)).map((i) => ({ contentImageId: Number(i.id), keyName: String(i.key_name), blobId: num(i.blob_id) })),
      ...(template ? { variables, shuffleOptions: questionType === 2 } : {}),
    });
  }
  return out;
}

async function loadTranslations(db: Db, exerciseIds: bigint[], optionIds: bigint[], languageId: bigint) {
  const exercises = new Map<string, Row>();
  const options = new Map<string, string>();
  const [present] = await db.$queryRawUnsafe<Row[]>(
    "SELECT to_regclass('exercise_translations') IS NOT NULL AS ex, to_regclass('exercise_option_translations') IS NOT NULL AS opt",
  );
  if (present?.ex && exerciseIds.length) {
    for (const r of await db.$queryRawUnsafe<Row[]>(
      'SELECT exercise_id, name, question, question_body, hint, solution FROM exercise_translations WHERE language_id = $1 AND exercise_id = ANY($2::bigint[])',
      languageId,
      exerciseIds,
    ))
      exercises.set(String(r.exercise_id), r);
  }
  if (present?.opt && optionIds.length) {
    for (const r of await db.$queryRawUnsafe<Row[]>(
      'SELECT option_id, option FROM exercise_option_translations WHERE language_id = $1 AND option_id = ANY($2::bigint[])',
      languageId,
      optionIds,
    ))
      options.set(String(r.option_id), r.option);
  }
  return { exercises, options };
}

/**
 * A template exercise's question for one session item: the numbers drawn from `seed`, with the
 * answer key. Same seed, same question. Null when the template cannot produce one (then the
 * exercise is left out of the session rather than shown with its placeholders).
 */
export function generateVariant(c: ExerciseContent, seed: number): ExerciseContent | null {
  return generateVariants(c, seed, 1)[0] ?? null;
}

/**
 * Up to `count` DIFFERENT questions of a template exercise (as the student sees them: text and options), drawn from
 * `seed`; fewer when its ranges and conditions allow fewer (never one twice). Empty when it is not a template or
 * cannot produce any. generateVariant is the first of them.
 */
export function generateVariants(c: ExerciseContent, seed: number, count: number): ExerciseContent[] {
  if (!c.variables?.length || count < 1) return [];
  const template: QuestionTemplate = {
    questionType: c.questionType,
    question: c.question,
    questionBody: c.questionBody,
    hint: c.hint,
    solution: c.solution,
    groups: c.groups.map((g) => ({ shapeType: g.shapeType, options: g.options.map((o) => ({ option: o.text, isCorrect: o.isCorrect, sequenceNumber: o.sequenceNumber })) })),
    variables: c.variables,
    shuffleOptions: c.shuffleOptions,
  };
  try {
    // distinct: two options of a group never come out the same (e.g. both "12").
    const { variants } = generate(template, { count, seed, strict: false, distinct: true });
    const { variables: _vars, shuffleOptions: _shuffle, ...rest } = c;
    return variants.map((v) => ({
      ...rest,
      question: v.question,
      questionBody: v.questionBody,
      hint: v.hint,
      solution: v.solution,
      groups: v.groups.map((g, gi) => ({
        key: groupKey(gi),
        shapeType: g.shapeType ?? null,
        options: g.options.map((o, oi) => ({ key: optionKey(gi, oi), optionId: null, text: o.option, isCorrect: o.isCorrect, sequenceNumber: o.sequenceNumber })),
      })),
    }));
  } catch (e) {
    logger.warn(`Template exercise ${c.exerciseId} cannot generate a question: ${(e as Error).message}`);
    return [];
  }
}
