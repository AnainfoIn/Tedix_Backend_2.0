import { generateKeyPairSync, KeyObject } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { AppEnv } from '../../config/env';
import { AppError } from '../common/app-error';
import { AccessTokenService } from '../tokens/access-token.service';
import { SignupTokenService } from '../tokens/signup-token.service';
import { GoogleIdTokenService, GoogleKeysService } from './google-id-token.service';

const CLIENT_ID = '123456789012-tedixtestwebclient.apps.googleusercontent.com';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });

const env = (googleClientId: string | null = CLIENT_ID) => ({ app: { googleClientId, jwtSecret: 'x'.repeat(40) } }) as unknown as AppEnv;
const keysWith = (map: Record<string, KeyObject>) => ({ key: async (kid: string) => map[kid] ?? null }) as unknown as GoogleKeysService;

/** A Google-style ID token: RS256, Google issuer, our client ID, one hour, a verified Gmail address. */
function idToken(claims: Record<string, unknown> = {}, opts: { key?: KeyObject; kid?: string; algorithm?: jwt.Algorithm } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    { iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '1098765432101234567890', email: 'Maria.Pop@gmail.com', email_verified: true, given_name: 'Maria', family_name: 'Pop', iat: now, exp: now + 3600, ...claims },
    opts.key ?? privateKey,
    { algorithm: opts.algorithm ?? 'RS256', keyid: opts.kid ?? 'k1' },
  );
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return { status: (e as AppError).getStatus(), code: ((e as AppError).getResponse() as { code: string }).code };
  }
  return null;
};

describe('GoogleIdTokenService', () => {
  const service = new GoogleIdTokenService(env(), keysWith({ k1: publicKey }));

  it('accepts a valid token: Google id, lower-case email, names; Gmail is authoritative', async () => {
    expect(await service.verify(idToken())).toEqual({
      googleId: '1098765432101234567890',
      email: 'maria.pop@gmail.com',
      emailAuthoritative: true,
      givenName: 'Maria',
      familyName: 'Pop',
    });
    // "accounts.google.com" without https is Google's other issuer form.
    expect((await service.verify(idToken({ iss: 'accounts.google.com' }))).googleId).toBe('1098765432101234567890');
  });

  it('is authoritative for Google Workspace (hd = the email domain) only', async () => {
    expect((await service.verify(idToken({ email: 'ana@school.ro', hd: 'school.ro' }))).emailAuthoritative).toBe(true);
    expect((await service.verify(idToken({ email: 'ana@school.ro' }))).emailAuthoritative).toBe(false);
    expect((await service.verify(idToken({ email: 'ana@school.ro', hd: 'other.ro' }))).emailAuthoritative).toBe(false);
  });

  it('refuses tokens for another app, from another issuer, expired, or signed with another key', async () => {
    const invalid = { status: 401, code: 'GOOGLE_TOKEN_INVALID' };
    expect(await code(service.verify(idToken({ aud: '111-otherapp.apps.googleusercontent.com' })))).toEqual(invalid);
    expect(await code(service.verify(idToken({ iss: 'https://evil.example' })))).toEqual(invalid);
    const past = Math.floor(Date.now() / 1000) - 7200;
    expect(await code(service.verify(idToken({ iat: past, exp: past + 3600 })))).toEqual(invalid);
    expect(await code(service.verify(idToken({}, { key: other.privateKey })))).toEqual(invalid);
    expect(await code(service.verify(idToken({}, { kid: 'unknown' })))).toEqual(invalid);
  });

  it('refuses forged tokens: HS256 or no signature, broken text, missing sub or email', async () => {
    const invalid = { status: 401, code: 'GOOGLE_TOKEN_INVALID' };
    const forged = jwt.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '1', email: 'a@gmail.com', email_verified: true }, 'secret', { algorithm: 'HS256', keyid: 'k1' });
    expect(await code(service.verify(forged))).toEqual(invalid);
    const [h, p] = idToken().split('.');
    expect(await code(service.verify(`${h}.${p}.`))).toEqual(invalid);
    expect(await code(service.verify('not-a-token'))).toEqual(invalid);
    expect(await code(service.verify(idToken({ sub: '' })))).toEqual(invalid);
    expect(await code(service.verify(idToken({ email: undefined })))).toEqual(invalid);
    expect(await code(service.verify('x'.repeat(5000)))).toEqual(invalid);
  });

  it('refuses an email Google has not verified', async () => {
    expect(await code(service.verify(idToken({ email_verified: false })))).toEqual({ status: 403, code: 'GOOGLE_EMAIL_NOT_VERIFIED' });
    expect(await code(service.verify(idToken({ email_verified: undefined })))).toEqual({ status: 403, code: 'GOOGLE_EMAIL_NOT_VERIFIED' });
    expect((await service.verify(idToken({ email_verified: 'true' }))).email).toBe('maria.pop@gmail.com');
  });

  it('answers 503 when GOOGLE_CLIENT_ID is not set', async () => {
    expect(await code(new GoogleIdTokenService(env(null), keysWith({ k1: publicKey })).verify(idToken()))).toEqual({ status: 503, code: 'SERVICE_NOT_CONFIGURED' });
  });
});

