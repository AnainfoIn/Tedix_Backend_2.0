import { z } from 'zod';
import { emailField, idField, passwordInput, PASSWORD_RULES, withNewPassword } from '../common/fields';

/**
 * A text field of the profile form. Missing = unchanged; null or "" = cleared. The strict rule (the same as sign-up) is
 * applied by the service only when the value really changed, so a form saved as it is never fails on old data.
 */
const formText = (description: string, example: string) =>
  z
    .union([z.string().max(200, 'Too long'), z.null()], { error: 'Must be text or null' })
    .optional()
    .meta({ description, example });

/**
 * Fields of the form. Unknown fields (and `email`) are not dropped silently: the service reports each one, together with
 * the other field errors, so the app sees every problem at once.
 */
export const updateProfileSchema = z.looseObject({
  userName: formText("2-20 characters: letters, numbers, spaces and _ . ' -; unique (409 USER_NAME_TAKEN with a suggestion). Cannot be cleared", 'maria.p'),
  firstName: formText('2-20 letters (any alphabet), spaces, hyphens and apostrophes; null clears it', 'Maria'),
  lastName: formText('Same rules as firstName; null clears it', 'Popescu'),
  phone: formText('International form (+40712345678; spaces and dashes are removed); null clears it. Not verified by SMS', '+40712345678'),
  parentPhone: formText('International form; null clears it. A change resets the parent confirmation', '+40712345679'),
  parentEmail: formText("Not the student's own email; null clears it. A change resets the parent confirmation", 'parent@example.com'),
  teacherEmail: formText("Not the student's own email; null clears it", 'teacher@example.com'),
  countryId: idField('country').optional().meta({ description: 'A new country needs a gradeId of that country; a city and school that no longer fit are cleared' }),
  gradeId: idField('grade').optional().meta({ description: 'A grade of the (new) country, from GET /api/v1/countries/{countryId}/grades' }),
  cityId: z.union([idField('city'), z.null()]).optional().meta({ description: 'A city of the country; null clears it (and the school)' }),
  schoolId: z.union([idField('school'), z.null()]).optional().meta({ description: 'A school of the city; null clears it' }),
  appLanguageId: idField('language').optional().meta({ description: 'The app language (Settings)' }),
  notificationsAllowed: z.boolean({ error: 'notificationsAllowed must be true or false' }).optional().meta({ description: 'The Notifications switch (Settings)' }),
  dailyGoal: z
    .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)], { error: 'dailyGoal must be 1, 2, 3 or 4 lessons' })
    .optional()
    .meta({ description: 'Lessons a day (Your streak › Daily goal); counts from the next completed lesson', example: 2 }),
  streakGoal: z
    .union([z.literal(2), z.literal(4), z.literal(7), z.literal(10)], { error: 'streakGoal must be 2, 4, 7 or 10 days' })
    .optional()
    .meta({ description: 'Days in a row (Your streak › Streak goal); counts from the next completed session', example: 4 }),
});

/** The fields PATCH /me accepts; anything else is refused field by field (the login email has its own flow). */
export const PROFILE_FIELDS = new Set(Object.keys(updateProfileSchema.shape));
export function unknownFieldErrors(input: Record<string, unknown>): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const key of Object.keys(input)) {
    if (PROFILE_FIELDS.has(key)) continue;
    errors[key] = [key === 'email' ? 'The login email changes with POST /api/v1/me/email-change' : 'This field cannot be changed here'];
  }
  return errors;
}

export const emailChangeSchema = z.object({
  newEmail: emailField('new email address'),
  currentPassword: passwordInput('current password'),
});

export const emailChangeResponse = z.object({
  pendingEmail: z.string().meta({ description: 'Where the confirmation link was sent. The login email stays the current one until the link is opened' }),
  expiresAt: z.string().meta({ format: 'date-time' }),
  emailSent: z.boolean().meta({ description: 'false when the email could not be sent right now: offer "send it again"' }),
  resendAvailableInSeconds: z.number().int(),
});

export const pendingEmailSchema = z
  .object({ email: z.string(), expiresAt: z.string().meta({ format: 'date-time' }) })
  .nullable()
  .meta({ description: 'A login email change waiting for its link to be opened (null: none)' });

export const linkTokenSchema = z.object({
  token: z.string({ error: 'The link is incomplete' }).min(1, 'The link is incomplete').max(200).meta({ description: 'The `token` of the link in the email' }),
});

export const emailChangeLinkInfo = z.object({
  valid: z.literal(true),
  newEmail: z.string().meta({ description: 'The new address, partly hidden (m***a@example.com)' }),
  expiresAt: z.string().meta({ format: 'date-time' }),
});

export const emailChangedResponse = z.object({
  email: z.string().meta({ description: 'The new login email' }),
  message: z.string(),
});

export const changePasswordSchema = withNewPassword(
  z.object({
    currentPassword: passwordInput('current password'),
    password: passwordInput('new password').meta({ description: PASSWORD_RULES }),
    passwordConfirmation: z.string({ error: 'Repeat the new password' }),
  }),
);

export const deleteAccountSchema = z
  .object({
    password: passwordInput('password').optional().meta({ description: 'The current password' }),
    endPremium: z.boolean().optional().meta({ description: 'true: the student was told that the paid Premium time left ends with the account (409 PREMIUM_REMAINING)', example: false }),
    googleIdToken: z.string().min(1).max(5000).optional().meta({
      description: 'Instead of the password: the `credential` of a fresh "Sign in with Google" with the Google account linked to this account (required for accounts created with Google that never set a password)',
    }),
  })
  .superRefine((data, ctx) => {
    if (!!data.password === !!data.googleIdToken) {
      ctx.addIssue({ code: 'custom', path: ['password'], message: 'Confirm with your password (or with Google for a Google account)' });
    }
  });

export const deletedResponse = z.object({ deleted: z.literal(true), message: z.string() });
