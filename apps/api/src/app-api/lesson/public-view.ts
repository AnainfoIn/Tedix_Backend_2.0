import { rng } from '../../generate-question/template';
import { EXERCISE_TYPES, ExerciseContent, kindOf } from './exercise-content';
import { blankCount, matchSides, orderedOptions, plainText } from './grading';
import { OptionKeys } from './option-keys';

/** Image links by content_images id, signed when the response is built (null: the image is missing). */
export type ImageLinks = Map<number, string | null>;

/** Replaces each image key in a text with the link, in the format the app already reads (Rails): _IMAGEURL_<url>_IMAGEURL_ */
export function withImages(text: string | null, c: ExerciseContent, links: ImageLinks): string | null {
  if (text == null) return null;
  let out = text;
  for (const img of c.images) {
    const url = links.get(img.contentImageId);
    if (url && img.keyName) out = out.split(img.keyName).join(`_IMAGEURL_${url}_IMAGEURL_`);
  }
  return out;
}

/** The same order for the same seed: a resumed session shows its exercises exactly as before. */
function shuffled<T>(items: T[], seed: number): T[] {
  const random = rng(seed);
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** The whole numbers a Number Line runs between: 0 to at least 10, one past the furthest point on either side. */
function lineRange(positions: Array<number | null>): { min: number; max: number } {
  const at = positions.filter((p): p is number => p != null);
  return { min: Math.min(0, ...at.map((p) => (p < 0 ? p - 1 : 0))), max: Math.max(10, ...at.map((p) => p + 1)) };
}

/**
 * What the app may see of an exercise: the question and what to choose from, never which option is
 * correct, a blank's tile, a pair or a hidden value. Hint and solution are not
 * here either: they come from the Hint and Solution actions. Option keys are the opaque ones of
 * `keys` (option-keys.ts), never the internal g<group>o<option>.
 * The one exception, on purpose: a Number Line sends where its points are. It is the value the student reads, but the app
 * cannot draw the markers without it (answers are still checked here).
 */
export function toPublic(c: ExerciseContent, seed: number, links: ImageLinks, keys: OptionKeys) {
  const kind = kindOf(c.questionType)!;
  const text = (s: string | null) => withImages(s, c, links);
  const item = (o: { key: string; text: string }) => ({ key: keys.pub(o.key), text: text(o.text) });
  const options = c.groups.flatMap((g) => g.options);
  const base = {
    exerciseId: c.exerciseId,
    type: { code: c.questionType, name: EXERCISE_TYPES[c.questionType].name, kind },
    question: text(c.question),
  };
  switch (kind) {
    case 'choice': {
      const correct = options.filter((o) => o.isCorrect).length;
      const list = c.shuffleOptions ? shuffled(options, seed) : options;
      return { ...base, instruction: text(c.questionBody), selectMode: correct > 1 ? 'multiple' : 'single', options: list.map(item) };
    }
    case 'blanks': {
      const parts = String(c.questionBody ?? '').split(/(\[Blank\])/);
      let b = 0;
      const statement = parts.filter((p) => p !== '').map((p) => (p === '[Blank]' ? { blank: ++b } : { text: text(p) }));
      // One tile per distinct text: identical tiles of different answer sets are interchangeable.
      const seen = new Set<string>();
      const tiles = options.filter((o) => {
        const t = plainText(o.text).toLowerCase();
        if (seen.has(t)) return false;
        seen.add(t);
        return true;
      });
      return { ...base, statement, blankCount: blankCount(c), tiles: shuffled(tiles, seed).map(item) };
    }
    case 'match': {
      const { left, right } = matchSides(c);
      return { ...base, instruction: text(c.questionBody), left: left.map(item), right: shuffled(right, seed).map(item) };
    }
    case 'pairs':
      return { ...base, instruction: text(c.questionBody), cards: shuffled(options, seed).map(item), pairCount: c.groups.length };
    case 'mistake':
      return {
        ...base,
        parts: orderedOptions(c.groups[0]?.options ?? []).map(item),
        followUp: { question: text(c.questionBody), answers: (c.groups[1]?.options ?? []).map(item) },
      };
    case 'memory':
      return { ...base, front: text(c.question) };
    case 'value': {
      const cell = (o: (typeof options)[number]) => ({ key: keys.pub(o.key), value: o.isCorrect ? null : text(o.text), hidden: o.isCorrect });
      if (c.questionType === 11) {
        return { ...base, instruction: text(c.questionBody), shapes: c.groups.map((g) => ({ key: g.key, shapeType: g.shapeType, values: orderedOptions(g.options).map(cell) })) };
      }
      if (c.questionType === 12) {
        return {
          ...base,
          instruction: text(c.questionBody),
          rows: c.groups.map((g) => {
            const [input, output] = orderedOptions(g.options);
            return { key: g.key, input: input ? cell(input) : null, output: output ? cell(output) : null };
          }),
        };
      }
      return { ...base, instruction: text(c.questionBody), terms: orderedOptions(options).map(cell) };
    }
    case 'numberLine':
      return {
        ...base,
        instruction: text(c.questionBody),
        line: lineRange(options.map((o) => o.sequenceNumber)),
        points: options.map((o) => ({ key: keys.pub(o.key), label: text(o.text), position: o.sequenceNumber })),
      };
  }
}

export type PublicExercise = ReturnType<typeof toPublic>;
