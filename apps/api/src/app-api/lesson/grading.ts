import { z } from 'zod';
import { ContentGroup, ContentOption, ExerciseContent, ExerciseKind, kindOf } from './exercise-content';

/**
 * Backend grading: the only place that decides whether an answer is right. Pure functions over the
 * frozen content, so the same answer always gets the same result, also after an admin edit.
 */

const key = z.string().trim().min(1, 'Choose an answer').max(16);
const value = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().min(1, 'Type an answer').max(64));

/**
 * What the app sends in `answer`, per exercise kind. Grading reads internal keys (g<group>o<option>);
 * the app sends the opaque keys of `content`, translated before grading (option-keys.ts).
 */
export const ANSWER_SCHEMAS = {
  choice: z.object({ optionKeys: z.array(key).min(1, 'Choose an answer').max(20) }).meta({ description: 'MCQ, Challenge, True/False, Multiple Choice: the chosen option keys', example: { optionKeys: ['kR4tVb8QmZ2'] } }),
  blanks: z.object({ blanks: z.array(key.nullable()).min(1).max(20) }).meta({ description: 'Fill in the Blank, Sequence: one tile key per blank, in blank order', example: { blanks: ['kP0aW7sLx3N', 'kD9eT2yHq5C'] } }),
  match: z.object({ pairs: z.array(z.object({ left: key, right: key })).min(1).max(20) }).meta({ description: 'Match the Column: every left item with the right item chosen for it', example: { pairs: [{ left: 'kM1nB6vC8xZ', right: 'kF5gH3jK7lQ' }] } }),
  pairs: z.object({ pair: z.tuple([key, key]) }).meta({ description: 'Tap and Pair: the two cards just tapped (one step)', example: { pair: ['kW2eR9tY4uI', 'kO6pA1sD3fG'] } }),
  mistake: z.object({ step: z.enum(['target', 'reason']), optionKey: key }).meta({ description: 'Find the Mistake: step 1 the wrong part, step 2 the answer to the follow-up question', example: { step: 'target', optionKey: 'kJ8kL2zX5cV' } }),
  value: z.object({ value }).meta({ description: 'Number Pattern, Shape Pattern, Rule Discovery: the missing value as typed', example: { value: '12' } }),
  numberLine: z.object({ points: z.array(z.object({ key, value })).min(1).max(20) }).meta({ description: 'Number Line: the value read for each point', example: { points: [{ key: 'kN4mQ7wE1rT', value: '-3' }] } }),
} as const;

export type Outcome = 'correct' | 'wrong' | 'step_correct';
/** Multi-step progress kept on the session item (Tap and Pair, Find the Mistake). */
export interface StepProgress {
  matched?: string[];
  targetFound?: string | null;
}
export interface GradeResult {
  outcome: Outcome;
  progress: StepProgress | null;
  /** What is stored as the item's answer: the submission, or for steps everything chosen so far. */
  answer: unknown;
}

export class AnswerShapeError extends Error {
  constructor(message: string, readonly field = 'answer') {
    super(message);
  }
}

// ---------- comparing values ----------

