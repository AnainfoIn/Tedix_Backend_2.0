import { createHash } from 'crypto';
import { ShadowPattern } from './shadow-patterns';

/**
 * The Shadow of one student for one `key` (a challenge; later a run of a lesson): as good as random, and the same every time it is
 * asked, so nothing has to be stored before the session starts. Each candidate gets a score from the student, the key and itself; the
 * highest wins, so adding or removing another Shadow rarely changes it.
 */
export function pickShadow<T extends { id: bigint }>(candidates: T[], accountId: bigint, key: string): T | null {
  const score = (c: T) => createHash('sha256').update(`shadow-display:${accountId}:${key}:${c.id}`).digest('hex');
  return candidates.reduce<{ c: T; s: string } | null>((best, c) => {
    const s = score(c);
    return !best || s > best.s ? { c, s } : best;
  }, null)?.c ?? null;
}

/** What the rules need of an exercise of the session, whatever the flow. */
export interface DisplayItem {
  exercise_id: bigint | number;
  attempts: number;
  retry_count: number;
  /** Finished (correct, Solution, Skip). */
  closed: boolean;
}

/** Whether the pattern's moment is still ahead in a session in progress. */
export function stillPending(pattern: ShadowPattern, exerciseId: bigint | number | null, items: DisplayItem[]): boolean {
  if (pattern.moment === 'BEFORE_START') return false;
  if (pattern.moment === 'AFTER_MISTAKE') return items.some((i) => !i.closed) && !items.some((i) => i.retry_count > 0);
  const item = items.find((i) => Number(i.exercise_id) === Number(exerciseId));
  return !!item && !item.closed && item.attempts === 0;
}
