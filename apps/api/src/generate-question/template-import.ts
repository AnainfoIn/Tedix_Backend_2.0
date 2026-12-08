import { z } from 'zod';
import { checkExercise, ExerciseTexts, fixedValues } from './exercise-mode';
import { calc } from './expression';
import { ANSWERS, IMPORT_TYPES, ImportQuestion, importProblems, toQuestion } from './import';
import { placeholdersIn, TemplateVariable } from './template';

/**
 * Generate template from pasted questions, for every type that can be a Template.
 *
 * Claude reads each pasted question twice in one answer: once as written ("regular") and once as a
 * template whose changing numbers are variables and whose answers, hint and solution are formulas of
 * them. The template is then checked here, not trusted:
 *  - it must pass the editor's Template checks (variables used, valid formulas, values that fit);
 *  - filled with the example values Claude gives, it must give back the numbers of the pasted question
 *    and its answers (so every formula is right for the pasted question);
 *  - no number that comes from the variables may stay written as a fixed number (a "28" in the
 *    solution that is only right for the pasted values);
 *  - the students' versions must differ (enough distinct questions, no repeated options).
 * What fails comes back to Claude once with the reasons; what still fails is shown to the admin.
 */

const variable = z.object({
  name: z.string().describe('Short name used in the placeholders, e.g. a'),
  min: z.number().int().nullable().describe('Smallest value (random variables). For a formula variable: values below are not used, or null'),
  max: z.number().int().nullable().describe('Largest value (random variables). For a formula variable: values above are not used, or null'),
  formula: z.string().nullable().describe('Null for a random variable; for a computed one an expression of the others, e.g. "a + b"'),
});

export function templateSchema(type: number) {
  const fields = { question: z.string(), hint: z.string(), solution: z.string(), ...ANSWERS[type] };
  return z.object({
    exercises: z.array(z.object({
      regular: z.object(fields).describe('The question exactly as pasted, with its answers, hint and solution (fixed numbers)'),
      template: z.object(fields).describe('The same question as a template: {{a}}, {{b}}... where the numbers change; answers, hint and solution as {{formulas}} of them'),
      variables: z.array(variable),
      example: z.array(z.object({ name: z.string(), value: z.number() })).describe('The value of each random variable that gives back the pasted question'),
    })),
    skipped: z.array(z.object({ text: z.string(), reason: z.string() })).describe('Parts of the text that are not a question of this type, with why'),
  });
}

export type TemplateOutput = {
  exercises: Array<{ regular: Record<string, any>; template: Record<string, any>; variables: Array<Record<string, any>>; example: Array<{ name: string; value: number }> }>;
  skipped: Array<{ text: string; reason: string }>;
};
export type TemplateDraft = TemplateOutput['exercises'][number];

export const templateSystemPrompt = (type: number) => {
  const t = IMPORT_TYPES[type];
  return [
    'You turn maths questions that a teacher pasted into TEMPLATE exercises for Tedix, a maths learning app for school students.',
    'A template gives every student new numbers: it has variables, and every number that depends on them is a formula.',
    `Every exercise is of the type "${t.name}": ${t.fields}.`,
    'For each question in the text, in order, give:',
    '- regular: the question as pasted, with its answers, hint and solution. Keep the teacher\'s language and wording; when the text gives the answer use it, otherwise work it out and check it.',
    '- template: the same exercise, same wording and same structure (same number of options, pairs, rows, terms, shapes, tiles, in the same order, the same one correct/hidden/missing), where:',
    '  * the numbers that should change are variables written {{a}}, {{b}}, {{c}}... (2 to 4 variables; keep numbers that define the task fixed, e.g. the 2 of "even", or the rule\'s shape);',
    '  * EVERY number that follows from them, in the question, options, cards, rows, terms, tiles, hint and solution, is a formula in double braces: {{a + b}}, {{a * b}}, {{2 * a + 1}}, {{a * b - 1}}. Never leave a computed number written out: it would be wrong for other values;',
    '  * wrong options and distractors are formulas too, chosen so they never equal the right answer (e.g. {{a * b + a}}, {{a + b + 1}});',
    '  * the hint and solution only use the variables and formulas, never a worked example with fixed numbers;',
    '  * every version must stay true: when a property matters (even, odd, divisible, a result that must be positive or whole), build it into the formula (e.g. an even number {{2 * a}}, an odd one {{2 * a + 1}}, a whole quotient {{a * b}} / {{b}} = {{a}}) or add a formula variable with a min as a condition (e.g. c = a - b with min 1).',
    '  Formulas use + - * / ( ) and min() max() abs() round(); names are the variables. Plain-text fields (terms, shape values, tiles, the [Blank] statement, number line labels) hold the placeholders as they are, e.g. {{a + d}}.',
    '- variables: one entry per variable: random ones with a whole-number min and max that keep the question at the same level as the pasted one (and formula null); computed ones with their formula.',
    '- example: the value of each random variable that gives back exactly the pasted question.',
    'Text fields (question, hint, solution, options, cards, answers) are shown with KaTeX: put words inside \\text{...} and maths as LaTeX, e.g. \\text{What is } {{a}} \\times {{b}}\\text{?}',
    'Put anything that is not a question of this type under skipped, with the reason.',
  ].join('\n');
};

