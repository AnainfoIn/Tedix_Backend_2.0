import type { ImportQuestion } from './import';
import type { TemplateVariable } from './template';

/**
 * Generate template from a pasted question of any type: the whole numbers of the question become
 * variables ({{a}}, {{b}}...) with a min and max, and every number in the answers, hint and solution
 * that follows from them becomes a formula ({{a * b}}, {{a * b - 2}}...). Used by "Generate template"
 * in Add an exercise for types that have no example reader (Memory Card, Tap & Pair...).
 */
export type Templatized = { question: ImportQuestion; variables: TemplateVariable[]; problems: string[] };

const NAMES = 'abcdefghijkmnpqrstuvwxyz'.split('');
const MAX_VARS = 4;
// A whole number not part of a word, a decimal, a {{placeholder}} or a LaTeX command.
const NUMBER = /(?<![\w.,\\])\d{1,6}(?![\w]|[.,]\d)/g;

const numbersIn = (s: string | null | undefined) => [...String(s ?? '').replace(/\{\{[^}]*\}\}/g, ' ').matchAll(NUMBER)].map((m) => Number(m[0]));

/** Range a variable takes: around its pasted value, never below 1 (0 stays 0..10). */
export function rangeOf(v: number): { min: number; max: number } {
  if (v === 0) return { min: 0, max: 10 };
  if (v <= 10) return { min: 1, max: 10 };
  const mag = 10 ** Math.floor(Math.log10(v));
  return { min: mag, max: Math.max(v * 2, mag * 10 - 1) };
}

/** Expressions of the variables, simplest first, with their value for the pasted numbers. */
function candidates(vars: Array<{ name: string; value: number }>): Array<{ expr: string; value: number }> {
  const out: Array<{ expr: string; value: number }> = vars.map((v) => ({ expr: v.name, value: v.value }));
  for (let i = 0; i < vars.length; i++) {
    for (let j = 0; j < vars.length; j++) {
      if (i === j) continue;
      const [x, y] = [vars[i], vars[j]];
      if (i < j) {
        out.push({ expr: `${x.name} + ${y.name}`, value: x.value + y.value });
        out.push({ expr: `${x.name} * ${y.name}`, value: x.value * y.value });
      }
      out.push({ expr: `${x.name} - ${y.name}`, value: x.value - y.value });
      if (y.value !== 0 && x.value % y.value === 0) out.push({ expr: `${x.name} / ${y.name}`, value: x.value / y.value });
    }
  }
  if (vars.length >= 3) {
    out.push({ expr: vars.map((v) => v.name).join(' + '), value: vars.reduce((n, v) => n + v.value, 0) });
    out.push({ expr: vars.map((v) => v.name).join(' * '), value: vars.reduce((n, v) => n * v.value, 1) });
  }
  return out;
}

export function templatize(q: ImportQuestion): Templatized {
  const asked = [...new Set([...numbersIn(q.question), ...numbersIn(q.questionBody)])].slice(0, MAX_VARS);
  if (!asked.length) return { question: q, variables: [], problems: ['The question has no number to vary: write {{a}} where a value goes in the editor.'] };
  const vars = asked.map((value, i) => ({ name: NAMES[i], value }));
  const byValue = new Map(vars.map((v) => [v.value, v.name]));
  const all = candidates(vars);

  // Numbers in the answers: first the ones a formula gives, then the others as an offset of one of them.
  const answerTexts = q.groups.flatMap((g) => g.options.map((o) => o.option));
  const found = new Map<number, string>();
  for (const n of answerTexts.flatMap(numbersIn)) {
    const c = all.find((x) => x.value === n);
    if (c) found.set(n, c.expr);
  }
  const correct = q.groups.flatMap((g) => g.options).find((o) => o.isCorrect);
  const anchor = numbersIn(correct?.option).map((n) => [n, found.get(n)] as const).find(([, e]) => e) ?? [...found.entries()].find(([, e]) => e.length > 1);
  if (anchor) {
    const [base, expr] = anchor;
    for (const n of answerTexts.flatMap(numbersIn)) {
      if (found.has(n) || Math.abs(n - base) > 20) continue;
      found.set(n, `${expr} ${n > base ? '+' : '-'} ${Math.abs(n - base)}`);
    }
  }

  const inQuestion = (s: string) => swap(s, (n) => (byValue.has(n) ? byValue.get(n)! : null));
  const inAnswer = (s: string) => swap(s, (n) => found.get(n) ?? (byValue.has(n) ? byValue.get(n)! : null));
  const question: ImportQuestion = {
    ...q,
    question: inQuestion(q.question),
    questionBody: q.questionBody == null ? null : inQuestion(q.questionBody),
    hint: inAnswer(q.hint),
    solution: inAnswer(q.solution),
    groups: q.groups.map((g) => ({ ...g, options: g.options.map((o) => ({ ...o, option: inAnswer(o.option) })) })),
  };
  const problems: string[] = [];
  if (!question.groups.some((g) => g.options.some((o) => /\{\{/.test(o.option)))) {
    problems.push('No answer follows from the numbers of the question: set the answers with {{placeholders}} in the editor.');
  }
  return { question, variables: vars.map((v) => ({ name: v.name, ...rangeOf(v.value), formula: null })), problems };
}

/** Replaces each whole number for which `to` gives an expression with {{expression}} ("{7}" in LaTeX becomes "{{a}}"). */
function swap(s: string, to: (n: number) => string | null): string {
  if (!s) return s;
  return s
    .split(/(\{\{[^}]*\}\})/)
    .map((part, i) => (i % 2 ? part : part.replace(/\{(\d{1,6})\}|(?<![\w.,\\])(\d{1,6})(?![\w]|[.,]\d)/g, (m, braced, plain) => {
      const e = to(Number(braced ?? plain));
      return e ? `{{${e}}}` : m;
    })))
    .join('');
}
