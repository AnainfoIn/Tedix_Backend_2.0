import { z } from 'zod';

/** Shared field rules of the app API (one place, so signup, login and reset agree). */

export const EMAIL_MAX = 60;
export const PASSWORD_MIN = 8;
/** bcrypt only uses the first 72 bytes; longer passwords would be silently cut. */
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_RULES =
  'At least 8 characters with one letter (uppercase or lowercase) and one number; no spaces at the start or end; must not contain your email address.';

export const normalizeEmail = (value: string) => value.trim().toLowerCase();

export const emailField = (label = 'email address') =>
  z
    .string({ error: `Enter your ${label}` })
    .trim()
    .toLowerCase()
    .min(1, `Enter your ${label}`)
    .max(EMAIL_MAX, `The ${label} is too long (at most ${EMAIL_MAX} characters)`)
    .email(`Enter a valid ${label}`)
    .meta({ example: 'maria.popescu@example.com' });

/** Problems with a new password (empty list when it's fine). Same rules as the app's sign-up screen, plus a few. */
export function passwordProblems(password: string, email?: string | null): string[] {
  const problems: string[] = [];
  if (password.length < PASSWORD_MIN) problems.push(`Password must be at least ${PASSWORD_MIN} characters`);
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) problems.push(`Password is too long (at most ${PASSWORD_MAX_BYTES} characters)`);
  if (!/\p{L}/u.test(password)) problems.push('Password must contain at least one letter');
  if (!/\d/.test(password)) problems.push('Password must contain at least one number');
  if (password !== password.trim()) problems.push('Password must not start or end with a space');
  const mail = (email ?? '').trim().toLowerCase();
  const local = mail.split('@')[0] ?? '';
  const lower = password.toLowerCase();
  if (mail && (lower.includes(mail) || (local.length >= 4 && lower.includes(local)))) problems.push('Password must not contain your email address');
  return problems;
}

export const passwordInput = (label = 'password') =>
  z.string({ error: `Enter a ${label}` }).min(1, `Enter a ${label}`).max(200, 'Password is too long').meta({ format: 'password' });

/**
 * Adds the password rules and the confirmation check to an object schema with `password` and
 * `passwordConfirmation` (and optionally `email`).
 */
export function withNewPassword<T extends z.ZodObject<{ password: z.ZodString; passwordConfirmation: z.ZodString }>>(schema: T, emailOf?: (data: z.output<T>) => string | undefined) {
  return schema.superRefine((data, ctx) => {
    const value = data as unknown as { password: string; passwordConfirmation: string };
    for (const message of passwordProblems(value.password, emailOf?.(data as z.output<T>))) ctx.addIssue({ code: 'custom', path: ['password'], message });
    if (value.passwordConfirmation !== value.password) ctx.addIssue({ code: 'custom', path: ['passwordConfirmation'], message: "Passwords don't match" });
  });
}

/** User name: as Rails (2-20 characters: letters, numbers, spaces and _ . ' -). */
export const USER_NAME_PATTERN = /^[\p{L}\p{N}\s_.'-]+$/u;
export const userNameField = z
  .string({ error: 'Enter a user name' })
  .trim()
  .min(2, 'User name must be at least 2 characters')
  .max(20, 'User name must be at most 20 characters')
  .regex(USER_NAME_PATTERN, "User name can only contain letters, numbers, spaces and _ . ' -")
  .meta({ example: 'maria.p' });

/** First / last name: 2-20 letters (any alphabet, so ă, ș, ț, á, ö... work), spaces, hyphens and apostrophes. */
export const personNameField = (label: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .min(2, `${label} must be at least 2 characters`)
        .max(20, `${label} must be at most 20 characters`)
        .regex(/^[\p{L}][\p{L}\p{M} '-]*$/u, `${label} can only contain letters, spaces, hyphens and apostrophes`),
    );

/** Phone in international form, e.g. +40712345678 (spaces, dashes and brackets are removed). */
export const phoneField = (label: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s().-]/g, ''))
    .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, `${label} must be an international number, e.g. +40712345678`))
    .meta({ example: '+40712345678' });

/** Optional text field: empty strings and null count as "not given". */
export const optional = <S extends z.ZodType>(schema: S) =>
  z.preprocess((v) => (v === '' || v === null || (typeof v === 'string' && !v.trim()) ? undefined : v), schema.optional());

export const idField = (label: string) =>
  z.coerce
    .number({ error: `Choose a ${label}` })
    .int(`Choose a ${label}`)
    .positive(`Choose a ${label}`)
    .meta({ example: 1 });