const strip = (s: string | null | undefined) => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
/** Every number written in a text, in order (placeholders left out). */
const numbersOf = (s: string | null | undefined) =>
  [...strip(s).replace(/\{\{[^}]*\}\}/g, ' ').matchAll(/(?<![A-Za-z_\\])\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(',', '.')));

const fieldsOf = (q: ExerciseTexts) => [
  { label: 'question', text: q.question, answer: false },
  { label: 'question body', text: q.questionBody ?? '', answer: false },
  ...q.groups.flatMap((g, gi) => g.options.map((o, oi) => ({ label: q.groups.length > 1 ? `item ${gi + 1}.${oi + 1}` : `option ${oi + 1}`, text: o.option, answer: true }))),
  { label: 'hint', text: q.hint, answer: true },
  { label: 'solution', text: q.solution, answer: true },
];

export interface TemplateItem {
  question: ImportQuestion;
  variables: TemplateVariable[];
  /** What blocks saving it as a Template. */
  problems: string[];
  /** Saved fine, but worth a look (shown to the admin). */
  warnings: string[];
  /** Number of different questions students can get. */
  possible?: number;
}

const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

export function variablesOf(raw: Array<Record<string, any>>): TemplateVariable[] {
  return (raw ?? [])
    .filter((v) => typeof v?.name === 'string' && v.name.trim())
    .map((v) => {
      const formula = typeof v.formula === 'string' && v.formula.trim() ? v.formula.trim() : null;
      return { name: v.name.trim(), min: int(v.min), max: int(v.max), formula };
    });
}

/** Checks one template Claude wrote for a pasted question (see the top of this file). */
export function checkTemplateDraft(type: number, draft: TemplateDraft): TemplateItem {
  const pasted = toQuestion(type, draft.regular ?? {});
  const question = toQuestion(type, draft.template ?? {});
  const variables = variablesOf(draft.variables);
  const problems = importProblems(type, question);
  const warnings: string[] = [];
  const check = checkExercise(question, 'template', variables);
  problems.push(...check.problems.filter((p) => !problems.includes(p)));
  warnings.push(...check.warnings);
  if (problems.length) return { question, variables, problems, warnings };
  if (check.possible != null && check.possible < 3) problems.push(`Only ${check.possible} different question${check.possible === 1 ? '' : 's'} fit these ranges: widen them.`);

  // Filled with the pasted values, it must give back the pasted question and answers.
  const picked = Object.fromEntries((draft.example ?? []).map((e) => [String(e.name).trim(), Number(e.value)]));
  const back = fixedValues(question, variables, picked);
  if (!back) {
    problems.push('The example values do not fit the ranges and conditions of the variables.');
    return { question, variables, problems, warnings };
  }
  const want = fieldsOf(pasted);
  const got = fieldsOf(back.texts);
  for (const [i, f] of want.entries()) {
    const a = numbersOf(f.text).join(', ');
    const b = numbersOf(got[i]?.text).join(', ');
    if (a === b) continue;
    // The hint and solution may word a number differently ("seven times"); the question and answers may not.
    if (f.label === 'hint' || f.label === 'solution') continue;
    problems.push(`With the pasted values the ${f.label} gives ${b || 'no number'} instead of ${a || 'no number'}: its formulas are wrong.`);
  }
  if (want.length !== got.length) problems.push('The template does not have the same answers as the pasted question.');

  // A number of the pasted question's results left written out stays the same for every student.
  const derived = new Set<number>();
  for (const f of fieldsOf(question)) for (const p of placeholdersIn(f.text)) if (p.names.length) {
    numbersOf(fillOne(p.whole, back.values)).forEach((n) => derived.add(n));
  }
  // Numbers written out in the answers, hint and solution that the question does not show either: fine
  // when they are part of the task (the 3 of "times 3"), wrong when they are a step of the pasted sum.
  const shown = new Set(numbersOf(`${question.question} ${question.questionBody ?? ''}`));
  for (const f of fieldsOf(question).filter((x) => x.answer)) {
    const nums = numbersOf(f.text).filter((n) => n > 2);
    const fixed = [...new Set(nums.filter((n) => derived.has(n)))];
    if (fixed.length) {
      problems.push(`The ${f.label} has ${fixed.join(', ')} written out: write it as a {{formula}} of the variables, or it stays the same for every student.`);
      continue;
    }
    const other = [...new Set(nums.filter((n) => !shown.has(n)))];
    if (other.length) warnings.push(`The ${f.label} has ${other.join(', ')} written as a fixed number: check it is right for every student's numbers.`);
  }
  return { question, variables, problems, warnings, possible: check.possible };
}

/** The value a placeholder like {{a * b}} takes, as text. */
function fillOne(whole: string, values: Record<string, number>): string {
  try {
    return String(calc(whole.slice(2, -2), values));
  } catch {
    return '';
  }
}

/** What to tell Claude when it tries again: the problems of each exercise. */
export const retryNote = (items: TemplateItem[]) =>
  items.map((it, i) => (needsRetry(it) ? `Exercise ${i + 1}:\n- ${[...it.problems, ...it.warnings].join('\n- ')}` : '')).filter(Boolean).join('\n\n');

/** Worth one more try with Claude: anything that blocks saving or a fixed number that may be wrong. */
export const needsRetry = (it: TemplateItem) => it.problems.length > 0 || it.warnings.some((w) => /fixed number/.test(w));
/** Fewer is better: problems first, then warnings. */
export const badness = (it: TemplateItem) => it.problems.length * 100 + it.warnings.length;
