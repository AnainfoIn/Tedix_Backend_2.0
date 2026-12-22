import { z } from 'zod';
import { claimSchema } from '../tip-competitions/tip-competitions.schemas';
import { METRIC_KEYS } from './monthly-achievements.rules';

// Requests. The gift claim: the same delivery details as TIP Competitions and the arenas.
export { claimSchema };

const yearField = z.coerce
  .number({ error: 'year must be a number' })
  .int('year must be a whole number')
  .min(2020, 'year must be between 2020 and 2100')
  .max(2100, 'year must be between 2020 and 2100');
const monthField = z.coerce.number({ error: 'month must be a number' }).int('month must be 1 to 12').min(1, 'month must be 1 to 12').max(12, 'month must be 1 to 12');

export const periodQuery = z
  .object({
    year: yearField.optional().meta({ description: 'A year (with `month`: that month; alone: the whole year). Not before the year the account was created', example: 2026 }),
    month: monthField.optional().meta({ description: '1–12, with `year`', example: 11 }),
  })
  .refine((q) => q.month == null || q.year != null, { message: 'Give the year with the month', path: ['year'] });

export const titleParam = z.object({
  year: yearField,
  month: monthField,
  metricKey: z.enum(METRIC_KEYS, { error: `metricKey must be one of ${METRIC_KEYS.join(', ')}` }),
});

export const allocationParam = z.object({
  allocationId: z.coerce.number({ error: 'allocationId must be a number' }).int('allocationId must be a number').positive('allocationId must be a number'),
});

// ------------------------------------------------------------------ responses (documentation)

const ym = z.object({ year: z.number().int().meta({ example: 2026 }), month: z.number().int().meta({ example: 11 }) });
const metricKey = z.enum(METRIC_KEYS).meta({ description: 'The title\'s unique key (Rails metric_type). Its name, text and image are in the app', example: 'best_puzzle_mixer' });
const monthStatus = z.enum(['in_progress', 'completed', 'not_processed']).meta({
  description: '`in_progress`: the current month (titles are given after it ends). `completed`: the month\'s titles were given. `not_processed`: a past month without titles given yet',
});

const gift = z.object({
  id: z.number().int().nullable().meta({ example: 4 }),
  name: z.string().nullable().meta({ example: 'Wireless headphones' }),
  imageUrl: z.string().nullable().meta({ description: 'Time-limited link (the copy kept with the reward, else the gift\'s image); null without one' }),
});

const prize = z
  .object({
    type: z.enum(['xp', 'gift']),
    xp: z.number().int().nullable().meta({ example: 200 }),
    gift: gift.nullable(),
  })
  .meta({ description: 'The prize of the title in that month' });

export const rewardSchema = z
  .object({
    allocationId: z.number().int().meta({ description: 'For collect / claim', example: 812 }),
    metricKey,
    year: z.number().int(),
    month: z.number().int(),
    rank: z.number().int().nullable().meta({ example: 1 }),
    metricValue: z.number().nullable().meta({ description: 'The score that won the title', example: 540 }),
    type: z.enum(['xp', 'gift']),
    xp: z.number().int().nullable().meta({ example: 200 }),
    gift: gift.nullable(),
    status: z.enum(['ready_to_collect', 'collected', 'credited_legacy', 'claim_required', 'claimed', 'shipped', 'delivered']).meta({
      description:
        'XP: `ready_to_collect` (POST .../collect), `collected`, `credited_legacy` (an old prize of the previous app: earned, nothing to collect). ' +
        'Gift: `claim_required` (POST .../claim with the address), `claimed`, `shipped`, `delivered`',
    }),
    canCollect: z.boolean(),
    canClaim: z.boolean(),
    awardedAt: z.string().meta({ format: 'date-time' }),
    collectedAt: z.string().nullable().meta({ format: 'date-time' }),
    trackingNumber: z.string().nullable(),
    parentConsent: z.enum(['not_requested', 'pending', 'accepted', 'declined']).nullable().meta({
      description: 'A gift: whether a parent agreed (it is shipped only after `accepted`; ask with PUT /me/parent-consent). null for XP',
    }),
  })
  .meta({ description: 'The student\'s own reward' });

export const titleSchema = z.object({
  metricKey,
  earned: z.boolean().meta({ description: 'Won in the period' }),
  highlight: z.boolean().meta({ description: 'Show it in colour (earned in the period); the others in black and white' }),
  earnedCount: z.number().int().meta({ description: 'Times won in the period (0 or 1 for a month)' }),
  offered: z.boolean().nullable().meta({
    description: 'The title was active that month: the current month (today\'s settings) and months the 2.0 job processed (its copy). null for months of the previous app and year views',
  }),
  prize: prize.nullable().meta({
    description:
      'Won: the prize actually won (kept with the reward). Not won: the month\'s prize when known (the current month: today\'s; a month the 2.0 job processed: its copy), else null (months of the previous app: no copy of their settings). Year view: null',
  }),
  criteria: z.record(z.string(), z.unknown()).nullable().meta({ description: 'The month\'s thresholds when known (same rule as prize, also for won titles); null otherwise', example: { minRuns: 3, minXp: 150 } }),
  reward: rewardSchema.nullable().meta({ description: 'Month: the student\'s reward for this title. Year: the latest one' }),
  wins: z.array(rewardSchema).meta({ description: 'Every reward of this title in the period, newest first' }),
});

const range = z.object({ from: ym, to: ym }).meta({ description: 'The months that can be asked for: from the month the account was created to the current month (India time)' });

export const monthlySchema = z.object({
  period: z.object({
    type: z.enum(['month', 'year']),
    year: z.number().int(),
    month: z.number().int().nullable().meta({ description: 'null for a year' }),
    status: monthStatus.nullable().meta({ description: 'The month\'s status (null for a year)' }),
    months: z.array(ym.extend({ status: monthStatus, earned: z.number().int() })).meta({ description: 'The months of the period inside the allowed range' }),
  }),
  availableRange: range,
  summary: z.object({
    earned: z.number().int().meta({ description: 'Titles won in the period', example: 1 }),
    rewards: z.number().int().meta({ description: 'Rewards in the period (a title won in several months counts each time)', example: 1 }),
    titles: z.number().int().meta({ example: 9 }),
  }),
  showPopup: z.boolean().meta({ description: 'Show the "new monthly reward" popup (cleared by POST .../popup/seen; changes nothing else)' }),
  titles: z.array(titleSchema).meta({ description: 'All 9 titles, always, in the same order' }),
});

export const titleDetailSchema = z.object({
  period: ym.extend({ status: monthStatus }),
  availableRange: range,
  title: titleSchema,
});

export const collectedSchema = titleDetailSchema.extend({
  collected: z.object({
    xp: z.number().int().meta({ example: 200 }),
    totalXp: z.number().int().meta({ description: 'The student\'s total XP after collecting', example: 1370 }),
  }),
});

export const popupSchema = z.object({ showPopup: z.boolean().meta({ example: false }) });
