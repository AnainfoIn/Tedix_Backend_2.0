import { z } from 'zod';
import { idParam } from '../common/exercise-session.schemas';
import { BOOST_STATUSES, SHIELD_STATUSES } from './collection.rules';

export const shieldParam = z.object({ shieldId: idParam('shieldId') });

// ---------- responses (documentation) ----------

const count = (what: string) =>
  z.object({ unlocked: z.number().int(), total: z.number().int() }).meta({ description: what });

const summarySchema = z.object({
  shadows: count('Shadows unlocked, of those that can be unlocked (plus any the student has of an inactive Shield)'),
  shields: count('Shields claimed, of those listed'),
});

const lockedShadowSchema = z
  .object({
    id: z.number().int(),
    slot: z.number().int().meta({ description: 'Its number in the album of the Shield, from 1: it goes on from one category to the next, in the order Shadows are earned' }),
    unlocked: z.literal(false),
  })
  .meta({ description: 'Not unlocked yet: nothing else is sent' });

const unlockedShadowSchema = z
  .object({
    id: z.number().int(),
    slot: z.number().int(),
    unlocked: z.literal(true),
    unlockedAt: z.string().nullable().meta({ format: 'date-time' }),
    name: z.string(),
    tagline: z.string(),
    content: z.string().meta({ description: 'Cleaned HTML' }),
    imageUrl: z.string().nullable(),
  })
  .meta({ description: 'Unlocked: the card' });

const boostSchema = z
  .object({
    status: z.enum(BOOST_STATUSES).meta({
      description:
        '`locked`: Shield not claimed; `available`: claimed, never activated; `active`: running until `activeUntil`; `expired`: used, it cannot be activated again',
    }),
    canActivate: z.boolean().meta({ description: 'Show "Activate": the boost is available and no other Shield is active' }),
    multiplier: z.number().int().meta({ description: '2 or 3. Once activated, the one saved at the activation' }),
    durationValue: z.number().int().meta({ description: 'How long it lasts, with `durationUnit`' }),
    durationUnit: z.enum(['days', 'weeks', 'months']),
    activatedAt: z.string().nullable().meta({ format: 'date-time' }),
    activeUntil: z.string().nullable().meta({ format: 'date-time' }),
    remainingSeconds: z.number().int().meta({ description: 'Time left by the server clock; 0 unless active' }),
  })
  .meta({ description: 'The XP boost of the Shield' });

const activeBoostSchema = z
  .object({
    shieldId: z.number().int(),
    name: z.string(),
    multiplier: z.number().int(),
    activatedAt: z.string().nullable().meta({ format: 'date-time' }),
    activeUntil: z.string().meta({ format: 'date-time' }),
    remainingSeconds: z.number().int(),
  })
  .nullable()
  .meta({ description: 'The Shield boosting XP now, or `null`' });

const categorySchema = z.object({
  id: z.number().int(),
  position: z.number().int().meta({ description: 'Its place in the Shield, from 1' }),
  name: z.string(),
  progress: count('Shadows of this category'),
  shadows: z.array(z.union([unlockedShadowSchema, lockedShadowSchema])).meta({ description: 'Every Shadow, unlocked or not, in sequence' }),
});

export const shieldSchema = z.object({
  id: z.number().int(),
  position: z.number().int().meta({ description: 'Its place in the sequence, from 1' }),
  name: z.string(),
  status: z.enum(SHIELD_STATUSES).meta({
    description:
      '`coming_soon`: no Shadows yet; `locked`: Shadows still missing; `claimable`: every Shadow unlocked, show "Claim" (POST /shields/{shieldId}/claim); ' +
      '`unlocked`: claimed, kept for good',
  }),
  progress: count('Shadows of this Shield'),
  unlockedAt: z.string().nullable().meta({ format: 'date-time', description: 'When it was claimed' }),
  content: z.string().nullable().meta({ description: 'Cleaned HTML. `null` until the Shield is claimed' }),
  imageUrl: z.string().nullable().meta({ description: '`null` until the Shield is claimed' }),
  boost: boostSchema,
  categories: z.array(categorySchema).meta({ description: 'Its Shadow categories, in sequence' }),
});

export const collectionSchema = z.object({
  summary: summarySchema,
  currentShieldId: z.number().int().nullable().meta({
    description:
      'The Shield the student is progressing towards: open the Collection on it. It moves on as soon as all its Shadows are earned; the finished Shield stays `claimable` until claimed. ' +
      '`null`: every Shadow is earned',
  }),
  activeBoost: activeBoostSchema,
  shields: z.array(shieldSchema).meta({ description: 'In sequence' }),
});

export const claimShieldSchema = z.object({
  newlyUnlocked: z.boolean().meta({ description: 'false: the Shield was already claimed (a repeated tap); nothing changed' }),
  shield: shieldSchema,
  summary: summarySchema,
});

export const activateShieldSchema = z.object({
  newlyActivated: z.boolean().meta({ description: 'false: this Shield was already active (a repeated tap); its times did not change' }),
  activeBoost: activeBoostSchema,
  shield: shieldSchema,
});
