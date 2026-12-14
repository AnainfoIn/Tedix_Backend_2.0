/**
 * End-to-end tests of Google sign-in (/api/v1/auth/google, /signup/google/complete, /auth/google/link)
 * against a real Postgres. Google itself is replaced by a local RSA key: tokens are signed here and
 * GoogleKeysService answers its public key, so every check of the real verifier still runs.
 * Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { generateKeyPairSync } from 'crypto';
import { readFileSync } from 'fs';
import * as jwt from 'jsonwebtoken';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GoogleKeysService } from '../src/app-api/auth/google-id-token.service';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { MailService } from '../src/mail/mail.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
const CLIENT_ID = '123456789012-tedixtestwebclient.apps.googleusercontent.com';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

/** Splits a SQL file into statements, keeping $$ ... $$ blocks whole. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let inDollar = false;
  for (const line of sql.replace(/^\s*--.*$/gm, '').split('\n')) {
    current += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inDollar = !inDollar;
    if (!inDollar && line.trim().endsWith(';')) {
      const s = current.trim().replace(/;$/, '').trim();
      if (s && !/^(BEGIN|COMMIT|SET LOCAL)/i.test(s)) out.push(s);
      current = '';
    }
  }
  return out;
}

/** A Google ID token for the Web client ID, as Google Identity Services returns it. */
function googleToken(sub: string, email: string, claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    { iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub, email, email_verified: true, given_name: 'Ioana', family_name: 'Marin', iat: now, exp: now + 3600, ...claims },
    privateKey,
    { algorithm: 'RS256', keyid: 'test-key' },
  );
}

jest.setTimeout(30_000);

