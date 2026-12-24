import { z } from 'zod';
import { PERIOD_TYPES } from './stats.rules';

const DATE = 'date must be a date: YYYY-MM-DD';
const isDate = (v: string) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

export const statsQuery = z.object({
  period: z
    .enum(PERIOD_TYPES, { error: `period must be one of ${PERIOD_TYPES.join(', ')}` })
    .default('week')
    .meta({ description: '`week` (Monday to Sunday), `month` or `year` (calendar)', example: 'week' }),
  date: z
    .string({ error: DATE })
    .regex(/^\d{4}-\d{2}-\d{2}$/, DATE)
    .refine(isDate, DATE)
    .optional()
    .meta({ description: 'Any day of the period (YYYY-MM-DD, India time); today by default', example: '2026-11-18' }),
});

// ------------------------------------------------------------------ responses (documentation)

const day = (description: string, example: string) => z.string().meta({ format: 'date', description, example });
const grade = z.number().min(1).max(10);
const averageGrade = grade.nullable().meta({
  description: 'Average grade of the completed Lessons, 1 to 10 with one decimal; a repeated Lesson counts once, with its best grade. null: no graded Lesson completed',
  example: 8.1,
});
const comparison = (before: string) =>
  z
    .object({
      averageGrade: grade.meta({ description: `The average grade ${before}`, example: 7.8 }),
      change: z.number().meta({ description: 'The difference, one decimal; negative when it went down', example: 0.3 }),
      trend: z.enum(['up', 'down', 'same']).meta({ example: 'up' }),
    })
    .nullable()
    .meta({ description: `Against ${before}. null when one of the two has no grade` });
const lessons = z.number().int().meta({ description: 'Different Lessons completed (a repeat counts once)', example: 3 });
const challenges = z.number().int().meta({
  description: 'Successful runs: Puzzle Mix with 5 right answers, Training Arena completed with at least 10, Weekly Challenge with all right. Periodic and Special Arena are competitions, not counted here',
  example: 3,
});

export const overviewSchema = z.object({ averageGrade, comparison: comparison('a month ago (the whole history up to that day)'), lessonsFinished: lessons, challengesBeaten: challenges });

export const periodStatsSchema = z.object({
  period: z.object({
    type: z.enum(PERIOD_TYPES).meta({ example: 'week' }),
    from: day('First day', '2026-11-16'),
    to: day('Last day, included', '2026-11-22'),
    inProgress: z.boolean().meta({ description: 'The current period: its numbers can still grow', example: false }),
  }),
  navigation: z
    .object({ previous: day('', '2026-11-09').nullable(), next: day('', '2026-11-23').nullable() })
    .meta({ description: 'The `date` to ask for with the back and forward arrows; null: nothing further that way (disable the arrow)' }),
  averageGrade,
  xpEarned: z.number().int().meta({ description: 'All XP added in the period: every flow, goals, shares and prizes, Shield boost included. The inactivity penalty is not subtracted', example: 120 }),
  lessonsFinished: lessons,
  minutesSpent: z.number().int().meta({ description: 'Active minutes on exercises in all six flows, sessions left early included. Theory, videos and pauses are not timed', example: 62 }),
  challengesBeaten: challenges,
  comparison: comparison('the period before'),
  best: z
    .object({ unit: z.enum(['day', 'week', 'month']), from: day('', '2026-11-21'), to: day('', '2026-11-21'), averageGrade: grade.meta({ example: 9.3 }) })
    .nullable()
    .meta({ description: 'The best average grade inside the period: the day of a week, the week of a month (cut at its edges), the month of a year. The latest when equal; null without a grade' }),
});

/** Swagger examples (checked against the schemas in stats.spec.ts). */
export const STATS_EXAMPLES = {
  overview: { averageGrade: 7.6, comparison: { averageGrade: 7.3, change: 0.3, trend: 'up' }, lessonsFinished: 9, challengesBeaten: 38 },
  period: {
    period: { type: 'week', from: '2026-11-16', to: '2026-11-22', inProgress: false },
    navigation: { previous: '2026-11-09', next: '2026-11-23' },
    averageGrade: 8.1,
    xpEarned: 120,
    lessonsFinished: 3,
    minutesSpent: 62,
    challengesBeaten: 3,
    comparison: { averageGrade: 7.8, change: 0.3, trend: 'up' },
    best: { unit: 'day', from: '2026-11-21', to: '2026-11-21', averageGrade: 9.3 },
  },
};
