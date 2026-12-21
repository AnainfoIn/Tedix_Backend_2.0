import { z } from 'zod';

const day = (description: string) => z.string().meta({ description, format: 'date', example: '2026-12-21' });

export const streakQuerySchema = z.object({
  month: z.string().optional().meta({ description: 'The calendar month (YYYY-MM, India time); the current month when left out', example: '2026-12' }),
});

export const streakSchema = z.object({
  today: day('Today, India time'),
  timeZone: z.literal('Asia/Kolkata').meta({ description: 'Days start at midnight India time' }),
  currentStreak: z.number().int().meta({
    description: 'Active days in a row (a day with at least one completed learning session), ending today or yesterday; 0 after a whole missed day',
    example: 5,
  }),
  longestStreak: z.number().int().meta({ example: 9 }),
  streakStartedOn: day('First day of the current streak (null when it is 0)').nullable(),
  lastActiveOn: day('Last active day, any time ago (null: none yet)').nullable(),
  todayActive: z.boolean().meta({ description: 'Today already counts (false: complete a session today to keep the streak)' }),
  streakGoal: z.object({
    days: z.number().int().meta({ description: 'The goal: 2, 4, 7 or 10 days', example: 4 }),
    reached: z.boolean().meta({ description: 'currentStreak ≥ days (the streak keeps counting after it)' }),
    rewarded: z.boolean().meta({ description: 'This streak already got the goal XP' }),
    options: z.array(z.number().int()).meta({ example: [2, 4, 7, 10] }),
  }),
  dailyGoal: z.object({
    lessons: z.number().int().meta({ description: 'The goal: 1 to 4 lessons a day', example: 1 }),
    completedToday: z.number().int().meta({ description: 'Different lessons completed today (other sessions do not count here)', example: 1 }),
    reached: z.boolean(),
    rewarded: z.boolean().meta({ description: 'Today already got the daily goal XP' }),
    options: z.array(z.number().int()).meta({ example: [1, 2, 3, 4] }),
  }),
  calendar: z.object({
    month: z.string().meta({ example: '2026-12' }),
    activeDays: z.array(z.string()).meta({ description: 'The active days of the month (YYYY-MM-DD), ascending', example: ['2026-12-01', '2026-12-02', '2026-12-21'] }),
  }),
});
