import { z } from 'zod';
import { pendingEmailSchema } from '../account/account.schemas';
import { accessorySchema, baseAvatarSchema } from '../banana-rewards/banana-rewards.schemas';
import { idName } from '../common/schemas';
import { tierField } from '../entitlements/entitlements.schemas';

export const unitSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    countryId: z.number().int().nullable(),
    grade: idName.nullable(),
    subject: idName.nullable(),
    master: idName.nullable().meta({ description: 'The course (Rails topic_name)' }),
    main: idName.nullable(),
  })
  .meta({ example: { id: 310, name: 'Fractions', countryId: 1, grade: { id: 7, name: 'Grade 5' }, subject: { id: 2, name: 'Matematică' }, master: { id: 21, name: 'Numbers' }, main: { id: 55, name: 'Rational numbers' } } });

const unitSource = z.enum(['selected', 'saved', 'default', 'none']).meta({
  description: 'selected: just chosen; saved: chosen or assigned before; default: assigned now (Mathematics first, then the newest lesson of the grade); none: the grade has no playable lesson yet',
});

export const currentUnitSchema = z.object({ unit: unitSchema.nullable(), source: unitSource });
export const selectUnitSchema = z.object({ unitId: z.number({ error: 'unitId must be a number' }).int().positive('unitId must be a number') });

export const meSchema = z.object({
  id: z.number().int(),
  isGuest: z.boolean().meta({ description: 'A guest (Explore without an account, 3 minutes): show Create account / Log in instead of the profile', example: false }),
  email: z.string(),
  userName: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  phone: z.string().nullable(),
  parentPhone: z.string().nullable(),
  parentEmail: z.string().nullable(),
  teacherEmail: z.string().nullable(),
  role: idName.nullable(),
  appLanguage: z.object({ id: z.number().int(), name: z.string(), code: z.string() }).nullable(),
  country: idName.nullable(),
  grade: idName.nullable(),
  city: idName.nullable(),
  school: idName.nullable(),
  avatar: z.object({ favoriteColor: z.string().nullable(), health: z.string().nullable(), needsSetup: z.boolean().meta({ description: 'No colour chosen yet: show the avatar picker' }), base: baseAvatarSchema, accessory: accessorySchema.nullable().meta({ description: 'The accessory worn (Banana Rewards), or `null`: the plain avatar' }) }),
  xp: z.object({ total: z.number().int(), medals: z.number().int(), learningPremium: z.boolean(), paymentPremium: z.boolean() }),
  premium: z.object({ active: z.boolean().meta({ description: 'Learning or Paid Premium', example: false }), tier: tierField }).meta({ description: 'More about it: GET /me/premium' }),
  goals: z.object({
    daily: z.string().nullable().meta({ description: 'Stored daily goal (Rails enum: super_easy, easy, really_committed, totally_dedicated)' }),
    streak: z.string().nullable().meta({ description: 'Stored streak goal (Rails enum: easy, dedicated, super_dedicated, wow_look_at_you)' }),
    dailyLessons: z.number().int().meta({ description: 'The daily goal in lessons (1-4; default 1). Change it with PATCH /me dailyGoal', example: 1 }),
    streakDays: z.number().int().meta({ description: 'The streak goal in days (2, 4, 7 or 10; default 2). Change it with PATCH /me streakGoal', example: 2 }),
    dailyGoalCount: z.number().int().meta({ description: 'Rails column, not used by 2.0' }),
    currentStreak: z.number().int().meta({ description: 'Days in a row with a completed learning session (GET /me/streak has the details)', example: 3 }),
    streakActiveDates: z.array(z.string()).meta({ description: 'The days of the current streak (YYYY-MM-DD, India time)', example: ['2026-12-19', '2026-12-20', '2026-12-21'] }),
  }),
  notificationsAllowed: z.boolean().nullable(),
  signIn: z.object({ loginCount: z.number().int(), activeSessionLoginAt: z.string().nullable(), priorSessionLoginAt: z.string().nullable() }),
  onboarding: z.object({ challengeCompleted: z.boolean(), tedixDiscoveryCompleted: z.boolean() }),
  pendingEmailChange: pendingEmailSchema,
  unit: unitSchema.nullable(),
  unitSource,
});
