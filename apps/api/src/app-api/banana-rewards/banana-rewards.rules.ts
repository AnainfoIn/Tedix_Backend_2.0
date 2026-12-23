/** A banana comes at the latest with this completed lesson since the last one. */
export const BANANA_WITHIN_LESSONS = 5;

/**
 * One chance in how many for the student's `n`th completed lesson attempt since the last banana (this one included): 5, 4, 3, 2,
 * then 1 (certain). So each distance from 1 to 5 lessons is equally likely, one every 3 lessons on average, and nobody waits longer
 * than 5.
 */
export function bananaOdds(n: number): number {
  return Math.max(BANANA_WITHIN_LESSONS + 1 - Math.max(n, 1), 1);
}