describeDb('Google sign-in (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mail: MailService;
  let rate: RateLimiterService;
  const ids: Record<string, number> = {};

  const api = () => request(app.getHttpServer());
  const one = async <T>(sql: string, ...values: unknown[]): Promise<T> => (await prisma.$queryRawUnsafe<T[]>(sql, ...values))[0];
  const accountOf = (email: string) =>
    one<{ id: bigint; activated: boolean; type: string; password_source: string; password_digest: string; login_count: number }>(
      'SELECT id, activated, type, password_source, password_digest, login_count FROM accounts WHERE LOWER(email) = $1',
      email,
    );
  const links = (googleId: string) => prisma.$queryRawUnsafe<{ account_id: bigint }[]>(`SELECT account_id FROM social_identities WHERE provider = 'google' AND unique_auth_id = $1`, googleId);
  const profile = { countryId: 0, gradeId: 0 };
  const forgetLimits = () => (rate as unknown as { buckets: Map<string, unknown> }).buckets.clear();

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
    prisma = new PrismaClient({ datasourceUrl: DB });
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await prisma.$executeRawUnsafe(s);
    await prisma.$executeRawUnsafe('CREATE UNIQUE INDEX index_accounts_on_email ON accounts (email)');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'changes', '006-app-auth-tokens', 'up.sql'), 'utf8'))) await prisma.$executeRawUnsafe(s);

    const now = 'now()';
    await prisma.$executeRawUnsafe(`INSERT INTO roles (name, created_at, updated_at) VALUES ('Admin', ${now}, ${now}), ('Teacher', ${now}, ${now}), ('Student', ${now}, ${now})`);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_language_options_languages (name, language_code, emoji_flag, created_at, updated_at) VALUES ('Romanian', 'ROU', '🇷🇴', ${now}, ${now})`);
    await prisma.$executeRawUnsafe(`INSERT INTO account_block_countries (name, alpha2, alpha3, country_code, created_at, updated_at) VALUES ('Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    ids.RO = Number((await one<{ id: bigint }>('SELECT id FROM account_block_countries')).id);
    await prisma.$executeRawUnsafe(`INSERT INTO categories (name, country_id, position, created_at, updated_at) VALUES ('9', ${ids.RO}, 1, ${now}, ${now})`);
    ids.grade9 = Number((await one<{ id: bigint }>('SELECT id FROM categories')).id);
    ids.Student = Number((await one<{ id: bigint }>(`SELECT id FROM roles WHERE name = 'Student'`)).id);
    profile.countryId = ids.RO;
    profile.gradeId = ids.grade9;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GoogleKeysService)
      .useValue({ key: async (kid: string) => (kid === 'test-key' ? publicKey : null) })
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    mail = app.get(MailService);
    rate = app.get(RateLimiterService);
  });

  beforeEach(() => forgetLimits());

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('new user: profile screen first (nothing created), then a verified Google account that signs in', async () => {
    const token = googleToken('g-new-1', 'Ioana.Marin@gmail.com');
    const first = (await api().post('/api/v1/auth/google').send({ idToken: token }).expect(200)).body.data;
    expect(first).toMatchObject({ status: 'profile_required', email: 'ioana.marin@gmail.com', suggestedUserName: 'ioana.marin' });
    expect(first.signupToken).toMatch(/^sg_/);
    expect(first.prefill).toMatchObject({ firstName: 'Ioana', lastName: 'Marin', userName: null, countryId: null, notificationsAllowed: false });
    expect(await accountOf('ioana.marin@gmail.com')).toBeUndefined();

    const mailsBefore = mail.sent.length;
    const done = await api()
      .post('/api/v1/signup/google/complete')
      .send({ signupToken: first.signupToken, userName: 'ioana.m', ...profile, firstName: 'Ioana', rememberMe: true })
      .expect(201);
    expect(done.body.data).toMatchObject({ tokenType: 'Bearer', rememberMe: true, user: { email: 'ioana.marin@gmail.com', userName: 'ioana.m', loginCount: 1 } });
    expect(mail.sent.length).toBe(mailsBefore); // no verification email: Google verified the address
    const account = await accountOf('ioana.marin@gmail.com');
    expect(account).toMatchObject({ activated: true, type: 'SocialAccount', password_source: 'social_auto' });
    expect((await links('g-new-1')).map((l) => l.account_id)).toEqual([account.id]);

    // Next time: signed in at once, with the sign-in effects.
    const again = (await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-new-1', 'ioana.marin@gmail.com') }).expect(200)).body.data;
    expect(again.status).toBe('signed_in');
    expect(again.session.user).toMatchObject({ email: 'ioana.marin@gmail.com', loginCount: 2 });
    await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${again.session.accessToken}`).expect(200);
    // No password to sign in with (Rails' social_auto), and the same Google account is linked once.
    const login = await api().post('/api/v1/auth/login').send({ email: 'ioana.marin@gmail.com', password: 'Tedix2026' }).expect(403);
    expect(login.body.code).toBe('PASSWORD_LOGIN_NOT_AVAILABLE');
    expect(await links('g-new-1')).toHaveLength(1);
    // The token can't be used twice to make a second account.
    const twice = await api().post('/api/v1/signup/google/complete').send({ signupToken: first.signupToken, userName: 'ioana.x', ...profile }).expect(409);
    expect(twice.body.code).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('a verified email account with a Gmail address: linked and signed in, its password still works', async () => {
    const start = await api().post('/api/v1/signup/start').send({ email: 'dan.pop@gmail.com', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).expect(200);
    await api().post('/api/v1/signup/complete').send({ signupToken: start.body.data.signupToken, userName: 'dan.pop', ...profile }).expect(201);
    const link = [...mail.sent].reverse().find((m) => m.to === 'dan.pop@gmail.com')!.text.match(/token=([^\s&]+)/)![1];
    await api().post('/api/v1/signup/verify-email').send({ token: link }).expect(200);

    const res = (await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-dan', 'dan.pop@gmail.com') }).expect(200)).body.data;
    expect(res.status).toBe('signed_in');
    const account = await accountOf('dan.pop@gmail.com');
    expect(account).toMatchObject({ type: 'EmailAccount', password_source: 'user_set' });
    expect((await links('g-dan')).map((l) => l.account_id)).toEqual([account.id]);
    await api().post('/api/v1/auth/login').send({ email: 'dan.pop@gmail.com', password: 'Tedix2026' }).expect(200);
  });

  it('a verified account with a non-Gmail address is not linked by email: password first, then link', async () => {
    const start = await api().post('/api/v1/signup/start').send({ email: 'ana@school.ro', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).expect(200);
    await api().post('/api/v1/signup/complete').send({ signupToken: start.body.data.signupToken, userName: 'ana.s', ...profile }).expect(201);
    const link = [...mail.sent].reverse().find((m) => m.to === 'ana@school.ro')!.text.match(/token=([^\s&]+)/)![1];
    await api().post('/api/v1/signup/verify-email').send({ token: link }).expect(200);

    const refused = await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-ana', 'ana@school.ro') }).expect(409);
    expect(refused.body.code).toBe('GOOGLE_LINK_NEEDS_PASSWORD');
    expect(await links('g-ana')).toHaveLength(0);
    // Google Workspace (hd = the domain) is authoritative: that one would link. Here: link after the password.
    const session = (await api().post('/api/v1/auth/login').send({ email: 'ana@school.ro', password: 'Tedix2026' }).expect(200)).body.data;
    const linked = await api().post('/api/v1/auth/google/link').set('Authorization', `Bearer ${session.accessToken}`).send({ idToken: googleToken('g-ana', 'ana@school.ro') }).expect(200);
    expect(linked.body.data).toEqual({ linked: true, googleEmail: 'ana@school.ro' });
    expect((await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-ana', 'ana@school.ro') }).expect(200)).body.data.status).toBe('signed_in');

    // The same Google account can't be linked to another Tedix account; without sign-in, linking is refused.
    const other = (await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-new-1', 'ioana.marin@gmail.com') }).expect(200)).body.data.session;
    const inUse = await api().post('/api/v1/auth/google/link').set('Authorization', `Bearer ${other.accessToken}`).send({ idToken: googleToken('g-ana', 'ana@school.ro') }).expect(409);
    expect(inUse.body.code).toBe('GOOGLE_ACCOUNT_IN_USE');
    await api().post('/api/v1/auth/google/link').send({ idToken: googleToken('g-ana', 'ana@school.ro') }).expect(401);
  });

  it('a sign-up waiting for email verification: its details are kept as a prefill, its password and link stop working', async () => {
    const start = await api().post('/api/v1/signup/start').send({ email: 'radu.ilie@gmail.com', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).expect(200);
    await api()
      .post('/api/v1/signup/complete')
      .send({ signupToken: start.body.data.signupToken, userName: 'radu.i', firstName: 'Radu', parentPhone: '+40722123456', ...profile })
      .expect(201);
    const pending = await accountOf('radu.ilie@gmail.com');
    const oldLink = [...mail.sent].reverse().find((m) => m.to === 'radu.ilie@gmail.com')!.text.match(/token=([^\s&]+)/)![1];

    const res = (await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-radu', 'radu.ilie@gmail.com') }).expect(200)).body.data;
    expect(res.status).toBe('profile_required');
    expect(res.suggestedUserName).toBe('radu.i');
    expect(res.prefill).toMatchObject({ userName: 'radu.i', firstName: 'Radu', parentPhone: '+40722123456', countryId: ids.RO, gradeId: ids.grade9, roleId: ids.Student });
    // Nothing changed yet.
    expect(await accountOf('radu.ilie@gmail.com')).toEqual(pending);

    const { userName, firstName, parentPhone, countryId, gradeId } = res.prefill; // the screen shows them; the user confirms
    const done = await api().post('/api/v1/signup/google/complete').send({ signupToken: res.signupToken, userName, firstName, parentPhone, countryId, gradeId }).expect(201);
    expect(done.body.data.user).toMatchObject({ email: 'radu.ilie@gmail.com', userName: 'radu.i', firstName: 'Radu' });
    const after = await accountOf('radu.ilie@gmail.com');
    expect(after).toMatchObject({ id: pending.id, activated: true, type: 'SocialAccount', password_source: 'social_auto' });
    expect(after.password_digest).not.toBe(pending.password_digest);
    const p = await one<{ parent_phone: string; user_name: string }>('SELECT parent_phone, user_name FROM bx_block_profile_profiles WHERE account_id = $1', pending.id);
    expect(p).toEqual({ parent_phone: '+40722123456', user_name: 'radu.i' });
    expect((await api().post('/api/v1/auth/login').send({ email: 'radu.ilie@gmail.com', password: 'Tedix2026' }).expect(403)).body.code).toBe('PASSWORD_LOGIN_NOT_AVAILABLE');
    expect((await api().post('/api/v1/signup/verify-email').send({ token: oldLink }).expect(409)).body.code).toBe('EMAIL_ALREADY_VERIFIED');
    expect(await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM accounts WHERE LOWER(email) = 'radu.ilie@gmail.com'`)).toEqual({ n: 1 });
  });

  it('a Rails Google account without a profile: the profile screen, then signed in (no second account or link)', async () => {
    const [{ id }] = await prisma.$queryRawUnsafe<{ id: bigint }[]>(
      `INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, password_source, login_count, created_at, updated_at)
       VALUES ('old.rails@gmail.com', 'x', true, 'SocialAccount', ${ids.Student}, (SELECT id FROM bx_block_language_options_languages LIMIT 1), 0, 'social_auto', 3, now(), now()) RETURNING id`,
    );
    await prisma.$executeRawUnsafe(`INSERT INTO social_identities (account_id, provider, unique_auth_id, created_at, updated_at) VALUES (${id}, 'google', 'g-rails', now(), now())`);
    const res = (await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-rails', 'old.rails@gmail.com') }).expect(200)).body.data;
    expect(res.status).toBe('profile_required');
    const done = await api().post('/api/v1/signup/google/complete').send({ signupToken: res.signupToken, userName: 'old.rails', ...profile }).expect(201);
    expect(done.body.data.user).toMatchObject({ id: Number(id), userName: 'old.rails', loginCount: 4 });
    expect(await links('g-rails')).toHaveLength(1);
    expect(await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM accounts WHERE LOWER(email) = 'old.rails@gmail.com'`)).toEqual({ n: 1 });
  });

  it('refuses bad tokens, unverified Google emails, suspended accounts and foreign sign-up tokens', async () => {
    const code = async (body: object, status: number) => (await api().post('/api/v1/auth/google').send(body).expect(status)).body.code;
    expect(await code({ idToken: googleToken('g-x', 'x@gmail.com', { aud: '111-other.apps.googleusercontent.com' }) }, 401)).toBe('GOOGLE_TOKEN_INVALID');
    expect(await code({ idToken: googleToken('g-x', 'x@gmail.com', { exp: Math.floor(Date.now() / 1000) - 600 }) }, 401)).toBe('GOOGLE_TOKEN_INVALID');
    expect(await code({ idToken: jwt.sign({ sub: 'g-x', email: 'x@gmail.com', email_verified: true, aud: CLIENT_ID, iss: 'accounts.google.com' }, 'guess', { keyid: 'test-key' }) }, 401)).toBe('GOOGLE_TOKEN_INVALID');
    expect(await code({ idToken: googleToken('g-x', 'x@gmail.com', { email_verified: false }) }, 403)).toBe('GOOGLE_EMAIL_NOT_VERIFIED');
    expect(await code({}, 422)).toBe('VALIDATION_FAILED');

    await prisma.$executeRawUnsafe(`UPDATE accounts SET status = 1 WHERE email = 'dan.pop@gmail.com'`);
    expect(await code({ idToken: googleToken('g-dan', 'dan.pop@gmail.com') }, 403)).toBe('ACCOUNT_DISABLED');
    await prisma.$executeRawUnsafe(`UPDATE accounts SET status = 0 WHERE email = 'dan.pop@gmail.com'`);

    const emailToken = (await api().post('/api/v1/signup/start').send({ email: 'z@gmail.com', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).expect(200)).body.data.signupToken;
    const foreign = await api().post('/api/v1/signup/google/complete').send({ signupToken: emailToken, userName: 'zed', ...profile }).expect(400);
    expect(foreign.body.code).toBe('SIGNUP_TOKEN_INVALID');
  });

  it('two Google sign-ups at once make one account and one link', async () => {
    const res = (await api().post('/api/v1/auth/google').send({ idToken: googleToken('g-twice', 'twice@gmail.com') }).expect(200)).body.data;
    const send = () => api().post('/api/v1/signup/google/complete').send({ signupToken: res.signupToken, userName: 'twice', ...profile });
    const statuses = (await Promise.all([send(), send()])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM accounts WHERE email = 'twice@gmail.com'`)).toEqual({ n: 1 });
    expect(await links('g-twice')).toHaveLength(1);
  });
});
