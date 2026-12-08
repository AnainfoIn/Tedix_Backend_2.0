import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeHtml } from '../records/sanitize';
import { checkExercise, ExerciseMode } from '../../generate-question/exercise-mode';
import { TemplateVariable } from '../../generate-question/template';

type Row = Record<string, any>;

/** Columns an exercise copies from its micro lesson (as Rails' set_hierarchy_from_micro_lesson). */
const HIERARCHY = ['country_id', 'category_id', 'sub_category_id', 'course_id', 'main_id', 'unit_id', 'lesson_id'];

/** Legacy question types (bx_block_assessmenttest_questionbanks.question_type) the editor can save. */
export const QUESTION_TYPES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
export const SHAPE_TYPES = ['square_with_center', 'square_with_cross', 'triangle', 'triangle_with_center', 'pentagon_with_center', 'asterisk'];

export interface OptionInput {
  id?: number | null;
  option: string;
  isCorrect: boolean;
  sequenceNumber: number | null;
}
export interface GroupInput {
  id?: number | null;
  shapeType?: string | null;
  options: OptionInput[];
}
export interface ExerciseInput {
  name: string;
  isAha: boolean;
  /**
   * category_type (Rails enum: 0 exercise, 1 challenge, 2 both). Null keeps the current one. With the
   * Exercise / Challenge ticks it follows them (Challenge alone 1, both 2, otherwise 0).
   */
  categoryType: number | null;
  /**
   * The editor's "Use as" ticks, each on its own (none is ticked by default and none clears another).
   * Null when the body does not send them: the stored ticks stay as they are.
   */
  flags: ExerciseFlags | null;
  question: {
    id?: number | null;
    questionType: number;
    question: string;
    questionBody: string | null;
    hint: string;
    solution: string;
    groups: GroupInput[];
  };
  /**
   * Regular or Template (questionbank_type). Null when not sent: the type and the variables stay as
   * they are and nothing about them is checked (callers that predate the switch).
   */
  mode: ExerciseMode | null;
  /** Template variables to save (replace the question's rows). Null: the rows stay as they are. */
  variables: TemplateVariable[] | null;
  /** Regular only: also delete the variable rows (kept by default so switching back restores them). */
  deleteVariables: boolean;
}

export interface ExerciseFlags {
  isExercise: boolean;
  isChallenge: boolean;
  generateQuestion: boolean;
}

/**
 * The Exercise, Challenge and Generate question ticks (AHA is is_aha). Kept apart from category_type, which
 * cannot say "neither" and is what the app reads; created by the API like the other admin_* tables.
 */
