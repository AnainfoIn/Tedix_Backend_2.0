import { loadEnv } from '../config/env';
import { maskEmail } from './auth/password-reset.service';
import { AppError } from './common/app-error';
import { passwordProblems } from './common/fields';
import { RATE_RULES, RateLimiterService } from './common/rate-limiter.service';
import { parseOrThrow } from './common/validation';
import { flagOf } from './master-data/master-data.service';
import { completeSignupSchema, startSignupSchema } from './signup/signup.schemas';
import { AccessTokenService } from './tokens/access-token.service';
import { SignupTokenService } from './tokens/signup-token.service';
import { hashToken, passwordVersion, randomToken } from './tokens/token-policy';

const env = (extra: Record<string, string> = {}) =>
  loadEnv({ ADMIN_JWT_SECRET: 'admin-secret-admin-secret-admin-secret', DATABASE_URL: 'x', ...extra } as NodeJS.ProcessEnv);
const APP_SECRET = { APP_JWT_SECRET: 'app-secret-app-secret-app-secret-app' };

describe('app API building blocks', () => {
  it('applies the app password rules', () => {
    expect(passwordProblems('Tedix2026')).toEqual([]);
    expect(passwordProblems('short1A')).toEqual(['Password must be at least 8 characters']);
    expect(passwordProblems('lowercase1')).toEqual([]); // uppercase is optional
    expect(passwordProblems('UPPERCASE1')).toEqual([]);
    expect(passwordProblems('12345678')).toEqual(['Password must contain at least one letter']);
    expect(passwordProblems('1234567!')).toEqual(['Password must contain at least one letter']);
    expect(passwordProblems('NoNumbersHere')).toEqual(['Password must contain at least one number']);
    expect(passwordProblems(' Tedix2026')).toEqual(['Password must not start or end with a space']);
    expect(passwordProblems('ășțîâăă1')).toEqual([]); // letters of any alphabet count
    expect(passwordProblems('A1' + 'é'.repeat(36))).toEqual(['Password is too long (at most 72 characters)']); // 74 bytes
    expect(passwordProblems('Maria2024!', 'maria@tedix.test')).toEqual(['Password must not contain your email address']);
    expect(passwordProblems('Ana2024!xy', 'ana@tedix.test')).toEqual([]); // short local parts are not checked
  });

  it('validates and normalises sign-up fields', () => {
    expect(parseOrThrow(startSignupSchema, { email: ' A@B.RO ', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).email).toBe('a@b.ro');
    const ok = parseOrThrow(completeSignupSchema, {
      signupToken: 'st_x', userName: ' Ana ', countryId: '138', gradeId: 4, firstName: 'ana   maria', studentPhone: '+40 (712) 345-678', parentEmail: '', cityId: null,
    });
    expect(ok).toMatchObject({ userName: 'Ana', countryId: 138, firstName: 'ana maria', studentPhone: '+40712345678', notificationsAllowed: false });
    expect(ok.parentEmail).toBeUndefined();
    expect(ok.cityId).toBeUndefined();
    try {
      parseOrThrow(completeSignupSchema, { signupToken: 'st_x', userName: 'A', countryId: 'x', gradeId: -1, notificationsAllowed: 'yes' });
      fail('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect(Object.keys((e as AppError).body().errors!).sort()).toEqual(['countryId', 'gradeId', 'notificationsAllowed', 'userName']);
    }
  });

  it('encrypts the sign-up token and refuses changed or expired ones', () => {
    const tokens = new SignupTokenService(new AccessTokenService(env(APP_SECRET)));
    const { token } = tokens.issue({ email: 'a@b.ro', passwordHash: '$2b$12$abc' });
    expect(tokens.read(token)).toEqual({ email: 'a@b.ro', passwordHash: '$2b$12$abc' });
    expect(token).not.toContain('a@b.ro');
    const raw = Buffer.from(token.slice(3), 'base64url');
    raw[raw.length - 1] ^= 1;
    expect(tokens.read(`st_${raw.toString('base64url')}`)).toBeNull();
    expect(tokens.read('st_')).toBeNull();
    expect(tokens.read(42)).toBeNull();
    const other = new SignupTokenService(new AccessTokenService(env({ APP_JWT_SECRET: 'another-app-secret-another-app-secret' })));
    expect(other.read(token)).toBeNull();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 31 * 60 * 1000);
    expect(tokens.read(token)).toBeNull();
    jest.restoreAllMocks();
  });

  it('answers 503 SERVICE_NOT_CONFIGURED without APP_JWT_SECRET, and checks the secret', () => {
    const access = new AccessTokenService(env());
    expect(() => access.secret()).toThrow(AppError);
    try {
      access.issue(1n, 'sid', 'pv');
    } catch (e) {
      expect((e as AppError).body()).toMatchObject({ statusCode: 503, code: 'SERVICE_NOT_CONFIGURED' });
    }
    expect(() => env({ APP_JWT_SECRET: 'too-short' })).toThrow('at least 32');
    expect(() => env({ APP_JWT_SECRET: 'admin-secret-admin-secret-admin-secret' })).toThrow('must differ');
    expect(env({ ...APP_SECRET, APP_WEB_URL: 'https://tedix.eu/' }).app.webUrl).toBe('https://tedix.eu');
    expect(env(APP_SECRET).app.webUrl).toBe('https://tedix-fe-dev.anainfo.ai');
    expect(() => env({ APP_WEB_URL: 'tedix.eu/x' })).toThrow('APP_WEB_URL');
    expect(() => env({ APP_VERIFY_EMAIL_PATH: 'https://evil.example' })).toThrow('App link path');
    expect(env().mail.transport).toBe('log');
    expect(env({ SMTP_ADDRESS: 'smtp.example' }).mail.transport).toBe('smtp');
  });

  it('answers the verification token only when the Dev-only flag is on, never with a Production web app', () => {
    expect(env().app.exposeVerificationToken).toBe(false);
    expect(env({ APP_EXPOSE_VERIFICATION_TOKEN: 'true' }).app.exposeVerificationToken).toBe(true);
    expect(env({ APP_EXPOSE_VERIFICATION_TOKEN: 'true', APP_WEB_URL: 'http://localhost:3000' }).app.exposeVerificationToken).toBe(true);
    expect(env({ APP_EXPOSE_VERIFICATION_TOKEN: 'false', APP_WEB_URL: 'https://tedix.eu' }).app.exposeVerificationToken).toBe(false);
    expect(() => env({ APP_EXPOSE_VERIFICATION_TOKEN: 'true', APP_WEB_URL: 'https://tedix.eu' })).toThrow('only allowed on Dev');
    expect(() => env({ APP_EXPOSE_VERIFICATION_TOKEN: 'true', APP_WEB_URL: 'https://app.tedix.eu' })).toThrow('only allowed on Dev');
    expect(() => env({ APP_EXPOSE_VERIFICATION_TOKEN: 'true', APP_WEB_URL: 'https://anainfo.ai.evil.com' })).toThrow('only allowed on Dev');
    expect(() => env({ APP_EXPOSE_VERIFICATION_TOKEN: 'yes' })).toThrow('true or false');
  });

  it('reads GOOGLE_CLIENT_ID (the Web client ID) and refuses anything else at startup', () => {
    expect(env().app.googleClientId).toBeNull();
    expect(env({ GOOGLE_CLIENT_ID: ' 123456789012-tedixtestwebclient.apps.googleusercontent.com ' }).app.googleClientId).toBe(
      '123456789012-tedixtestwebclient.apps.googleusercontent.com',
    );
    expect(() => env({ GOOGLE_CLIENT_ID: 'GOCSPX-a-client-secret' })).toThrow(/GOOGLE_CLIENT_ID must be a Google OAuth client ID/);
    expect(() => env({ GOOGLE_CLIENT_ID: 'https://accounts.google.com' })).toThrow(/GOOGLE_CLIENT_ID/);
  });

  it('issues access tokens only it accepts', () => {
    const access = new AccessTokenService(env(APP_SECRET));
    const { token } = access.issue(7n, '11111111-1111-1111-1111-111111111111', 'pv1');
    expect(access.verify(token)).toMatchObject({ sub: '7', typ: 'app_access', sid: '11111111-1111-1111-1111-111111111111', pv: 'pv1' });
    expect(access.verify(token + 'x')).toBeNull();
    expect(new AccessTokenService(env({ APP_JWT_SECRET: 'another-app-secret-another-app-secret' })).verify(token)).toBeNull();
  });

  it('limits by rule and key, and tells how long to wait', () => {
    const rate = new RateLimiterService();
    rate.hit([[RATE_RULES.emailCooldown, 'a']]);
    try {
      rate.hit([[RATE_RULES.emailCooldown, 'a']]);
      fail('should be limited');
    } catch (e) {
      expect((e as AppError).body()).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED', retryAfterSeconds: 60 });
    }
    rate.hit([[RATE_RULES.emailCooldown, 'b']]);
    expect(rate.waitFor(RATE_RULES.emailCooldown, 'a')).toBe(60);
    rate.reset(RATE_RULES.emailCooldown, 'a');
    expect(rate.waitFor(RATE_RULES.emailCooldown, 'a')).toBe(0);
    rate.onModuleDestroy();
  });

  it('hashes tokens and fingerprints passwords', () => {
    const token = randomToken('pr');
    expect(token).toMatch(/^pr_[A-Za-z0-9_-]{43}$/);
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(passwordVersion('$2b$12$a')).not.toBe(passwordVersion('$2b$12$b'));
  });

  it('masks emails and builds flags', () => {
    expect(maskEmail('maria@example.com')).toBe('m***a@example.com');
    expect(maskEmail('al@x.ro')).toBe('a***@x.ro');
    expect(flagOf('ro')).toBe('🇷🇴');
    expect(flagOf('R1')).toBeNull();
  });

});
