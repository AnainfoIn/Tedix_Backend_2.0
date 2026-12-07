import { createHmac } from 'crypto';
import { ExerciseContent, kindOf } from './exercise-content';
import { AnswerShapeError, StepProgress } from './grading';

/**
 * The option keys the app sees. Inside the server an option is `g<group>o<option>` in the order the
 * admin entered it, which would give answers away (the two cards of a Tap and Pair share a group, an
 * MCQ's first option is often the correct one). The app gets opaque keys instead: an HMAC of the
 * internal key with the server secret, the exercise and the session item's seed. The same session
 * item always gets the same keys (resume, history), another session gets other keys, and without the
 * secret they cannot be worked back. Answers are translated to internal keys before grading; correct
 * answers, final answers and step progress are translated back before they leave the server.
 */
export class OptionKeys {
  private readonly toPublic = new Map<string, string>();
  private readonly toInternal = new Map<string, string>();

  constructor(
    private readonly content: ExerciseContent,
    secret: string,
    seed: number,
  ) {
    for (const g of content.groups) {
      for (const o of g.options) {
        let key = 'k' + createHmac('sha256', secret).update(`lesson-option:${content.exerciseId}:${seed}:${o.key}`).digest('base64url').slice(0, 11);
        while (this.toInternal.has(key)) key += 'x'; // never in practice (66 bits), but keys must stay unique
        this.toPublic.set(o.key, key);
        this.toInternal.set(key, o.key);
      }
    }
  }

  /** The app's key of an internal option key. */
  pub(internal: string): string {
    return this.toPublic.get(internal) ?? internal;
  }

  /** The internal key of a key the app sent; an unknown key (also an internal one) is refused. */
  private int(given: unknown): unknown {
    if (typeof given !== 'string') return given; // wrong types are reported by the answer schema
    const internal = this.toInternal.get(given.trim());
    if (!internal) throw new AnswerShapeError(`Unknown option ${given}`);
    return internal;
  }

  /** The app's answer with internal keys, field by field per exercise kind. Values (typed numbers) are left as they are. */
  answerIn(answer: unknown): unknown {
    if (!answer || typeof answer !== 'object') return answer;
    const a = answer as Record<string, any>;
    const list = (v: unknown, map: (x: any) => unknown) => (Array.isArray(v) ? v.map(map) : v);
    switch (kindOf(this.content.questionType)) {
      case 'choice':
        return { ...a, optionKeys: list(a.optionKeys, (k) => this.int(k)) };
      case 'blanks':
        return { ...a, blanks: list(a.blanks, (k) => (k == null ? k : this.int(k))) };
      case 'match':
        return { ...a, pairs: list(a.pairs, (p) => (p && typeof p === 'object' ? { ...p, left: this.int(p.left), right: this.int(p.right) } : p)) };
      case 'pairs':
        return { ...a, pair: list(a.pair, (k) => this.int(k)) };
      case 'mistake':
        return { ...a, optionKey: this.int(a.optionKey) };
      case 'numberLine':
        return { ...a, points: list(a.points, (p) => (p && typeof p === 'object' ? { ...p, key: this.int(p.key) } : p)) };
      default:
        return answer;
    }
  }

  /**
   * An answer the server built or stored (correct answer, final answer) with the app's keys. Tap and
   * Pair's stored progress (matched groups) becomes the matched card pairs, as in its correct answer.
   */
  answerOut(value: unknown): unknown {
    const kind = kindOf(this.content.questionType);
    if (value == null || kind === 'value' || kind === 'memory') return value ?? null;
    if (kind === 'pairs' && typeof value === 'object' && Array.isArray((value as { matched?: unknown }).matched)) {
      return { pairs: this.pairsOf((value as { matched: string[] }).matched) };
    }
    const walk = (v: unknown): unknown => {
      if (typeof v === 'string') return this.toPublic.get(v) ?? v;
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    return walk(value);
  }

  /** Steps already right (Tap and Pair, Find the Mistake), with the app's keys. */
  steps(progress: StepProgress | null): { matchedPairs?: string[][]; targetFound?: string } | null {
    if (!progress) return null;
    return {
      matchedPairs: progress.matched ? this.pairsOf(progress.matched) : undefined,
      targetFound: progress.targetFound ? this.pub(progress.targetFound) : undefined,
    };
  }

  /** The cards of each matched Tap and Pair group. */
  private pairsOf(groupKeys: string[]): string[][] {
    return groupKeys.map((gk) => (this.content.groups.find((g) => g.key === gk)?.options ?? []).map((o) => this.pub(o.key)));
  }
}