export function plainText(s: string | null | undefined): string {
  return String(s ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** "2,5", " 2.50 " and "2.5" are equal; "−3" (unicode minus) equals "-3". Null when not a number. */
export function toNumber(s: string): number | null {
  const t = plainText(s).replace(/\s/g, '').replace(/[−–]/g, '-').replace(',', '.');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return Number(t);
}

/** Numbers compare as numbers (to 1e-9), anything else as text, ignoring case, tags and extra spaces. */
export function sameValue(given: string, expected: string): boolean {
  const a = toNumber(given);
  const b = toNumber(expected);
  if (a != null && b != null) return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
  return plainText(given).toLowerCase() === plainText(expected).toLowerCase();
}

// ---------- helpers over the content ----------

const allOptions = (c: ExerciseContent) => c.groups.flatMap((g) => g.options);
export const blankCount = (c: ExerciseContent) => (String(c.questionBody ?? '').match(/\[Blank\]/g) ?? []).length;
const byKey = (c: ExerciseContent, k: string) => allOptions(c).find((o) => o.key === k);
const groupOf = (c: ExerciseContent, k: string) => c.groups.find((g) => g.options.some((o) => o.key === k));
const hiddenOption = (c: ExerciseContent) => allOptions(c).find((o) => o.isCorrect) ?? null;
const ordered = (opts: ContentOption[]) =>
  [...opts].sort((a, b) => (a.sequenceNumber ?? Number.MAX_SAFE_INTEGER) - (b.sequenceNumber ?? Number.MAX_SAFE_INTEGER) || opts.indexOf(a) - opts.indexOf(b));

/** Match the Column rows: two groups (left, right) matched by sequence number, or one group split in half. */
export function matchSides(c: ExerciseContent): { left: Array<ContentOption & { row: number }>; right: Array<ContentOption & { row: number }> } {
  if (c.groups.length >= 2) {
    const side = (g: ContentGroup) => g.options.map((o, i) => ({ ...o, row: o.sequenceNumber ?? i + 1 }));
    return { left: side(c.groups[0]), right: side(c.groups[1]) };
  }
  const all = c.groups[0]?.options ?? [];
  const half = Math.ceil(all.length / 2);
  return {
    left: all.slice(0, half).map((o, i) => ({ ...o, row: o.sequenceNumber ?? i + 1 })),
    right: all.slice(half).map((o, i) => ({ ...o, row: (o.sequenceNumber ?? half + i + 1) - half })),
  };
}

/** Each blank's correct tile, per answer set (group): a set counts only when it fills every blank. */
export function blankSets(c: ExerciseContent): ContentOption[][] {
  const n = blankCount(c);
  return c.groups
    .map((g) => Array.from({ length: n }, (_, b) => g.options.find((o) => o.sequenceNumber === b + 1)))
    .filter((set): set is ContentOption[] => set.every(Boolean));
}

// ---------- grading ----------

export function parseAnswer(c: ExerciseContent, answer: unknown) {
  const kind = kindOf(c.questionType);
  if (!kind || kind === 'memory') throw new AnswerShapeError('This exercise has no answer to check');
  const r = ANSWER_SCHEMAS[kind].safeParse(answer ?? {});
  if (!r.success) throw new AnswerShapeError(r.error.issues[0]?.message ?? 'The answer is not in the expected form');
  return { kind, answer: r.data as any };
}

export function grade(c: ExerciseContent, raw: unknown, progress: StepProgress | null): GradeResult {
  const { kind, answer } = parseAnswer(c, raw);
  const known = (k: string) => {
    if (!byKey(c, k)) throw new AnswerShapeError(`Unknown option ${k}`);
  };
  const result = (correct: boolean): GradeResult => ({ outcome: correct ? 'correct' : 'wrong', progress, answer });

  switch (kind as ExerciseKind) {
    case 'choice': {
      const chosen = new Set<string>(answer.optionKeys);
      chosen.forEach(known);
      const correct = new Set(allOptions(c).filter((o) => o.isCorrect).map((o) => o.key));
      return result(chosen.size === correct.size && [...chosen].every((k) => correct.has(k)));
    }
    case 'blanks': {
      const n = blankCount(c);
      if (answer.blanks.length !== n) throw new AnswerShapeError(`Fill all ${n} blanks`);
      answer.blanks.forEach((k: string | null) => k && known(k));
      const texts = answer.blanks.map((k: string | null) => (k ? plainText(byKey(c, k)!.text).toLowerCase() : null));
      const ok = blankSets(c).some((set) => set.every((o, b) => texts[b] != null && plainText(o.text).toLowerCase() === texts[b]));
      return result(ok);
    }
    case 'match': {
      const { left, right } = matchSides(c);
      const seenLeft = new Set<string>();
      for (const p of answer.pairs) {
        if (!left.some((o) => o.key === p.left)) throw new AnswerShapeError(`${p.left} is not a left item`);
        if (!right.some((o) => o.key === p.right)) throw new AnswerShapeError(`${p.right} is not a right item`);
        if (seenLeft.has(p.left)) throw new AnswerShapeError(`${p.left} is paired twice`);
        seenLeft.add(p.left);
      }
      if (seenLeft.size !== left.length) throw new AnswerShapeError('Pair every item on the left');
      const rowOf = (side: typeof left, k: string) => side.find((o) => o.key === k)!.row;
      return result(answer.pairs.every((p: { left: string; right: string }) => rowOf(left, p.left) === rowOf(right, p.right)));
    }
    case 'pairs': {
      const [a, b] = answer.pair as [string, string];
      known(a);
      known(b);
      if (a === b) throw new AnswerShapeError('Tap two different cards');
      const matched = new Set(progress?.matched ?? []);
      const ga = groupOf(c, a)!;
      const gb = groupOf(c, b)!;
      if (matched.has(ga.key) || matched.has(gb.key)) throw new AnswerShapeError('One of these cards is already matched');
      if (ga.key !== gb.key) return { outcome: 'wrong', progress: { matched: [...matched] }, answer };
      matched.add(ga.key);
      const next = { matched: [...matched] };
      const done = c.groups.every((g) => matched.has(g.key));
      return { outcome: done ? 'correct' : 'step_correct', progress: next, answer: { matched: next.matched } };
    }
    case 'mistake': {
      const [parts, answers] = [c.groups[0]?.options ?? [], c.groups[1]?.options ?? []];
      if (answer.step === 'target') {
        const o = parts.find((p) => p.key === answer.optionKey);
        if (!o) throw new AnswerShapeError(`${answer.optionKey} is not a part of the expression`);
        if (progress?.targetFound) throw new AnswerShapeError('The mistake was already found: answer the follow-up question');
        if (!o.isCorrect) return { outcome: 'wrong', progress, answer };
        const next = { targetFound: o.key };
        return { outcome: answers.length ? 'step_correct' : 'correct', progress: next, answer: { target: o.key } };
      }
      if (!progress?.targetFound) throw new AnswerShapeError('Find the mistake first');
      const o = answers.find((p) => p.key === answer.optionKey);
      if (!o) throw new AnswerShapeError(`${answer.optionKey} is not an answer of the follow-up question`);
      return o.isCorrect
        ? { outcome: 'correct', progress, answer: { target: progress.targetFound, reason: o.key } }
        : { outcome: 'wrong', progress, answer };
    }
    case 'value': {
      const hidden = hiddenOption(c);
      if (!hidden) throw new AnswerShapeError('This exercise has no hidden value');
      return result(sameValue(answer.value, hidden.text));
    }
    case 'numberLine': {
      const points = allOptions(c);
      const given = new Map<string, string>();
      for (const p of answer.points) {
        known(p.key);
        given.set(p.key, p.value);
      }
      if (given.size !== points.length) throw new AnswerShapeError('Give a value for every point');
      return result(points.every((o) => o.sequenceNumber != null && sameValue(given.get(o.key)!, String(o.sequenceNumber))));
    }
    default:
      throw new AnswerShapeError('This exercise has no answer to check');
  }
}

/** The correct answer in the same form the app sends answers: shown only after the exercise is closed. */
export function correctAnswerOf(c: ExerciseContent): unknown {
  switch (kindOf(c.questionType)) {
    case 'choice':
      return { optionKeys: allOptions(c).filter((o) => o.isCorrect).map((o) => o.key) };
    case 'blanks':
      return { blanks: (blankSets(c)[0] ?? []).map((o) => o.key) };
    case 'match': {
      const { left, right } = matchSides(c);
      return { pairs: left.map((l) => ({ left: l.key, right: right.find((r) => r.row === l.row)?.key ?? null })) };
    }
    case 'pairs':
      return { pairs: c.groups.map((g) => g.options.map((o) => o.key)) };
    case 'mistake':
      return { target: c.groups[0]?.options.find((o) => o.isCorrect)?.key ?? null, reason: c.groups[1]?.options.find((o) => o.isCorrect)?.key ?? null };
    case 'value':
      return { value: hiddenOption(c)?.text ?? null };
    case 'numberLine':
      return { points: allOptions(c).map((o) => ({ key: o.key, value: o.sequenceNumber == null ? null : String(o.sequenceNumber) })) };
    case 'memory':
      return { back: allOptions(c).find((o) => plainText(o.text))?.text ?? null };
    default:
      return null;
  }
}

export { ordered as orderedOptions };
