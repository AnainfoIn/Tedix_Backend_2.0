/**
 * End-to-end tests of account editing (/api/v1/me PATCH, /me/email-change, /auth/email-change/*, /me/password, /me/delete)
 * against a real Postgres with changes 006 and 015. Google is replaced by a local RSA key, as in google-login.e2e-spec.ts.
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
/** bcrypt of "secret123". */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';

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

function googleToken(sub: string, email: string) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    { iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub, email, email_verified: true, iat: now, exp: now + 3600 },
    privateKey,
    { algorithm: 'RS256', keyid: 'test-key' },
  );
}

jest.setTimeout(30_000);

describeDb('Account editing (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mail: MailService;
  let rate: RateLimiterService;
  const ids: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const forgetLimits = () => (rate as unknown as { buckets: Map<string, unknown> }).buckets.clear();
  const lastMail = (to: string) => [...mail.sent].reverse().find((m) => m.to === to);
  const linkIn = (to: string) => lastMail(to)!.text.match(/token=([^\s&]+)/)![1];

  async function login(email: string, password = 'secret123') {
    const r = await http().post('/api/v1/auth/login').send({ email, password });
    if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data as { accessToken: string; refreshToken: string };
  }
  const as = (token: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
    patch: (url: string, body: object) => http().patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
    post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
    del: (url: string) => http().delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  });

  /** An account with a profile; returns its id. */
  async function student(key: string, extra: { passwordSource?: string; phone?: string; parentVerified?: boolean } = {}) {
    const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, password_source, created_at, updated_at)
      VALUES ('${key}@tedix.test', '${HASH}', true, 'EmailAccount', ${ids.Student}, ${ids.ro}, 0, 120, ${extra.passwordSource ? `'${extra.passwordSource}'` : 'NULL'}, now(), now()) RETURNING id`);
    ids[key] = Number(a.id);
    await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, display_name, first_name, last_name, phone, parent_phone, parent_email, parent_verified,
        country_id, country, category_id, grade, city_id, city, school_id, school, daily_notification, created_at, updated_at)
      VALUES (${a.id}, '${key}', '${key}', 'Maria', 'Popescu', '${extra.phone ?? '+40712345678'}', '+40712345679', 'parent.${key}@example.com', ${extra.parentVerified ?? false},
        ${ids.RO}, 'Romania', ${ids.g9}, '9', ${ids.cluj}, 'Cluj', ${ids.sch1}, 'Liceul 1', true, now(), now())`);
    return ids[key];
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
    delete process.env.STRIPE_SECRET_KEY;
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    await x('CREATE UNIQUE INDEX index_accounts_on_email ON accounts (email)');
    for (const change of ['006-app-auth-tokens', '015-account-edit']) {
      for (const s of statements(readFileSync(join(ROOT, 'db', 'changes', change, 'up.sql'), 'utf8'))) await x(s);
    }

    const one = async (sql: string) => Number((await q<{ id: bigint }>(sql))[0].id);
    await x(`INSERT INTO roles (name, created_at, updated_at) VALUES ('Admin', now(), now()), ('Student', now(), now())`);
    ids.Student = await one(`SELECT id FROM roles WHERE name = 'Student'`);
    ids.ro = await one(`INSERT INTO bx_block_language_options_languages (name, language_code, emoji_flag, created_at, updated_at) VALUES ('Romanian', 'ROU', 'x', now(), now()) RETURNING id`);
    ids.en = await one(`INSERT INTO bx_block_language_options_languages (name, language_code, emoji_flag, created_at, updated_at) VALUES ('English', 'GBR', 'x', now(), now()) RETURNING id`);
    ids.RO = await one(`INSERT INTO account_block_countries (name, alpha2, alpha3, country_code, created_at, updated_at) VALUES ('Romania', 'RO', 'ROU', '40', now(), now()) RETURNING id`);
    ids.MD = await one(`INSERT INTO account_block_countries (name, alpha2, alpha3, country_code, created_at, updated_at) VALUES ('Moldova', 'MD', 'MDA', '373', now(), now()) RETURNING id`);
    ids.g9 = await one(`INSERT INTO categories (name, country_id, created_at, updated_at) VALUES ('9', ${ids.RO}, now(), now()) RETURNING id`);
    ids.g10 = await one(`INSERT INTO categories (name, country_id, created_at, updated_at) VALUES ('10', ${ids.RO}, now(), now()) RETURNING id`);
    ids.md9 = await one(`INSERT INTO categories (name, country_id, created_at, updated_at) VALUES ('Clasa 9', ${ids.MD}, now(), now()) RETURNING id`);
    ids.cluj = await one(`INSERT INTO account_block_cities (name, country_id, created_at, updated_at) VALUES ('Cluj', ${ids.RO}, now(), now()) RETURNING id`);
    ids.iasi = await one(`INSERT INTO account_block_cities (name, country_id, created_at, updated_at) VALUES ('Iasi', ${ids.RO}, now(), now()) RETURNING id`);
    ids.sch1 = await one(`INSERT INTO account_block_schools (name, city_id, created_at, updated_at) VALUES ('Liceul 1', ${ids.cluj}, now(), now()) RETURNING id`);
    ids.sch2 = await one(`INSERT INTO account_block_schools (name, city_id, created_at, updated_at) VALUES ('Liceul Iasi', ${ids.iasi}, now(), now()) RETURNING id`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('boss@tedix.test', '${HASH}', 1, now(), now())`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GoogleKeysService)
      .useValue({ key: async (kid: string) => (kid === 'test-key' ? publicKey : null) })
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    mail = app.get(MailService);
    rate = app.get(RateLimiterService);
  }, 120_000);

  beforeEach(() => forgetLimits());

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // ------------------------------------------------------------------ profile

  it('profile: saving the form unchanged works on old data; only changes are checked and written', async () => {
    await student('ana', { phone: '0712345678', parentVerified: true });
    await student('ben');
    const ana = as((await login('ana@tedix.test')).accessToken);
    const me = (await ana.get('/me').expect(200)).body.data;
    expect(me).toMatchObject({ phone: '0712345678', pendingEmailChange: null, school: { id: ids.sch1 } });

    // The whole form as it is: nothing changes, nothing fails (the old phone has no "+").
    const form = {
      userName: me.userName, firstName: me.firstName, lastName: me.lastName, phone: me.phone, parentPhone: me.parentPhone,
      parentEmail: me.parentEmail, teacherEmail: me.teacherEmail, countryId: ids.RO, gradeId: ids.g9, cityId: ids.cluj, schoolId: ids.sch1,
    };
    const same = await ana.patch('/me', form).expect(200);
    expect(same.body.data.changed).toEqual([]);
    expect((await q(`SELECT parent_verified FROM bx_block_profile_profiles WHERE account_id = ${ids.ana}`))[0].parent_verified).toBe(true);

    // Bad values: every field reported; nothing written.
    const bad = await ana.patch('/me', { ...form, phone: '0799', lastName: 'X', parentEmail: 'ANA@tedix.test', email: 'new@tedix.test', hacker: 1 }).expect(422);
    expect(Object.keys(bad.body.errors).sort()).toEqual(['email', 'hacker', 'lastName', 'parentEmail', 'phone']);
    expect(bad.body.errors.email[0]).toMatch(/email-change/);

    // A taken user name (case-insensitive) gets a suggestion.
    const taken = await ana.patch('/me', { userName: 'BEN' }).expect(409);
    expect(taken.body).toMatchObject({ code: 'USER_NAME_TAKEN' });

    // Real changes: names follow the ids, display_name follows the user name, the parent confirmation is reset.
    const saved = await ana.patch('/me', { ...form, userName: 'ana.m', lastName: '  Șerban ', phone: '+40 711 000 111', parentPhone: '+40711000222', teacherEmail: '', notificationsAllowed: false, appLanguageId: ids.en, gradeId: ids.g10 }).expect(200);
    expect(saved.body.data.changed.sort()).toEqual(['appLanguageId', 'gradeId', 'lastName', 'notificationsAllowed', 'parentPhone', 'phone', 'userName']);
    expect(saved.body.data.profile).toMatchObject({ userName: 'ana.m', lastName: 'Șerban', phone: '+40711000111', grade: { id: ids.g10, name: '10' }, notificationsAllowed: false, appLanguage: { id: ids.en } });
    const [row] = await q(`SELECT display_name, grade, parent_verified, teacher_email FROM bx_block_profile_profiles WHERE account_id = ${ids.ana}`);
    expect(row).toEqual({ display_name: 'ana.m', grade: '10', parent_verified: false, teacher_email: null });
  });

  it('profile: country, grade, city and school fit together', async () => {
    const ana = as((await login('ana@tedix.test')).accessToken);
    expect((await ana.patch('/me', { countryId: ids.MD }).expect(422)).body.errors.gradeId).toEqual(['Choose a grade of the new country']);
    expect((await ana.patch('/me', { schoolId: ids.sch2 }).expect(422)).body.errors.schoolId[0]).toMatch(/selected city/);
    // A new city clears the old city's school; a school of that city is accepted.
    expect((await ana.patch('/me', { cityId: ids.iasi }).expect(200)).body.data.profile).toMatchObject({ city: { id: ids.iasi, name: 'Iasi' }, school: null });
    expect((await ana.patch('/me', { schoolId: ids.sch2 }).expect(200)).body.data.profile.school).toEqual({ id: ids.sch2, name: 'Liceul Iasi' });
    // A new country with its grade: the Romanian city and school are cleared; the Rails names follow.
    const moved = (await ana.patch('/me', { countryId: ids.MD, gradeId: ids.md9 }).expect(200)).body.data.profile;
    expect(moved).toMatchObject({ country: { id: ids.MD }, grade: { id: ids.md9 }, city: null, school: null });
    const [row] = await q(`SELECT country, app_country_id, city, school_id FROM bx_block_profile_profiles WHERE account_id = ${ids.ana}`);
    expect(row).toEqual({ country: 'Moldova', app_country_id: ids.MD, city: null, school_id: null });
  });

  // ------------------------------------------------------------------ email change

  it('email change: checks, link to the new address, old email works until confirmed, then every session ends', async () => {
    await student('cara');
    const s1 = await login('cara@tedix.test');
    const s2 = await login('cara@tedix.test'); // a second device
    const cara = as(s1.accessToken);
    expect((await cara.post('/me/email-change', { newEmail: 'new.cara@tedix.test', currentPassword: 'wrong' }).expect(422)).body.code).toBe('WRONG_PASSWORD');
    expect((await cara.post('/me/email-change', { newEmail: 'CARA@tedix.test', currentPassword: 'secret123' }).expect(422)).body.code).toBe('SAME_EMAIL');
    expect((await cara.post('/me/email-change', { newEmail: 'ben@tedix.test', currentPassword: 'secret123' }).expect(409)).body.code).toBe('EMAIL_IN_USE');
    expect((await cara.post('/me/email-change', { newEmail: 'boss@tedix.test', currentPassword: 'secret123' }).expect(409)).body.code).toBe('EMAIL_IN_USE');

    // A password reset link mailed to the old address before the change.
    await http().post('/api/v1/auth/password/forgot').send({ email: 'cara@tedix.test' }).expect(202);
    const resetLink = linkIn('cara@tedix.test');

    const asked = (await cara.post('/me/email-change', { newEmail: 'New.Cara@tedix.test', currentPassword: 'secret123' }).expect(202)).body.data;
    expect(asked).toMatchObject({ pendingEmail: 'new.cara@tedix.test', emailSent: true, resendAvailableInSeconds: 60 });
    expect(lastMail('new.cara@tedix.test')!.subject).toBe('Confirm your new Tedix email');
    expect((await cara.post('/me/email-change', { newEmail: 'new.cara@tedix.test', currentPassword: 'secret123' }).expect(429)).body.code).toBe('RATE_LIMITED');
    expect((await cara.get('/me').expect(200)).body.data).toMatchObject({ email: 'cara@tedix.test', pendingEmailChange: { email: 'new.cara@tedix.test' } });
    await login('cara@tedix.test'); // still the login email

    // Cancel: the link stops working.
    const cancelledLink = linkIn('new.cara@tedix.test');
    await cara.del('/me/email-change').expect(200);
    expect((await cara.del('/me/email-change').expect(404)).body.code).toBe('EMAIL_CHANGE_NOT_PENDING');
    expect((await http().post('/api/v1/auth/email-change/confirm').send({ token: cancelledLink }).expect(400)).body.code).toBe('TOKEN_INVALID');

    // Ask again (only the newest link works), check it, confirm it.
    forgetLimits();
    await cara.post('/me/email-change', { newEmail: 'other@tedix.test', currentPassword: 'secret123' }).expect(202);
    const older = linkIn('other@tedix.test');
    forgetLimits();
    await cara.post('/me/email-change', { newEmail: 'new.cara@tedix.test', currentPassword: 'secret123' }).expect(202);
    const link = linkIn('new.cara@tedix.test');
    expect((await http().post('/api/v1/auth/email-change/confirm').send({ token: older }).expect(400)).body.code).toBe('TOKEN_INVALID');
    expect((await http().post('/api/v1/auth/email-change/verify').send({ token: link }).expect(200)).body.data).toMatchObject({ valid: true, newEmail: 'n***a@tedix.test' });
    const done = (await http().post('/api/v1/auth/email-change/confirm').send({ token: link }).expect(200)).body.data;
    expect(done.email).toBe('new.cara@tedix.test');

    // Every session ended; the old email no longer signs in; the new one does; the old address was told.
    expect((await cara.get('/me')).status).toBe(401);
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: s2.refreshToken })).status).toBe(401);
    expect((await http().post('/api/v1/auth/login').send({ email: 'cara@tedix.test', password: 'secret123' })).status).toBe(401);
    await login('new.cara@tedix.test');
    expect(lastMail('cara@tedix.test')!.subject).toBe('Your Tedix sign-in email was changed');
    expect(lastMail('cara@tedix.test')!.text).toContain('n***a@tedix.test');
    expect((await http().post('/api/v1/auth/password/reset').send({ token: resetLink, password: 'Another2026', passwordConfirmation: 'Another2026' })).status).toBe(400);
    expect((await http().post('/api/v1/auth/email-change/confirm').send({ token: link }).expect(400)).body.code).toBe('TOKEN_ALREADY_USED');
  });

  it('email change: a link dies when the password changes or the address is taken meanwhile; Google-only accounts set a password first', async () => {
    await student('dina');
    await student('gabi', { passwordSource: 'social_auto' });
    let dina = as((await login('dina@tedix.test')).accessToken);
    await dina.post('/me/email-change', { newEmail: 'dina2@tedix.test', currentPassword: 'secret123' }).expect(202);
    const beforePassword = linkIn('dina2@tedix.test');
    const s = (await dina.post('/me/password', { currentPassword: 'secret123', password: 'Changed2026', passwordConfirmation: 'Changed2026' }).expect(200)).body.data;
    expect((await http().post('/api/v1/auth/email-change/confirm').send({ token: beforePassword }).expect(400)).body.code).toBe('TOKEN_INVALID');
    dina = as(s.accessToken);
    expect((await dina.get('/me').expect(200)).body.data.pendingEmailChange).toBeNull();

    forgetLimits();
    await dina.post('/me/email-change', { newEmail: 'taken.later@tedix.test', currentPassword: 'Changed2026' }).expect(202);
    const link = linkIn('taken.later@tedix.test');
    await x(`UPDATE accounts SET email = 'taken.later@tedix.test' WHERE id = ${ids.ben}`);
    expect((await http().post('/api/v1/auth/email-change/confirm').send({ token: link }).expect(409)).body.code).toBe('EMAIL_IN_USE');
    expect((await q(`SELECT email FROM accounts WHERE id = ${ids.dina}`))[0].email).toBe('dina@tedix.test');

    // A Google-only account (signed in with Google): no password to confirm with.
    await x(`INSERT INTO social_identities (account_id, provider, unique_auth_id, created_at, updated_at) VALUES (${ids.gabi}, 'google', 'g-gabi', now(), now())`);
    const g = (await http().post('/api/v1/auth/google').send({ idToken: googleToken('g-gabi', 'gabi@tedix.test') }).expect(200)).body.data;
    expect(g.status).toBe('signed_in');
    const gabi = as(g.session.accessToken);
    expect((await gabi.post('/me/email-change', { newEmail: 'gabi2@tedix.test', currentPassword: 'anything' }).expect(403)).body.code).toBe('PASSWORD_NOT_SET');
    expect((await gabi.post('/me/password', { currentPassword: 'x', password: 'Changed2026', passwordConfirmation: 'Changed2026' }).expect(403)).body.code).toBe('PASSWORD_NOT_SET');
  });

  // ------------------------------------------------------------------ password

  it('password change: rules, new session for this device, every other session ends, wrong attempts limited', async () => {
    await student('eli');
    const s1 = await login('eli@tedix.test');
    const other = await login('eli@tedix.test');
    const eli = as(s1.accessToken);
    expect((await eli.post('/me/password', { currentPassword: 'nope', password: 'better2026', passwordConfirmation: 'better2026' }).expect(422)).body.errors.currentPassword).toBeDefined();
    expect((await eli.post('/me/password', { currentPassword: 'secret123', password: 'weak', passwordConfirmation: 'weak' }).expect(422)).body.errors.password).toBeDefined();
    expect((await eli.post('/me/password', { currentPassword: 'secret123', password: 'better2026', passwordConfirmation: 'Other2026' }).expect(422)).body.errors.passwordConfirmation).toBeDefined();
    expect((await eli.post('/me/password', { currentPassword: 'secret123', password: '12345678', passwordConfirmation: '12345678' }).expect(422)).body.errors.password).toEqual(['Password must contain at least one letter']);
    const fresh = (await eli.post('/me/password', { currentPassword: 'secret123', password: 'better2026', passwordConfirmation: 'better2026' }).expect(200)).body.data;
    expect(fresh.accessToken).toBeDefined();
    expect((await eli.get('/me')).status).toBe(401); // the old access token
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: other.refreshToken })).status).toBe(401);
    await as(fresh.accessToken).get('/me').expect(200);
    await login('eli@tedix.test', 'better2026');
    expect(lastMail('eli@tedix.test')!.subject).toBe('Your Tedix password was changed');
    expect((await as(fresh.accessToken).post('/me/password', { currentPassword: 'better2026', password: 'better2026', passwordConfirmation: 'better2026' }).expect(422)).body.code).toBe('SAME_PASSWORD');

    for (let i = 0; i < 5; i++) await as(fresh.accessToken).post('/me/password', { currentPassword: `bad${i}`, password: 'Next2026A', passwordConfirmation: 'Next2026A' }).expect(422);
    expect((await as(fresh.accessToken).post('/me/password', { currentPassword: 'better2026', password: 'Next2026A', passwordConfirmation: 'Next2026A' }).expect(429)).body.code).toBe('RATE_LIMITED');
  });

  // ------------------------------------------------------------------ deletion

  it('delete: blocked by an active subscription or a prize on its way; then every personal detail goes, history stays', async () => {
    await student('fay', { parentVerified: true });
    const id = ids.fay;
    const s = await login('fay@tedix.test');
    const fay = as(s.accessToken);
    await x(`INSERT INTO social_identities (account_id, provider, unique_auth_id, created_at, updated_at) VALUES (${id}, 'google', 'g-fay', now(), now())`);
    await x(`INSERT INTO bx_block_educational_gamification_main_leaderboards (account_id, ranking, created_at, updated_at) VALUES (${id}, 1, now(), now())`);
    await x(`INSERT INTO bx_block_stripe_integration_subscriptions (plan_id, account_id, status, active, created_at, updated_at) VALUES (1, ${id}, 'active', true, now(), now())`);
    await x(`INSERT INTO tip_competition_reward_allocations (tip_competition_id, tip_submission_id, account_id, prize_type, status, full_name, email, phone, address_line1, city, postal_code, country, claimed_at, created_at, updated_at)
             VALUES (1, 1, ${id}, 0, 1, 'Fay Pop', 'fay@tedix.test', '+40700000000', 'Str. Mare 1', 'Cluj', '400001', 'Romania', now(), now(), now())`);
    await x(`INSERT INTO contacts (account_id, name, email, phone_number, description, created_at, updated_at) VALUES (${id}, 'Fay', 'fay@tedix.test', '+40700000000', 'My address is ...', now(), now())`);
    await x(`INSERT INTO bx_block_stripe_integration_payment_cards (account_id, payment_method_id, created_at, updated_at) VALUES (${id}, 'pm_1', now(), now())`);

    expect((await fay.post('/me/delete', {}).expect(422)).body.errors.password).toBeDefined();
    expect((await fay.post('/me/delete', { password: 'wrong' }).expect(422)).body.code).toBe('WRONG_PASSWORD');
    expect((await fay.post('/me/delete', { password: 'secret123' }).expect(409)).body.code).toBe('SUBSCRIPTION_ACTIVE');
    await x(`UPDATE bx_block_stripe_integration_subscriptions SET status = 'canceled' WHERE account_id = ${id}`);
    expect((await fay.post('/me/delete', { password: 'secret123' }).expect(409)).body.code).toBe('PRIZE_IN_DELIVERY');
    await x(`UPDATE tip_competition_reward_allocations SET status = 3, delivered_at = now() WHERE account_id = ${id}`);
    // Another Google account is not this one's.
    expect((await fay.post('/me/delete', { googleIdToken: googleToken('g-someone-else', 'x@gmail.com') }).expect(403)).body.code).toBe('GOOGLE_ACCOUNT_MISMATCH');

    const r = (await fay.post('/me/delete', { password: 'secret123' }).expect(200)).body.data;
    expect(r.deleted).toBe(true);
    expect(lastMail('fay@tedix.test')!.subject).toBe('Your Tedix account was deleted');

    const [a] = await q(`SELECT email, activated, status, first_name, password_source, total_xp FROM accounts WHERE id = ${id}`);
    expect(a).toEqual({ email: `deleted-${id}@deleted.invalid`, activated: false, status: 2, first_name: null, password_source: null, total_xp: 120 });
    const [p] = await q(`SELECT user_name, display_name, first_name, last_name, phone, parent_phone, parent_email, parent_verified, city_id, school_id, country_id, category_id FROM bx_block_profile_profiles WHERE account_id = ${id}`);
    expect(p).toEqual({ user_name: `deleted_${id}`, display_name: `deleted_${id}`, first_name: null, last_name: null, phone: null, parent_phone: null, parent_email: null, parent_verified: false, city_id: null, school_id: null, country_id: BigInt(ids.RO), category_id: BigInt(ids.g9) });
    const [prize] = await q(`SELECT full_name, email, phone, address_line1, city, postal_code, status FROM tip_competition_reward_allocations WHERE account_id = ${id}`);
    expect(prize).toEqual({ full_name: null, email: null, phone: null, address_line1: null, city: null, postal_code: null, status: 3 });
    expect((await q(`SELECT name, email, phone_number, description FROM contacts WHERE account_id = ${id}`))[0]).toEqual({ name: null, email: null, phone_number: null, description: '[removed: account deleted]' });
    const counts = await q(`SELECT (SELECT count(*)::int FROM social_identities WHERE account_id = ${id}) AS google,
      (SELECT count(*)::int FROM app_auth_tokens WHERE account_id = ${id}) AS tokens,
      (SELECT count(*)::int FROM bx_block_stripe_integration_payment_cards WHERE account_id = ${id}) AS cards,
      (SELECT count(*)::int FROM bx_block_educational_gamification_main_leaderboards WHERE account_id = ${id}) AS leaderboard,
      (SELECT count(*)::int FROM bx_block_stripe_integration_subscriptions WHERE account_id = ${id}) AS subscriptions`);
    expect(counts[0]).toEqual({ google: 0, tokens: 0, cards: 0, leaderboard: 1, subscriptions: 1 });

    // Signed out for good; the address can sign up again; Google no longer finds the account.
    expect((await fay.get('/me')).status).toBe(401);
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken })).status).toBe(401);
    expect((await http().post('/api/v1/auth/login').send({ email: 'fay@tedix.test', password: 'secret123' })).status).toBe(401);
    expect((await http().post('/api/v1/signup/start').send({ email: 'fay@tedix.test', password: 'Fresh2026', passwordConfirmation: 'Fresh2026' }).expect(200)).body.data.email).toBe('fay@tedix.test');
    expect((await http().post('/api/v1/auth/google').send({ idToken: googleToken('g-fay', 'fay.google@gmail.com') }).expect(200)).body.data.status).toBe('profile_required');
  });

  it('delete: a Google-only account confirms with Google, not a password', async () => {
    await student('hana', { passwordSource: 'social_auto' });
    await x(`INSERT INTO social_identities (account_id, provider, unique_auth_id, created_at, updated_at) VALUES (${ids.hana}, 'google', 'g-hana', now(), now())`);
    const g = (await http().post('/api/v1/auth/google').send({ idToken: googleToken('g-hana', 'hana@tedix.test') }).expect(200)).body.data;
    expect(g.status).toBe('signed_in');
    const hana = as(g.session.accessToken);
    expect((await hana.post('/me/delete', { password: 'secret123' }).expect(403)).body.code).toBe('PASSWORD_NOT_SET');
    expect((await hana.post('/me/delete', { password: 'secret123', googleIdToken: 'x' }).expect(422)).body.code).toBe('VALIDATION_FAILED');
    await hana.post('/me/delete', { googleIdToken: googleToken('g-hana', 'hana@tedix.test') }).expect(200);
    expect((await q(`SELECT status FROM accounts WHERE id = ${ids.hana}`))[0].status).toBe(2);
  });
});
