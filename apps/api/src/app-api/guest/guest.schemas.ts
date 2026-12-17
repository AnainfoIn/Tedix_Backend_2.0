import { z } from 'zod';
import { sessionSchema } from '../common/schemas';

/**
 * The guest's refresh token, sent where a guest registers or logs in (sign-up completion, login, Google): it proves the
 * caller owns the guest. Optional: without it (or when it no longer belongs to a live guest) nothing guest-related happens.
 */
export const guestTokenField = z
  .string()
  .max(200)
  .optional()
  .meta({
    description:
      'Guest Flow: the guest session\'s refreshToken. Sign-up: this guest account becomes the new account (progress kept). ' +
      'Login / Google with an existing account: the guest is deleted afterwards (nothing is added to the account).',
  });

export const guestStartSchema = z.object({
  deviceId: z
    .string({ error: 'Send the device id' })
    .regex(/^[A-Za-z0-9_-]{16,100}$/, 'The device id must be 16-100 letters, digits, - or _')
    .meta({ description: 'A random id the app creates once (e.g. a UUID) and keeps in storage: one live guest per device', example: '6f1c2b4e-9d3a-4b8e-a1f0-3c5d7e9f1a2b' }),
});

export const guestDiscardSchema = z.object({
  guestToken: z.string({ error: 'Send the guest token' }).min(1).max(200).meta({ description: 'The guest session\'s refreshToken' }),
});

export const guestStateSchema = z.object({
  state: z.enum(['not_started', 'active', 'ended']).meta({
    description: '`not_started`: the 3 minutes have not started (AHA, landing loading); `active`: running; `ended`: over, show Create account / Log in',
  }),
  windowSeconds: z.number().int().meta({ example: 180 }),
  remainingSeconds: z.number().int().meta({ description: 'Seconds left of the 3 minutes, by the server clock (180 before they start, 0 once over)', example: 134 }),
  windowStartedAt: z.string().nullable(),
  windowEndsAt: z.string().nullable(),
  deleteAt: z.string().nullable().meta({ description: 'The guest and its data are deleted at this time unless the student registers (and verifies the email) before' }),
  graceSecondsLeft: z.number().int().nullable().meta({ description: 'Once the 3 minutes are over: seconds left to register', example: 1130 }),
  totalXp: z.number().int().meta({ example: 70 }),
  shadows: z.number().int().meta({ example: 0 }),
  openActivities: z
    .array(
      z.object({
        flow: z.enum(['lesson', 'puzzle_mix', 'training_arena', 'weekly_challenge']),
        sessionId: z.number().int(),
        targetId: z.number().int().nullable().meta({ description: 'The lesson, unit or challenge: open it again with its start call to continue' }),
      }),
    )
    .meta({ description: 'Activities in progress: after registering, the student continues them (their start call resumes them)' }),
});

export const guestStartResponse = z.object({
  created: z.boolean().meta({ description: 'false: this device\'s live guest was returned (new tokens; its earlier tokens stop working)' }),
  session: sessionSchema.meta({ description: 'The guest session. Store the refreshToken with isGuest: true; send it as guestToken when the student registers or logs in' }),
  guest: guestStateSchema,
  content: z.object({
    country: z.object({ id: z.number().int(), name: z.string() }),
    grade: z.object({ id: z.number().int(), name: z.string() }),
    unit: z.object({ id: z.number().int(), name: z.string() }),
    match: z.enum(['preferred', 'grade_math', 'grade_any', 'nearest_grade', 'any_country']).meta({
      description: '`preferred`: Romania, grade 9, Algebra. The others: the fallback used because that content is missing',
    }),
  }),
});

export const guestAhaResponse = z.object({
  credited: z.boolean(),
  alreadyCredited: z.boolean().meta({ description: 'true: the AHA XP was already credited to this guest; nothing changed' }),
  xpAwarded: z.number().int().meta({ example: 50 }),
  totalXp: z.number().int().meta({ example: 50 }),
});

export const guestDiscardResponse = z.object({
  discarded: z.boolean().meta({ description: 'false: the token does not belong to a live guest (nothing to do)' }),
  deletedNow: z.boolean().optional(),
});
