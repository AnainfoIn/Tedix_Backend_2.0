import { createHmac, timingSafeEqual } from 'crypto';
import { StepProgress } from '../lesson/grading';

/** Where an attempt comes from. */
export type AttemptSource = 'challenge' | 'aha';

/**
 * One Challenge or AHA attempt, signed by the server (no table needed): the account, the exercise, the
 * frozen content version and the seed of its values. The same token always gives the same question
 * (retries, reloads); a new attempt gets a new token with a new seed. The app cannot change it.
 */
export interface AttemptClaims {
  /** account id */
  a: string;
  /** exercise id */
  e: number;
  /** content_versions id (frozen content: an admin edit does not change a running attempt) */
  v: string;
  /** seed of the template values */
  s: number;
  src: AttemptSource;
  /** steps already right (Tap and Pair, Find the Mistake) */
  p?: StepProgress | null;
  /** expiry, unix seconds */
  exp: number;
}

export const ATTEMPT_TTL_SECONDS = 24 * 3600;
const PURPOSE = 'exercise-attempt:';

export function signAttempt(secret: string, claims: AttemptClaims): string {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = createHmac('sha256', secret).update(PURPOSE + body).digest('base64url');
  return `${body}.${sig}`;
}

/** The claims of a valid, unexpired token signed with this secret; null otherwise. */
export function readAttempt(secret: string, token: unknown, now = Date.now()): AttemptClaims | null {
  if (typeof token !== 'string' || token.length > 4000) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', secret).update(PURPOSE + body).digest();
  let got: Buffer;
  try {
    got = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AttemptClaims;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) return null;
    return claims;
  } catch {
    return null;
  }
}
