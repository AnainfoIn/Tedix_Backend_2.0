import * as bcrypt from 'bcryptjs';

/**
 * Devise stores bcrypt hashes ("$2a$12$...") in `encrypted_password` with no pepper,
 * so bcryptjs can check and create them. Passwords set here still work in Rails.
 */
export const BCRYPT_COST = 12;

/** Rules for new admin passwords (existing passwords keep working). */
export const PASSWORD_MIN = 10;
/** bcrypt only uses the first 72 bytes; longer passwords would be silently cut. */
export const PASSWORD_MAX_BYTES = 72;

export async function verifyPassword(password: string, encrypted: string | null | undefined): Promise<boolean> {
  if (!password || !encrypted || !encrypted.startsWith('$2')) return false;
  try {
    return await bcrypt.compare(password, encrypted);
  } catch {
    return false;
  }
}

export function hashPassword(password: string, cost = BCRYPT_COST): Promise<string> {
  return bcrypt.hash(password, cost);
}

/**
 * Rules for a new admin password: 10+ characters (at most 72 bytes), at least one letter and
 * one number, no spaces, not containing the admin's email, and confirmed. Stricter than Rails
 * (6 to 20 characters); Rails still accepts these passwords at sign-in.
 */
export function passwordErrors(password: unknown, confirmation: unknown, options: { email?: string | null } = {}): string[] {
  const errors: string[] = [];
  if (typeof password !== 'string' || password.length === 0) {
    errors.push("Password can't be blank");
    return errors;
  }
  if (password.length < PASSWORD_MIN) errors.push(`Password is too short (minimum is ${PASSWORD_MIN} characters)`);
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) errors.push(`Password is too long (maximum is ${PASSWORD_MAX_BYTES} characters)`);
  if (/\s/.test(password)) errors.push('Password must not contain spaces');
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) errors.push('Password must contain at least one letter and one number');
  const email = (options.email ?? '').trim().toLowerCase();
  const local = email.split('@')[0] ?? '';
  const lower = password.toLowerCase();
  if (email && (lower.includes(email) || (local.length >= 4 && lower.includes(local)))) {
    errors.push('Password must not contain the email address');
  }
  if (confirmation === undefined || confirmation === null || confirmation === '') {
    errors.push("Password confirmation can't be blank");
  } else if (confirmation !== password) {
    errors.push("Password confirmation doesn't match with password");
  }
  return errors;
}
