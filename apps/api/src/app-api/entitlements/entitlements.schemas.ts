import { z } from 'zod';
import { GRANT_SOURCES, TIERS } from './entitlements.rules';

export const tierField = z.enum(TIERS).meta({
  description: '`freemium` by default; `learning`: 1,000 XP or more; `paid`: a subscription, a gift or a prize. Learning and Paid Premium give the same; `paid` when the student has both',
  example: 'learning',
});

export const premiumSchema = z.object({
  tier: tierField,
  premium: z.boolean().meta({ description: 'Learning or Paid Premium', example: true }),
  learning: z.object({
    active: z.boolean().meta({ example: true }),
    xp: z.number().int().meta({ example: 1240 }),
    xpNeeded: z.number().int().meta({ example: 1000 }),
  }),
  paid: z.object({
    active: z.boolean().meta({ example: false }),
    sources: z.array(z.enum(GRANT_SOURCES)).meta({ description: 'Why the student has Paid Premium: there can be several. `legacy`: from before subscriptions were recorded', example: [] }),
    until: z.string().nullable().meta({ format: 'date-time', description: 'When Paid Premium ends if nothing changes. For a subscription it is a technical date (the time to check a renewal, or the grace period, is in it): show the dates of GET /me/subscription, not this one. `null`: no end date, or no Paid Premium', example: null }),
  }),
  periodicArena: z
    .object({
      unlimited: z.boolean().meta({ description: 'Premium: every competition', example: true }),
      freeCompetitions: z.object({
        limit: z.number().int().meta({ example: 3 }),
        used: z.number().int().meta({ example: 1 }),
        left: z.number().int().meta({ example: 2 }),
      }),
      attemptsPerCompetition: z.number().int().meta({ description: 'The student chooses how many to use', example: 3 }),
    })
    .meta({ description: 'Freemium: 3 competitions in all. Can the student enter now: GET /periodic-arena/access' }),
  specialArena: z
    .object({
      unlocked: z.boolean().meta({ description: 'Premium and enough Shadows', example: false }),
      shadows: z.number().int().meta({ description: 'Shadows in the Collection', example: 3 }),
      shadowsNeeded: z.number().int().meta({ example: 5 }),
    })
    .meta({ description: 'Needs Premium (Learning or Paid) and 5 Shadows. Can the student enter now: GET /special-arena/access' }),
});

export const PREMIUM_EXAMPLE = {
  tier: 'learning',
  premium: true,
  learning: { active: true, xp: 1240, xpNeeded: 1000 },
  paid: { active: false, sources: [], until: null },
  periodicArena: { unlimited: true, freeCompetitions: { limit: 3, used: 1, left: 2 }, attemptsPerCompetition: 3 },
  specialArena: { unlocked: false, shadows: 3, shadowsNeeded: 5 },
};
