import { z } from 'zod';
import { emailField, passwordInput, PASSWORD_RULES } from '../common/fields';

export const loginSchema = z.object({
  email: emailField(),
  password: passwordInput().meta({ example: 'Tedix2026' }),
  rememberMe: z.boolean({ error: 'rememberMe must be true or false' }).default(false).meta({
    description: 'true: stay signed in for 30 days after the last use (refresh token kept in persistent storage). false: 24 hours.',
  }),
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
