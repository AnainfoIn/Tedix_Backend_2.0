import { z } from 'zod';
import { pendingEmailSchema } from '../account/account.schemas';
import { idName } from '../common/schemas';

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
  avatar: z.object({ favoriteColor: z.string().nullable(), health: z.string().nullable(), needsSetup: z.boolean().meta({ description: 'No colour chosen yet: show the avatar picker' }) }),
  xp: z.object({ total: z.number().int(), medals: z.number().int(), learningPremium: z.boolean(), paymentPremium: z.boolean() }),
  goals: z.object({ daily: z.string().nullable(), streak: z.string().nullable(), dailyGoalCount: z.number().int(), streakActiveDates: z.array(z.string()) }),
  notificationsAllowed: z.boolean().nullable(),
  signIn: z.object({ loginCount: z.number().int(), activeSessionLoginAt: z.string().nullable(), priorSessionLoginAt: z.string().nullable() }),
  onboarding: z.object({ challengeCompleted: z.boolean(), tedixDiscoveryCompleted: z.boolean() }),
  pendingEmailChange: pendingEmailSchema,
  unit: unitSchema.nullable(),
  unitSource,
});
