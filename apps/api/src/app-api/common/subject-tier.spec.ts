import { RAILS_ATTEMPT_STATUS as S } from './competition-run';
import { changeType, pointsFor, tierFor } from './subject-tier';

/** The same numbers as Rails SessionTierUpdateService and StudentSubjectTier.tier_for. */
describe('subject tier (Rails SessionTierUpdateService)', () => {
  const a = (status: number, o: { isRetry?: boolean; retryCount?: number; timeTaken?: number } = {}) => ({ status, isRetry: false, retryCount: 0, timeTaken: 0, ...o });
  it('points per question', () => {
    expect(pointsFor(a(S.attempted), false)).toBe(100);
    expect(pointsFor(a(S.attempted, { isRetry: true, retryCount: 1 }), false)).toBe(50);
    expect(pointsFor(a(S.attempted, { isRetry: true, retryCount: 9 }), false)).toBe(10);
    expect(pointsFor(a(S.hint, { retryCount: 1 }), false)).toBe(40);
    expect(pointsFor(a(S.solution), false)).toBe(0);
    expect(pointsFor(a(S.skipped), false)).toBe(0);
  });
  it('Puzzle Mix only: up to 20 % less for the time taken', () => {
    expect(pointsFor(a(S.attempted, { timeTaken: 150 }), true)).toBeCloseTo(90);
    expect(pointsFor(a(S.attempted, { timeTaken: 900 }), true)).toBeCloseTo(80);
    expect(pointsFor(a(S.attempted, { timeTaken: 150 }), false)).toBe(100);
  });
  it('tiers and change types', () => {
    expect([80, 79.9, 60, 40, 20, 19.9].map(tierFor)).toEqual([1, 2, 2, 3, 4, 5]);
    expect([changeType(3, 1), changeType(3, 5), changeType(3, 3)]).toEqual(['promoted', 'demoted', 'unchanged']);
  });
});