export const FLAGS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS admin_exercise_flags (
  exercise_id bigint PRIMARY KEY,
  is_exercise boolean NOT NULL DEFAULT false,
  is_challenge boolean NOT NULL DEFAULT false,
  generate_question boolean NOT NULL DEFAULT false,
  updated_at timestamp(6) NOT NULL DEFAULT now()
)`;

/** The ticks from a body, or null when it sends none of them. */
export function flagsOf(body: Record<string, any>): ExerciseFlags | null {
  if (body == null || !['isExercise', 'isChallenge', 'generateQuestion'].some((k) => typeof body[k] === 'boolean')) return null;
  return { isExercise: body.isExercise === true, isChallenge: body.isChallenge === true, generateQuestion: body.generateQuestion === true };
}

/** category_type for the ticks: Challenge alone 1, Challenge and Exercise 2, otherwise 0 (the Rails default). */
export const categoryTypeOfFlags = (f: ExerciseFlags) => (f.isChallenge ? (f.isExercise ? 2 : 1) : 0);

/** category_type values (Rails enum `exercise challenge both`). */
export const CATEGORY_TYPES = [0, 1, 2];

/** category_type from the body: null when it is not sent, NaN when it is not one of 0, 1, 2. */
export const categoryTypeOf = (v: unknown) => (v == null || v === '' ? null : CATEGORY_TYPES.includes(Number(v)) ? Number(v) : NaN);

const text = (v: unknown) => (typeof v === 'string' ? sanitizeHtml(v.trim()) : '');
const idOf = (v: unknown) => (v == null || v === '' ? null : Number.isInteger(Number(v)) ? Number(v) : NaN);

/**
 * The exercise editor of the micro lesson page: saves an exercise with its question, option groups
 * and options in one go (Rails tables, same shape the app reads), or deletes it with its content.
 */
@Injectable()
export class ExerciseEditorService {
  constructor(private readonly prisma: PrismaService) {}

  /** Checks the body and returns it cleaned, or throws with every problem found. */
  static parse(body: Record<string, any>): ExerciseInput {
    const problems: string[] = [];
    const name = text(body?.name);
    if (name.length < 2) problems.push('Name needs at least 2 characters');
    if (name.length > 100) problems.push('Name can have at most 100 characters');
    const q = body?.question ?? {};
    const questionType = Number(q.questionType);
    if (!QUESTION_TYPES.includes(questionType)) problems.push('Choose the exercise type');
    const question = text(q.question);
    const hint = text(q.hint);
    const solution = text(q.solution);
    if (!question) problems.push('Question is required');
    if (!hint) problems.push('Hint is required');
    if (!solution) problems.push('Solution is required');
    if (idOf(q.id) !== null && Number.isNaN(idOf(q.id))) problems.push('Invalid question');
    const flags = flagsOf(body);
    const categoryType = flags ? categoryTypeOfFlags(flags) : categoryTypeOf(body?.categoryType);
    if (Number.isNaN(categoryType)) problems.push('Invalid Exercise / Challenge value');
    const groups: GroupInput[] = (Array.isArray(q.groups) ? q.groups : []).map((g: Row) => ({
      id: idOf(g?.id),
      shapeType: g?.shapeType ? String(g.shapeType) : null,
      options: (Array.isArray(g?.options) ? g.options : []).map((o: Row) => ({
        id: idOf(o?.id),
        option: text(o?.option),
        isCorrect: !!o?.isCorrect,
        sequenceNumber: o?.sequenceNumber == null || o.sequenceNumber === '' ? null : Number(o.sequenceNumber),
      })),
    }));
    groups.forEach((g, i) => {
      if (Number.isNaN(g.id)) problems.push(`Invalid group ${i + 1}`);
      if (questionType === 11 && !g.shapeType) problems.push(`Shape ${i + 1} needs a shape`);
      if (g.shapeType && !SHAPE_TYPES.includes(g.shapeType)) problems.push(`Unknown shape in group ${i + 1}`);
      g.options.forEach((o, j) => {
        if (Number.isNaN(o.id)) problems.push(`Invalid option ${j + 1}`);
        if (!o.option) problems.push(`Answer ${j + 1}${groups.length > 1 ? ` in group ${i + 1}` : ''} is empty`);
        if (o.sequenceNumber !== null && !Number.isInteger(o.sequenceNumber)) problems.push(`Order of answer ${j + 1} must be a whole number`);
      });
    });
    let mode: ExerciseMode | null = null;
    if (body?.questionbankType != null) {
      if (body.questionbankType === 'regular' || body.questionbankType === 'template') mode = body.questionbankType;
      else problems.push('Choose Regular or Template');
    }
    const variables = Array.isArray(body?.variables) ? body.variables.map((v: Row, i: number) => ExerciseEditorService.variable(v, i, problems)) : null;
    if (problems.length) throw new BadRequestException({ message: problems.join('. '), problems });
    return {
      name,
      isAha: !!body?.isAha,
      categoryType,
      // Generate question is the Template choice: it follows Regular / Template when that is sent.
      flags: flags && mode ? { ...flags, generateQuestion: mode === 'template' } : flags,
      question: { id: idOf(q.id), questionType, question, questionBody: text(q.questionBody) || null, hint, solution, groups },
      mode,
      variables,
      deleteVariables: !!body?.deleteVariables,
    };
  }

  /** One variable row from the body: names and formulas as typed (trimmed), numbers or null. */
  private static variable(v: Row, i: number, problems: string[]): TemplateVariable {
    const name = typeof v?.name === 'string' ? v.name.trim() : '';
    if (!name) problems.push(`Variable ${i + 1} has no name`);
    const number = (x: unknown, what: string) => {
      if (x == null || x === '') return null;
      const n = Number(x);
      if (!Number.isFinite(n)) problems.push(`Variable ${name || i + 1}: ${what} must be a number`);
      return Number.isFinite(n) ? n : null;
    };
    const formula = typeof v?.formula === 'string' && v.formula.trim() ? v.formula.trim() : null;
    return { name, type: v?.type === 'float' ? 'float' : 'integer', min: number(v?.min, 'min'), max: number(v?.max, 'max'), formula };
  }

  /** The question's variable rows. */
  private async variablesOf(db: Pick<PrismaService, '$queryRawUnsafe'>, questionId: number | null | undefined): Promise<TemplateVariable[]> {
    if (questionId == null) return [];
    const rows = await db.$queryRawUnsafe<Row[]>('SELECT name, value_type, min_val, max_val, formula FROM bx_block_assessmenttest_variables WHERE questionbank_id = $1 ORDER BY id', questionId);
    return rows.map((r) => ({
      name: String(r.name).trim(),
      type: r.value_type === 'float' ? 'float' : 'integer',
      min: r.min_val == null ? null : Number(r.min_val),
      max: r.max_val == null ? null : Number(r.max_val),
      formula: r.formula?.trim() ? String(r.formula).trim() : null,
    }));
  }

  /** Replaces the question's variable rows (the rows Rails' "Variables" form and the template generator write). */
  private async writeVariables(tx: Pick<PrismaService, '$executeRawUnsafe'>, questionId: number, variables: TemplateVariable[]) {
    await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_variables WHERE questionbank_id = $1', questionId);
    for (const v of variables) {
      await tx.$executeRawUnsafe(
        `INSERT INTO bx_block_assessmenttest_variables (questionbank_id, name, value_type, min_val, max_val, formula, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
        questionId, v.name, v.type ?? 'integer', v.min ?? null, v.max ?? null, v.formula ?? null,
      );
    }
  }

  private flagsTable: Promise<unknown> | null = null;

  /** Stores the Use as ticks of an exercise (the table is created on first use). */
  private async writeFlags(db: Pick<PrismaService, '$executeRawUnsafe'>, exerciseId: number, f: ExerciseFlags) {
    this.flagsTable ??= this.prisma.$executeRawUnsafe(FLAGS_TABLE_SQL).catch((e) => { this.flagsTable = null; throw e; });
    await this.flagsTable;
    await db.$executeRawUnsafe(
      `INSERT INTO admin_exercise_flags (exercise_id, is_exercise, is_challenge, generate_question, updated_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (exercise_id) DO UPDATE SET is_exercise = EXCLUDED.is_exercise, is_challenge = EXCLUDED.is_challenge,
         generate_question = EXCLUDED.generate_question, updated_at = now()`,
      exerciseId, f.isExercise, f.isChallenge, f.generateQuestion,
    );
  }

  async save(exerciseId: number, body: Record<string, any>) {
    const input = ExerciseEditorService.parse(body);
    const [exercise] = await this.prisma.$queryRawUnsafe<Row[]>('SELECT id, micro_lesson_id FROM bx_block_assessmenttest_assessments WHERE id = $1', exerciseId);
    if (!exercise) throw new NotFoundException('Exercise not found');
    const taken = await this.prisma.$queryRawUnsafe<Row[]>(
      'SELECT 1 FROM bx_block_assessmenttest_assessments WHERE micro_lesson_id = $1 AND lower(name) = lower($2) AND id <> $3 LIMIT 1',
      exercise.micro_lesson_id,
      input.name,
      exerciseId,
    );
    if (taken.length) throw new BadRequestException({ message: 'Name has already been taken for this micro lesson', problems: ['Name has already been taken for this micro lesson'] });

    const q = input.question;
    // Regular / Template: the same checks as the editor shows (exercise-mode.ts), before anything is written.
    if (input.mode) {
      const kept = await this.variablesOf(this.prisma, q.id);
      const variables = input.mode === 'template' ? (input.variables ?? kept) : input.deleteVariables ? [] : (input.variables ?? kept);
      const texts = { ...q, groups: q.groups.map((g) => ({ shapeType: g.shapeType ?? null, options: g.options })) };
      // Regular: a {{name}} of a kept variable is still a placeholder, even after deleting the rows.
      const check = checkExercise(texts, input.mode, input.mode === 'regular' ? [...kept, ...(input.variables ?? [])] : variables);
      if (check.problems.length) throw new BadRequestException({ message: check.problems.join(' '), problems: check.problems });
    }
    const ordered = await hasDbChange(this.prisma, 'exerciseOrder');
    await this.prisma.$transaction(async (tx) => {
      // Saving in the editor is the check the "Check type" tag asks for.
      if (ordered) await tx.$executeRawUnsafe('UPDATE exercises SET needs_review = false, review_note = NULL WHERE id = $1', exerciseId);
      await tx.$executeRawUnsafe(
        'UPDATE bx_block_assessmenttest_assessments SET name = $1, is_aha = $2, category_type = COALESCE($3::int, category_type), updated_at = now() WHERE id = $4',
        input.name, input.isAha, input.categoryType, exerciseId,
      );
      if (input.flags) await this.writeFlags(tx, exerciseId, input.flags);

      let questionId = q.id;
      if (questionId != null) {
        const n = await tx.$executeRawUnsafe(
          `UPDATE bx_block_assessmenttest_questionbanks SET question_type = $1, question = $2, question_body = $3, hint = $4, solution = $5,
             questionbank_type = COALESCE($8, questionbank_type), updated_at = now()
           WHERE id = $6 AND assessment_id = $7`,
          q.questionType, q.question, q.questionBody, q.hint, q.solution, questionId, exerciseId, input.mode,
        );
        if (!n) throw new BadRequestException('This question belongs to another exercise');
      } else {
        const [row] = await tx.$queryRawUnsafe<Row[]>(
          `INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question_type, questionbank_type, question, question_body, hint, solution, created_at, updated_at)
           VALUES ($1, $2, $7, $3, $4, $5, $6, now(), now()) RETURNING id`,
          exerciseId, q.questionType, q.question, q.questionBody, q.hint, q.solution, input.mode ?? 'regular',
        );
        questionId = Number(row.id);
      }
      if (input.mode === 'template' && input.variables) await this.writeVariables(tx, questionId, input.variables);
      if (input.mode === 'regular' && input.deleteVariables) await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_variables WHERE questionbank_id = $1', questionId);

      // Groups and options: keep the ones sent (by id), add new ones, remove the rest.
      const oldGroups = await tx.$queryRawUnsafe<Row[]>('SELECT id FROM answer_option_groups WHERE questionbank_id = $1', questionId);
      const oldOptions = await tx.$queryRawUnsafe<Row[]>(
        `SELECT o.id FROM bx_block_assessmenttest_answer_options o JOIN answer_option_groups g ON g.id = o.answer_option_group_id WHERE g.questionbank_id = $1`,
        questionId,
      );
      const groupIds = new Set(oldGroups.map((g) => Number(g.id)));
      const optionIds = new Set(oldOptions.map((o) => Number(o.id)));
      const keptGroups = new Set<number>();
      const keptOptions = new Set<number>();

      for (const g of q.groups) {
        let groupId: number;
        if (g.id != null && groupIds.has(g.id)) {
          groupId = g.id;
          await tx.$executeRawUnsafe('UPDATE answer_option_groups SET shape_type = $1, updated_at = now() WHERE id = $2', g.shapeType ?? null, groupId);
        } else {
          const [row] = await tx.$queryRawUnsafe<Row[]>(
            'INSERT INTO answer_option_groups (questionbank_id, shape_type, created_at, updated_at) VALUES ($1, $2, now(), now()) RETURNING id',
            questionId, g.shapeType ?? null,
          );
          groupId = Number(row.id);
        }
        keptGroups.add(groupId);
        for (const o of g.options) {
          if (o.id != null && optionIds.has(o.id)) {
            keptOptions.add(o.id);
            await tx.$executeRawUnsafe(
              `UPDATE bx_block_assessmenttest_answer_options SET option = $1, is_correct = $2, sequence_number = $3, answer_option_group_id = $4, updated_at = now() WHERE id = $5`,
              o.option, o.isCorrect, o.sequenceNumber, groupId, o.id,
            );
          } else {
            await tx.$executeRawUnsafe(
              `INSERT INTO bx_block_assessmenttest_answer_options (questionbank_id, answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, now(), now())`,
              questionId, groupId, o.option, o.isCorrect, o.sequenceNumber,
            );
          }
        }
      }
      const dropOptions = [...optionIds].filter((id) => !keptOptions.has(id));
      if (dropOptions.length) {
        await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_answer_options WHERE id = ANY($1::bigint[])', dropOptions);
        await this.dropTranslations(tx, 'option', dropOptions);
      }
      const dropGroups = [...groupIds].filter((id) => !keptGroups.has(id));
      if (dropGroups.length) {
        await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_answer_options WHERE answer_option_group_id = ANY($1::bigint[])', dropGroups);
        await tx.$executeRawUnsafe('DELETE FROM answer_option_groups WHERE id = ANY($1::bigint[])', dropGroups);
      }
    });
    return { data: { saved: true } };
  }

  /**
   * "Add exercise" on the micro lesson page (design board 2): creates the exercise with its name,
   * AHA flag and Exercise / Challenge category (exercise when not sent), at the end of the micro lesson. Its question is added by the first save in the editor,
   * which opens with the type picked in the dialog.
   */
  async create(body: Record<string, any>) {
    const microLessonId = Number(body?.microLessonId);
    if (!Number.isInteger(microLessonId) || microLessonId <= 0) throw new BadRequestException('Invalid micro lesson');
    const name = text(body?.name).replace(/\s+/g, ' ');
    const problems: string[] = [];
    if (name.length < 2) problems.push('Name needs at least 2 characters');
    if (name.length > 100) problems.push('Name can have at most 100 characters');
    const flags = flagsOf(body);
    const categoryType = flags ? categoryTypeOfFlags(flags) : categoryTypeOf(body?.categoryType);
    if (Number.isNaN(categoryType)) problems.push('Invalid Exercise / Challenge value');
    if (problems.length) throw new BadRequestException({ message: problems.join('. '), problems });
    const [ml] = await this.prisma.$queryRawUnsafe<Row[]>(
      `SELECT ${HIERARCHY.join(', ')} FROM bx_block_profile_micro_lessons WHERE id = $1`,
      microLessonId,
    );
    if (!ml) throw new NotFoundException('Micro lesson not found');
    const taken = await this.prisma.$queryRawUnsafe<Row[]>(
      'SELECT 1 FROM bx_block_assessmenttest_assessments WHERE micro_lesson_id = $1 AND lower(name) = lower($2) LIMIT 1',
      microLessonId,
      name,
    );
    if (taken.length) throw new BadRequestException({ message: 'Name has already been taken for this micro lesson', problems: ['Name has already been taken for this micro lesson'] });
    const [row] = await this.prisma.$queryRawUnsafe<Row[]>(
      `INSERT INTO bx_block_assessmenttest_assessments (micro_lesson_id, name, category_type, is_aha, ${HIERARCHY.join(', ')}, created_at, updated_at)
       VALUES ($1, $2, $3, $4, ${HIERARCHY.map((_, i) => `$${i + 5}`).join(', ')}, now(), now()) RETURNING id`,
      microLessonId,
      name,
      categoryType ?? 0,
      !!body?.isAha,
      ...HIERARCHY.map((c) => ml[c] ?? null),
    );
    if (flags) await this.writeFlags(this.prisma, Number(row.id), flags);
    return { data: { id: Number(row.id), name } };
  }

  /** Sets the order of a micro lesson's exercises (drag in the exercise list). Needs DB change 003. */
  async reorder(body: Record<string, any>) {
    if (!(await hasDbChange(this.prisma, 'exerciseOrder'))) {
      throw new BadRequestException('Reordering needs database change 003 (see docs/DB_CHANGES.md)');
    }
    const microLessonId = Number(body?.microLessonId);
    const ids: number[] = Array.isArray(body?.ids) ? body.ids.map(Number) : [];
    if (!Number.isInteger(microLessonId) || !ids.every(Number.isInteger)) throw new BadRequestException('Invalid micro lesson or exercises');
    const current = (await this.prisma.$queryRawUnsafe<Row[]>('SELECT id FROM exercises WHERE micro_lesson_id = $1', microLessonId)).map((r) => Number(r.id));
    if (!current.length) throw new NotFoundException('Micro lesson has no exercises');
    if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.includes(id))) {
      throw new BadRequestException('The list of exercises changed meanwhile. Reload the page and try again.');
    }
    await this.prisma.$transaction(
      ids.map((id, i) => this.prisma.$executeRawUnsafe('UPDATE exercises SET position = $1, updated_at = now() WHERE id = $2', i + 1, id)),
    );
    return { data: { ids } };
  }

  /** Deletes the exercise with its questions, option groups, options, variables and translations. Refused once students have attempted it. */
  async remove(exerciseId: number) {
    const [exercise] = await this.prisma.$queryRawUnsafe<Row[]>('SELECT id FROM bx_block_assessmenttest_assessments WHERE id = $1', exerciseId);
    if (!exercise) throw new NotFoundException('Exercise not found');
    const attempts = await this.prisma.$queryRawUnsafe<Row[]>('SELECT 1 FROM bx_block_assessmenttest_attempted_assessments WHERE assessment_id = $1 LIMIT 1', exerciseId);
    if (attempts.length) throw new BadRequestException('Students have already done this exercise, so it cannot be deleted');
    await this.prisma.$transaction(async (tx) => {
      const questions = (await tx.$queryRawUnsafe<Row[]>('SELECT id FROM bx_block_assessmenttest_questionbanks WHERE assessment_id = $1', exerciseId)).map((r) => Number(r.id));
      if (questions.length) {
        const options = (
          await tx.$queryRawUnsafe<Row[]>(
            'SELECT o.id FROM bx_block_assessmenttest_answer_options o JOIN answer_option_groups g ON g.id = o.answer_option_group_id WHERE g.questionbank_id = ANY($1::bigint[])',
            questions,
          )
        ).map((r) => Number(r.id));
        if (options.length) {
          await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_answer_options WHERE id = ANY($1::bigint[])', options);
          await this.dropTranslations(tx, 'option', options);
        }
        await tx.$executeRawUnsafe('DELETE FROM answer_option_groups WHERE questionbank_id = ANY($1::bigint[])', questions);
        await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_variables WHERE questionbank_id = ANY($1::bigint[])', questions);
        await tx.$executeRawUnsafe(
          `DELETE FROM content_images WHERE contentable_type = 'BxBlockAssessmenttest::Questionbank' AND contentable_id = ANY($1::bigint[])`,
          questions,
        );
        await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_questionbanks WHERE id = ANY($1::bigint[])', questions);
        await this.dropTranslations(tx, 'question', questions);
      }
      await tx.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_assessments WHERE id = $1', exerciseId);
      await this.dropTranslations(tx, 'exercise', [exerciseId]);
    });
    return { data: { deleted: true } };
  }

  private async dropTranslations(tx: Pick<PrismaService, '$executeRawUnsafe' | '$queryRawUnsafe'>, itemType: string, ids: number[]) {
    // The table is created when the workspace is first opened; nothing to remove before that.
    const [t] = await tx.$queryRawUnsafe<Row[]>(`SELECT to_regclass('admin_content_translations') IS NOT NULL AS ok`);
    if (t?.ok) await tx.$executeRawUnsafe('DELETE FROM admin_content_translations WHERE item_type = $1 AND item_id = ANY($2::bigint[])', itemType, ids);
  }
}