describe('GoogleKeysService', () => {
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as object), kid: 'k1', alg: 'RS256', use: 'sig' };
  const realFetch = global.fetch;
  afterEach(() => (global.fetch = realFetch));

  const answer = (keys: object[], maxAge = 3600) =>
    jest.fn(async () => new Response(JSON.stringify({ keys }), { status: 200, headers: { 'cache-control': `public, max-age=${maxAge}` } }));

  it('fetches Google keys once and caches them', async () => {
    const fetch = answer([jwk]);
    global.fetch = fetch as unknown as typeof global.fetch;
    const keys = new GoogleKeysService();
    expect((await keys.key('k1'))?.asymmetricKeyType).toBe('rsa');
    await keys.key('k1');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[0] as unknown[])[0]).toBe(GoogleKeysService.CERTS_URL);
  });

  it('asks again for an unknown key id at most once a minute (rotation), and answers null when it stays unknown', async () => {
    const fetch = answer([jwk]);
    global.fetch = fetch as unknown as typeof global.fetch;
    const keys = new GoogleKeysService();
    await keys.key('k1');
    expect(await keys.key('k2')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1); // fetched less than a minute ago
  });

  it('answers 503 GOOGLE_UNAVAILABLE when Google cannot be reached and no keys are cached', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof global.fetch;
    expect(await code(new GoogleKeysService().key('k1'))).toEqual({ status: 503, code: 'GOOGLE_UNAVAILABLE' });
  });
});

describe('Google sign-up token', () => {
  const tokens = new SignupTokenService({ secret: () => 'app-test-secret-app-test-secret-app-test-secret' } as AccessTokenService);

  it('carries the email and Google id, and is not interchangeable with the email sign-up token', () => {
    const g = tokens.issueGoogle({ email: 'maria.pop@gmail.com', googleId: '123' });
    expect(g.token.startsWith('sg_')).toBe(true);
    expect(tokens.readGoogle(g.token)).toEqual({ email: 'maria.pop@gmail.com', googleId: '123' });
    expect(tokens.read(g.token)).toBeNull();
    const e = tokens.issue({ email: 'a@b.ro', passwordHash: '$2b$12$hash' });
    expect(tokens.read(e.token)).toEqual({ email: 'a@b.ro', passwordHash: '$2b$12$hash' });
    expect(tokens.readGoogle(e.token)).toBeNull();
    // An email token re-labelled as a Google one fails too (its own key).
    expect(tokens.readGoogle(`sg_${e.token.slice(3)}`)).toBeNull();
  });

  it('refuses a changed or expired token', () => {
    const g = tokens.issueGoogle({ email: 'maria.pop@gmail.com', googleId: '123' });
    const last = g.token.slice(-2, -1) === 'A' ? 'B' : 'A';
    expect(tokens.readGoogle(g.token.slice(0, -2) + last + g.token.slice(-1))).toBeNull();
    jest.useFakeTimers().setSystemTime(Date.now() + 31 * 60 * 1000);
    expect(tokens.readGoogle(g.token)).toBeNull();
    jest.useRealTimers();
  });
});
