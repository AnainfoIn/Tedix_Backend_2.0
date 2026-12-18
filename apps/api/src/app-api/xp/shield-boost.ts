import { Prisma } from '@prisma/client';

/**
 * A Shield's XP boost in SQL (aliases: a = account_shields, s = shields), shared by the XP award and the Collection, so the
 * app never shows a boost that XP does not get. The clock decides: from `active_until` on it counts no more, whether or not
 * the `active` flag was cleared yet.
 */
export const SHIELD_RUNNING = Prisma.sql`(a.active = true AND a.active_until > (now() AT TIME ZONE 'UTC'))`;

/**
 * The multiplier of an activation: the one saved when it started (db/changes/016), so editing the Shield never changes a
 * running boost; the Shield's own for activations made by Rails, and before 016 (to_jsonb: the column may not exist yet).
 */
export const SHIELD_MULTIPLIER = Prisma.sql`COALESCE((to_jsonb(a)->>'xp_multiplier')::int, s.xp_multiplier)`;
