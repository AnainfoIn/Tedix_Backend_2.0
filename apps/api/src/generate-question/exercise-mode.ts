import { detectTemplates, DetectType } from './detect';
import { compile, generate, identifiersOf, placeholdersIn, QuestionTemplate, render, solve, TemplateError, TemplateGroup, TemplateVariable, Variant } from './template';

/**
 * Regular and Template exercises: ONE set of rules for the admin editor (it imports this file), every
 * server save path, and serving (lesson flow, Challenge, AHA, admin preview).
 *
 *  - Regular  (`questionbank_type = 'regular'`): served exactly as saved. No placeholder may be left.
 *    Variable rows may stay in the database (switching back restores them) but are never used.
 *  - Template (`questionbank_type = 'template'`): at least one variable and a valid template. Every new
 *    attempt draws new values and fills every {{placeholder}}, answers included.
 *
 * LaTeX is untouched: `{{2}}` (numbers only) is LaTeX grouping, and a value filled in as a LaTeX
 * argument keeps its own braces (template.ts, `fill`).
 */
export type ExerciseMode = 'regular' | 'template';

/** Legacy question types that cannot be templates: Number Line positions are whole numbers (sequence_number). */
export const REGULAR_ONLY_TYPES = [13];
export const canBeTemplate = (questionType: number) => !REGULAR_ONLY_TYPES.includes(Number(questionType));
/** Why a type cannot be a template, for the editor and the save error. */
export const REGULAR_ONLY_REASON = 'Number Line can only be Regular: its point positions are whole numbers that cannot change.';

/** The one serving rule: generate only for a Template with variables; everything else is served as saved. */
export const usesTemplate = (questionbankType: string | null | undefined, variables: TemplateVariable[] | null | undefined) =>
  questionbankType === 'template' && (variables?.length ?? 0) > 0;

export const modeOf = (questionbankType: string | null | undefined): ExerciseMode => (questionbankType === 'template' ? 'template' : 'regular');

/** What an exercise holds, in the shape the editor and the templates share. */
export interface ExerciseTexts {
  questionType: number;
  question: string;
  questionBody: string | null;
  hint: string;
  solution: string;
  groups: TemplateGroup[];
}

/** Every text field of an exercise with the name the admin sees. */
export function textFields(c: ExerciseTexts): Array<{ label: string; text: string }> {
  const out = [
    { label: 'Question', text: c.question ?? '' },
    { label: 'Question body', text: c.questionBody ?? '' },
    { label: 'Hint', text: c.hint ?? '' },
    { label: 'Solution', text: c.solution ?? '' },
  ];
  const many = (c.groups ?? []).length > 1;
  (c.groups ?? []).forEach((g, i) => (g.options ?? []).forEach((o, j) => out.push({ label: `Answer ${j + 1}${many ? ` in group ${i + 1}` : ''}`, text: o.option ?? '' })));
  return out;
}

/** Variables a template really uses: named in a placeholder, needed by a used formula, or a condition (a formula with min / max). */
export function usedVariables(c: ExerciseTexts, variables: TemplateVariable[]): Set<string> {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const used = new Set<string>();
  const visit = (name: string) => {
    if (used.has(name) || !byName.has(name)) return;
    used.add(name);
    for (const n of identifiersOf(byName.get(name)!.formula ?? '')) visit(n);
  };
  for (const f of textFields(c)) for (const p of placeholdersIn(f.text)) p.names.forEach(visit);
  for (const v of variables) if (v.formula && (v.min != null || v.max != null)) visit(v.name);
  return used;
}

export interface ModeCheck {
  /** Save is refused while there are problems. */
  problems: string[];
  /** Shown, but the exercise can be saved. */
  warnings: string[];
  /** Templates: how many different questions the ranges allow (counted up to 50). */
  possible?: number;
}

const GRADED_BY_OPTIONS = (questionType: number) => ![9].includes(questionType);

/** The checks of one exercise for its mode. Same messages in the editor and on the server. */
/**
 * Checks an exercise for its mode. `quick` (the exercise list's tags) only asks whether a Template can make a
 * question: the same problems, without the "only N questions" warning and the `possible` count.
 */
export function checkExercise(c: ExerciseTexts, mode: ExerciseMode, variables: TemplateVariable[] = [], opts: { quick?: boolean } = {}): ModeCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  const names = new Set(variables.map((v) => v.name));
  if (mode === 'regular') {
    for (const f of textFields(c)) {
      for (const p of placeholdersIn(f.text)) {
        const isVariable = p.names.some((n) => names.has(n));
        // A {{x}} right after \frac, ^ or _ that names no variable is LaTeX grouping: leave it.
        if (!isVariable && p.latexArgument) continue;
        problems.push(`${f.label}: replace ${p.whole} with a fixed value. A Regular exercise is shown exactly as saved.`);
      }
    }
    return { problems, warnings };
  }

  if (!canBeTemplate(c.questionType)) return { problems: [REGULAR_ONLY_REASON], warnings };
  if (!variables.length) problems.push('Add at least one variable: a Template draws new values for its variables.');
  const seen = new Set<string>();
  for (const v of variables) {
    const key = String(v.name ?? '').trim().toLowerCase();
    if (key && seen.has(key)) problems.push(`Variable ${v.name} is listed twice`);
    seen.add(key);
  }
  if (!variables.length) return { problems, warnings };
  const template: QuestionTemplate = { ...c, questionBody: c.questionBody ?? null, variables };
  try {
    compile(template, true);
  } catch (e) {
    if (!(e instanceof TemplateError)) throw e;
    problems.push(...e.problems.filter((p) => !problems.includes(p)));
  }
  const used = usedVariables(c, variables);
  for (const v of variables) if (v.name && !used.has(v.name)) problems.push(`Variable ${v.name} is not used in any {{placeholder}} or formula: use it or remove it.`);
  if (GRADED_BY_OPTIONS(c.questionType)) {
    const asked = [c.question, c.questionBody ?? ''].some((t) => placeholdersIn(t).length > 0);
    const answers = (c.groups ?? []).some((g) => (g.options ?? []).some((o) => placeholdersIn(o.option).length > 0));
    if (asked && !answers) warnings.push('The question changes but no answer uses a {{placeholder}}: the answer would stay the same. Check the answers.');
  }
  if (problems.length) return { problems, warnings };
  const r = generate(template, { count: 50, seed: 1, strict: false, distinct: true, ...(opts.quick ? { stopAfter: 1 } : {}) });
  if (!r.variants.length) problems.push('No values fit these ranges and conditions. Widen the ranges or relax the conditions.');
  if (opts.quick) return { problems, warnings };
  else if (r.variants.length < 3) warnings.push(`Only ${r.variants.length} different question${r.variants.length === 1 ? '' : 's'} fit these ranges and conditions.`);
  return { problems, warnings, possible: r.variants.length };
}

