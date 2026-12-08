import { detectTemplates } from './detect';
import { ExerciseMode } from './exercise-mode';

/** Admin exercise types (the "Add exercise" cards) that can be read from pasted arithmetic as a Template. */
export const TEMPLATE_FROM_EXAMPLES: Record<number, 'single_choice' | 'fill_in_the_blank' | 'number_pattern'> = { 2: 'single_choice', 7: 'fill_in_the_blank', 10: 'number_pattern' };
/** Admin types that can be a Template only by defining variables in the editor. */
export const TEMPLATE_IN_EDITOR = [1, 3, 4, 6, 8, 11, 12];
/** Admin types that are always Regular (Number Line positions cannot change). */
export const REGULAR_ONLY = [5];

export type LineKind = 'number_pattern' | 'arithmetic' | 'choice' | 'multiple_choice' | 'true_false' | 'word';

export interface Suggestion {
  /** Admin exercise type (1 to 12). */
  type: number;
  mode: ExerciseMode;
  reason: string;
}
export interface LineAnalysis {
  line: number;
  text: string;
  kind: LineKind;
  /** Best first. */
  suggestions: Suggestion[];
}
export interface PasteAnalysis {
  lines: LineAnalysis[];
  /** The suggestion most lines share, to offer as one click. */
  overall: (Suggestion & { lines: number }) | null;
}

const PATTERN = /^\s*-?\d+(?:[.,]\d+)?(?:\s*[,;]\s*(?:-?\d+(?:[.,]\d+)?|\?|_+|…)){2,}\s*$/;
const OPTIONS = /(?:^|\s)\(?[a-dA-D][).]\s+\S/;

function isArithmetic(line: string): boolean {
  try {
    const r = detectTemplates([line], { type: 'fill_in_the_blank' });
    return r.templates.length > 0 && !r.skipped.length;
  } catch {
    return false;
  }
}

/** Reads each pasted line and suggests exercise types with Regular or Template. Nothing is saved or sent to Claude. */
export function analysePaste(lines: string[]): PasteAnalysis {
  const out: LineAnalysis[] = lines.map((text, i) => {
    const line = i + 1;
    if (PATTERN.test(text)) {
      return { line, text, kind: 'number_pattern', suggestions: [{ type: 10, mode: 'template', reason: 'A number sequence: new terms each time.' }, { type: 10, mode: 'regular', reason: 'The same sequence every time.' }] };
    }
    if (isArithmetic(text)) {
      return {
        line,
        text,
        kind: 'arithmetic',
        suggestions: [
          { type: 7, mode: 'template', reason: 'Plain arithmetic: new numbers each time, the answer is dragged into the blank.' },
          { type: 2, mode: 'template', reason: 'Plain arithmetic: new numbers each time, the answer is picked from options.' },
          { type: 7, mode: 'regular', reason: 'The same numbers every time.' },
        ],
      };
    }
    if (/\b(true or false|adev[ăa]rat sau fals|true\s*\/\s*false|answer:\s*(true|false))\b/i.test(text)) {
      return { line, text, kind: 'true_false', suggestions: [{ type: 2, mode: 'regular', reason: 'A True / False statement.' }] };
    }
    if (OPTIONS.test(text)) {
      const many = /\banswers?\s*:\s*[a-dA-D]\s*(?:,|and|și|si)\s*[a-dA-D]\b/i.test(text);
      return many
        ? { line, text, kind: 'multiple_choice', suggestions: [{ type: 3, mode: 'regular', reason: 'Options with more than one correct answer.' }] }
        : { line, text, kind: 'choice', suggestions: [{ type: 2, mode: 'regular', reason: 'Written options with one correct answer.' }] };
    }
    return {
      line,
      text,
      kind: 'word',
      suggestions: [
        { type: 2, mode: 'regular', reason: 'A word question: students see it exactly as written.' },
        { type: 7, mode: 'regular', reason: 'A word question with the answer in a blank.' },
      ],
    };
  });
  const counts = new Map<string, Suggestion & { lines: number }>();
  for (const l of out) {
    const s = l.suggestions[0];
    const key = `${s.type}:${s.mode}`;
    const c = counts.get(key) ?? { ...s, lines: 0 };
    c.lines++;
    counts.set(key, c);
  }
  const overall = [...counts.values()].sort((a, b) => b.lines - a.lines)[0] ?? null;
  return { lines: out, overall };
}
