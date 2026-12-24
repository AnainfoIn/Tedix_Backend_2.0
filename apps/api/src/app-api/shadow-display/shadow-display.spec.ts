import { SHADOW_DISPLAY_EXAMPLE, shadowDisplaySchema } from './shadow-display.schemas';
import { pickShadow, stillPending } from './shadow-display.rules';
import { SHADOW_LINE_MAX, SHADOW_MOMENTS, SHADOW_PATTERNS, shadowPattern } from './shadow-patterns';

describe('Shadow display', () => {
  it('the patterns: complete, each with its own id; one of them stops the timer', () => {
    expect(SHADOW_PATTERNS.map((p) => p.id)).toEqual(['SET_INTENTION', 'START_OR_LATER', 'DISTRACTION', 'CONFIRM_ANSWER', 'AFTER_MISTAKE']);
    for (const p of SHADOW_PATTERNS) {
      expect([p.id, p.id.length <= 40, SHADOW_MOMENTS.includes(p.moment), p.actions.length > 0, new Set(p.actions.map((a) => a.key)).size]).toEqual([p.id, true, true, true, p.actions.length]);
    }
    expect(SHADOW_PATTERNS.filter((p) => p.pausesTimer).map((p) => p.id)).toEqual(['CONFIRM_ANSWER']);
    expect([shadowPattern(null), shadowPattern('GONE')]).toEqual([undefined, undefined]);
    expect(SHADOW_LINE_MAX).toBe(60); // the column's length (db change 028)
  });

  it('the Swagger example matches the schema', () => {
    expect(shadowDisplaySchema.parse(SHADOW_DISPLAY_EXAMPLE)).toEqual(SHADOW_DISPLAY_EXAMPLE);
  });

  const five = [1n, 34n, 35n, 37n, 39n].map((id) => ({ id }));

  it('the pick: the same for a student and key every time, evenly spread over students and over challenges', () => {
    expect(pickShadow([], 7n, 'weekly_challenge:1')).toBeNull();
    expect(pickShadow([five[2]], 7n, 'weekly_challenge:1')).toBe(five[2]);
    const spread = (of: (n: number) => bigint) => {
      const count = new Map<bigint, number>();
      for (let n = 1; n <= 5000; n++) count.set(of(n), (count.get(of(n)) ?? 0) + 1);
      return [...count.values()];
    };
    for (const counts of [spread((n) => pickShadow(five, BigInt(n), 'weekly_challenge:1')!.id), spread((n) => pickShadow(five, 7n, `weekly_challenge:${n}`)!.id)]) {
      expect(counts).toHaveLength(5);
      for (const c of counts) expect(Math.abs(c - 1000)).toBeLessThan(150);
    }
    expect(pickShadow([...five].reverse(), 7n, 'k')).toBe(pickShadow(five, 7n, 'k'));
  });

  it('removing a Shadow changes the pick only of those who had it', () => {
    for (let n = 1n; n <= 300n; n++) {
      const was = pickShadow(five, n, 'k')!;
      if (was.id !== 39n) expect(pickShadow(five.slice(0, 4), n, 'k')).toBe(was);
    }
  });

  it('pending until its moment has passed', () => {
    const item = (exercise_id: number, attempts = 0, retry_count = 0, closed = false) => ({ exercise_id, attempts, retry_count, closed });
    const p = (id: string) => shadowPattern(id)!;
    expect([stillPending(p('SET_INTENTION'), null, [item(1)]), stillPending(p('START_OR_LATER'), null, [item(1)])]).toEqual([false, false]);
    for (const id of ['DISTRACTION', 'CONFIRM_ANSWER']) {
      expect(stillPending(p(id), 2n, [item(1, 1, 0, true), item(2)])).toBe(true);
      expect(stillPending(p(id), 2n, [item(1), item(2, 1, 1)])).toBe(false);
      expect(stillPending(p(id), 2n, [item(1), item(2, 1, 0, true)])).toBe(false);
      expect(stillPending(p(id), 9n, [item(1)])).toBe(false);
    }
    expect(stillPending(p('AFTER_MISTAKE'), null, [item(1, 1, 0, true), item(2)])).toBe(true);
    expect(stillPending(p('AFTER_MISTAKE'), null, [item(1, 1, 1), item(2)])).toBe(false);
    expect(stillPending(p('AFTER_MISTAKE'), null, [item(1, 1, 0, true)])).toBe(false);
  });
});