/** Sample questions for the editor's preview (the same generator the students get). */
export function samplesOf(c: ExerciseTexts, variables: TemplateVariable[], count = 3, seed = 1): Variant[] {
  try {
    return generate({ ...c, questionBody: c.questionBody ?? null, variables, shuffleOptions: c.questionType === 2 }, { count, seed, strict: false, distinct: true }).variants;
  } catch {
    return [];
  }
}

/**
 * Template -> Regular: the exercise with every placeholder replaced by the values given for the random
 * variables (formulas computed). Null when the values do not fit the ranges and conditions.
 */
export function fixedValues(c: ExerciseTexts, variables: TemplateVariable[], picked: Record<string, number>): { values: Record<string, number>; texts: ExerciseTexts } | null {
  const template: QuestionTemplate = { ...c, questionBody: c.questionBody ?? null, variables };
  const compiled = compile(template, false);
  for (const v of compiled.random) {
    const x = picked[v.name];
    if (!Number.isFinite(x)) return null;
    if (v.min != null && x < v.min) return null;
    if (v.max != null && x > v.max) return null;
  }
  const values = solve(compiled, Object.fromEntries(compiled.random.map((v) => [v.name, picked[v.name]])));
  if (!values) return null;
  const r = render(template, values, undefined, compiled);
  return {
    values,
    texts: {
      questionType: c.questionType,
      question: r.question,
      questionBody: r.questionBody,
      hint: r.hint,
      solution: r.solution,
      groups: c.groups.map((g, gi) => ({ ...g, options: g.options.map((o, oi) => ({ ...o, option: r.groups[gi]?.options[oi]?.option ?? o.option })) })),
    },
  };
}

const plain = (s: string | null | undefined) =>
  String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\\text\{([^}]*)\}/g, '$1').replace(/\s+/g, ' ').trim();

/**
 * Regular -> Template: a proposed template when the exercise is plain arithmetic the detector reads
 * (Single Choice, Fill in the Blank, Number Pattern). Nothing is guessed for anything else.
 */
export function proposeTemplate(c: ExerciseTexts): { template: QuestionTemplate; pattern: string } | { reason: string } {
  let example = '';
  let type: DetectType;
  const opts = (c.groups ?? []).flatMap((g) => g.options ?? []);
  if (c.questionType === 2) {
    type = 'single_choice';
    const correct = opts.find((o) => o.isCorrect);
    if (!correct) return { reason: 'Mark the correct option first.' };
    const q = plain(c.question).trim();
    const answer = plain(correct.option);
    example = q.includes('=')
      ? q.includes('?') ? q.replace('?', answer) : `${q.replace(/=\s*$/, '')} = ${answer}`
      : `${q.replace(/[?:]\s*$/, '').trim()} = ${answer}`;
  } else if (c.questionType === 3 || c.questionType === 5) {
    type = 'fill_in_the_blank';
    let k = 0;
    example = plain(c.questionBody).replace(/\[Blank\]/g, () => {
      k++;
      return plain(opts.find((o) => o.sequenceNumber === k)?.option ?? '?');
    });
  } else if (c.questionType === 10) {
    type = 'number_pattern';
    example = [...opts].sort((a, b) => (a.sequenceNumber ?? 0) - (b.sequenceNumber ?? 0)).map((o) => plain(o.option)).join(', ');
  } else {
    return { reason: 'This type cannot be detected: add variables and use {{placeholders}} for the values that should change.' };
  }
  try {
    const r = detectTemplates([example], { type });
    const d = r.templates[0];
    if (!d || r.skipped.length) return { reason: `This question cannot be detected (${r.skipped[0]?.problem ?? 'not plain arithmetic'}): add variables yourself.` };
    return { template: d.template, pattern: d.pattern };
  } catch (e) {
    return { reason: `This question cannot be detected (${(e as Error).message}): add variables yourself.` };
  }
}

/** A translation must use the same placeholders as the original text (values are filled the same in every language). */
export function samePlaceholders(original: string | null | undefined, translation: string | null | undefined): boolean {
  const key = (t: string | null | undefined) => placeholdersIn(t).map((p) => p.inner.replace(/\s+/g, '')).sort().join('|');
  return key(original) === key(translation);
}
