import { z } from 'zod';
import { emailField, passwordInput, PASSWORD_RULES } from '../common/fields';
import { sessionSchema } from '../common/schemas';
import { guestTokenField } from '../guest/guest.schemas';

export const loginSchema = z.object({
  email: emailField(),
  password: passwordInput().meta({ example: 'Tedix2026' }),
  rememberMe: z.boolean({ error: 'rememberMe must be true or false' }).default(false).meta({
    description: 'true: stay signed in for 30 days after the last use (refresh token kept in persistent storage). false: 24 hours.',
  }),
  guestToken: guestTokenField,
});

export const refreshSchema = z.object({
  refreshToken: z.string({ error: 'Send the refresh token' }).min(1, 'Send the refresh token'),
});

export const forgotPasswordSchema = z.object({ email: emailField() });

export const resetTokenSchema = z.object({
  token: z.string({ error: 'The reset link is incomplete' }).min(1, 'The reset link is incomplete').meta({ description: 'The `token` of the link in the email' }),
});

export const resetPasswordSchema = resetTokenSchema
  .extend({
    password: passwordInput('new password').meta({ description: PASSWORD_RULES, example: 'NewTedix2026' }),
    passwordConfirmation: z.string({ error: 'Repeat the new password' }).meta({ example: 'NewTedix2026' }),
  })
  .superRefine((d, ctx) => {
    if (d.passwordConfirmation !== d.password) ctx.addIssue({ code: 'custom', path: ['passwordConfirmation'], message: "Passwords don't match" });
  });

export const resetTokenInfoSchema = z.object({
  valid: z.literal(true),
  email: z.string().meta({ description: 'Partly hidden, e.g. m***a@example.com', example: 'm***a@example.com' }),
  expiresAt: z.string().meta({ format: 'date-time' }),
});

// ------------------------------------------------------------------ Google

const idTokenField = z
  .string({ error: 'Send the Google ID token' })
  .min(1, 'Send the Google ID token')
  .max(4096, 'The Google ID token is too long')
  .meta({ description: 'The `credential` returned by Google Identity Services (the "Sign in with Google" button or One Tap) for the Web client ID' });

export const googleSignInSchema = z.object({
  idToken: idTokenField,
  rememberMe: z.boolean({ error: 'rememberMe must be true or false' }).default(false).meta({
    description: 'true: stay signed in for 30 days after the last use. false: 24 hours. Also used when the profile screen follows.',
  }),
  guestToken: guestTokenField,
  loginExisting: z.boolean().default(false).meta({
    description:
      'Guest Flow, with guestToken: false (default): an existing Tedix account answers 409 ACCOUNT_ALREADY_EXISTS and nothing changes. ' +
      'true (the student tapped "Log in"): signs in to it and deletes the guest; nothing is added to the account.',
  }),
});

export const googleLinkSchema = z.object({ idToken: idTokenField });

/** What the profile screen can show already (the pending sign-up's details, or the names Google gave). */
const googlePrefillSchema = z.object({
  userName: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  roleId: z.number().int().nullable(),
  countryId: z.number().int().nullable(),
  gradeId: z.number().int().nullable(),
  cityId: z.number().int().nullable(),
  schoolId: z.number().int().nullable(),
  studentPhone: z.string().nullable(),
  parentPhone: z.string().nullable(),
  parentEmail: z.string().nullable(),
  teacherEmail: z.string().nullable(),
  appLanguageId: z.number().int().nullable(),
  notificationsAllowed: z.boolean(),
});

export const googleSignInResponse = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('signed_in'),
    session: sessionSchema.meta({ description: 'The same session as POST /auth/login' }),
  }),
  z.object({
    status: z.literal('profile_required'),
    signupToken: z.string().meta({ description: 'Send it with POST /api/v1/signup/google/complete. Valid 30 minutes; holds no readable data.' }),
    signupTokenExpiresAt: z.string().meta({ format: 'date-time' }),
    email: z.string().meta({ description: 'The Google account email (the account email; it is not editable)' }),
    suggestedUserName: z.string().meta({ description: 'A free user name to prefill', example: 'maria.popescu' }),
    prefill: googlePrefillSchema.meta({ description: 'Values to prefill the profile screen with; the user confirms or changes them' }),
  }),
]);

export const googleLinkResponse = z.object({
  linked: z.literal(true),
  googleEmail: z.string().meta({ description: 'The email of the linked Google account' }),
});
