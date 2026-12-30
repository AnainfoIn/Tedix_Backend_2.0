import { z } from 'zod';
import { emailField, idField, optional, passwordInput, PASSWORD_RULES, personNameField, phoneField, userNameField, withNewPassword } from '../common/fields';
import { guestTokenField } from '../guest/guest.schemas';

export const startSignupSchema = withNewPassword(
  z.object({
    email: emailField(),
    password: passwordInput().meta({ description: PASSWORD_RULES, example: 'Tedix2026' }),
    passwordConfirmation: z.string({ error: 'Repeat the password' }).meta({ example: 'Tedix2026' }),
  }),
  (d) => d.email,
);

export const startSignupResponse = z.object({
  signupToken: z.string().meta({ description: 'Send it with POST /api/v1/signup/complete. Valid 30 minutes; holds no readable data.' }),
  signupTokenExpiresAt: z.string().meta({ format: 'date-time' }),
  email: z.string(),
  suggestedUserName: z.string().meta({ description: 'A free user name from the email, to prefill the second screen', example: 'maria.popescu' }),
});

/** The profile of sign-up screen 2 (email and Google sign-up alike). */
const profileFields = {
  roleId: optional(idField('role')).meta({ description: 'Optional: Student is used when missing. Only roles with signupEnabled are accepted.' }),
  userName: userNameField,
  countryId: idField('country'),
  gradeId: idField('grade').meta({ description: 'From GET /api/v1/countries/{countryId}/grades' }),
  cityId: optional(idField('city')),
  schoolId: optional(idField('school')).meta({ description: 'Needs cityId; the school must be in that city' }),
  firstName: optional(personNameField('First name')),
  lastName: optional(personNameField('Last name')),
  studentPhone: optional(phoneField('Student phone')),
  parentPhone: optional(phoneField('Parent phone')),
  parentEmail: optional(emailField('parent email')),
  teacherEmail: optional(emailField('teacher email')),
  appLanguageId: optional(idField('language')).meta({ description: 'The language chosen in the app; the default language (Romanian) when missing' }),
  notificationsAllowed: z.boolean({ error: 'notificationsAllowed must be true or false' }).default(false).meta({
    description: 'The Allow / Block choice on the sign-up screen: the Notifications switch of Settings. Off stops new competitions, reminders and news',
  }),
};
const schoolNeedsCity = (d: { schoolId?: number; cityId?: number }, ctx: z.RefinementCtx) => {
  if (d.schoolId && !d.cityId) ctx.addIssue({ code: 'custom', path: ['cityId'], message: 'Choose the city of the school' });
};

export const completeSignupSchema = z
  .object({
    signupToken: z.string({ error: 'The sign-up session is missing: start again' }).min(1, 'The sign-up session is missing: start again'),
    ...profileFields,
    guestToken: guestTokenField,
  })
  .superRefine(schoolNeedsCity);

/** Google sign-up: the same profile screen, with the `signupToken` of POST /auth/google. Signs the user in. */
export const completeGoogleSignupSchema = z
  .object({
    signupToken: z
      .string({ error: 'The sign-up session is missing: sign in with Google again' })
      .min(1, 'The sign-up session is missing: sign in with Google again')
      .meta({ description: 'The `signupToken` of POST /api/v1/auth/google (status profile_required). Valid 30 minutes.' }),
    ...profileFields,
    rememberMe: z.boolean({ error: 'rememberMe must be true or false' }).default(false).meta({ description: 'Keep the user signed in for 30 days' }),
    guestToken: guestTokenField,
  })
  .superRefine(schoolNeedsCity);

export const completeSignupResponse = z.object({
  email: z.string(),
  verificationEmailSent: z.boolean().meta({ description: 'false when the email could not be sent right now: offer "send it again"' }),
  resendAvailableInSeconds: z.number().int(),
  guestProgressKept: z.boolean().optional().meta({ description: 'Sent with guestToken: true when the guest account became this account (its progress is kept)' }),
  verificationToken: z
    .string()
    .optional()
    .meta({ description: 'DEV ONLY (APP_EXPOSE_VERIFICATION_TOKEN=true): the token of the emailed link, for POST /api/v1/signup/verify-email. Never sent in Production.' }),
});

export const verifyEmailSchema = z.object({
  token: z.string({ error: 'The verification link is incomplete' }).min(1, 'The verification link is incomplete').meta({ description: 'The `token` of the link in the email' }),
  rememberMe: z.boolean().default(false).meta({ description: 'Keep the user signed in for 30 days' }),
});

export const resendVerificationSchema = z.object({ email: emailField() });
