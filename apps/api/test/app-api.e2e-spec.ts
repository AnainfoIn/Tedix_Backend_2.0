/**
 * End-to-end tests of the app API (/api/v1) against a real Postgres: master data, sign-up,
 * email verification, login, refresh rotation, logout, forgot / reset password, rate limits.
 * Needs TEST_DATABASE_URL pointing at a throwaway database: the Rails tables are recreated from
 * db/rails-full-schema.sql and db/changes/006 is applied.
 */
import { INestApplication } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { RATE_RULES, RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { MailService } from '../src/mail/mail.service';
import { setupApp } from '../src/setup-app';
import { tidyDocument } from '../src/swagger';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');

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

jest.setTimeout(30_000); // bcrypt (cost 12) on every sign-up and sign-in

describeDb('app API (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mail: MailService;
  let rate: RateLimiterService;
  const ids: Record<string, number> = {};

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** The token of the last link emailed to `to`. */
  const lastLink = (to: string) => {
    const message = [...mail.sent].reverse().find((m) => m.to === to);
    if (!message) throw new Error(`no email to ${to}`);
    const url = message.text.match(/https:\/\/app\.tedix\.test\/\S+/)![0];
    return { url, token: new URL(url).searchParams.get('token')!, message };
  };
  const clearEmailLimits = (email: string) => {
    for (const kind of ['verification', 'reset']) {
      rate.reset(RATE_RULES.emailCooldown, `${kind}:${email}`);
      rate.reset(RATE_RULES.emailPerAddress, `${kind}:${email}`);
    }
    // All requests come from one IP here: forget its per-IP email count too.
    (rate as unknown as { buckets: Map<string, unknown> }).buckets.forEach((_v, key) => key.startsWith(`${RATE_RULES.emailPerIp.name}:`) && (rate as unknown as { buckets: Map<string, unknown> }).buckets.delete(key));
  };
  const one = async <T>(sql: string): Promise<T> => ((await prisma.$queryRawUnsafe<T[]>(sql))[0]);

  /** Signs a user up and verifies the email; returns the session. */
  async function signUpVerified(email: string, password = 'Tedix2026', extra: Record<string, unknown> = {}) {
    const start = await api().post('/api/v1/signup/start').send({ email, password, passwordConfirmation: password }).expect(200);
    await api()
      .post('/api/v1/signup/complete')
      .send({ signupToken: start.body.data.signupToken, userName: start.body.data.suggestedUserName, countryId: ids.RO, gradeId: ids.grade9, ...extra })
      .expect(201);
    const verified = await api().post('/api/v1/signup/verify-email').send({ token: lastLink(email).token }).expect(200);
    clearEmailLimits(email);
    return verified.body.data;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    prisma = new PrismaClient({ datasourceUrl: DB });
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await prisma.$executeRawUnsafe(s);
    // Production has a unique index on accounts.email (the schema dump has no indexes).
    await prisma.$executeRawUnsafe('CREATE UNIQUE INDEX index_accounts_on_email ON accounts (email)');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'changes', '006-app-auth-tokens', 'up.sql'), 'utf8'))) await prisma.$executeRawUnsafe(s);

    const now = 'now()';
    await prisma.$executeRawUnsafe(`INSERT INTO roles (name, created_at, updated_at) VALUES ('Admin', ${now}, ${now}), ('Teacher', ${now}, ${now}), ('Student', ${now}, ${now})`);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_language_options_languages (name, language_code, emoji_flag, created_at, updated_at) VALUES
      ('Hungarian', 'HUN', '🇭🇺', ${now}, ${now}), ('Romanian', 'ROU', '🇷🇴', ${now}, ${now}), ('English', 'GBR', '🇬🇧', ${now}, ${now})`);
    await prisma.$executeRawUnsafe(`INSERT INTO account_block_countries (name, alpha2, alpha3, country_code, created_at, updated_at) VALUES
      ('Romania', 'RO', 'ROU', '40', ${now}, ${now}), ('Hungary', 'HU', 'HUN', '36', ${now}, ${now})`);
    const rows = async (sql: string) => prisma.$queryRawUnsafe<{ id: bigint; name: string }[]>(sql);
    for (const r of await rows('SELECT id, name FROM roles')) ids[r.name] = Number(r.id);
    for (const r of await rows('SELECT id, name FROM bx_block_language_options_languages')) ids[r.name] = Number(r.id);
    for (const r of await rows('SELECT id, alpha2 AS name FROM account_block_countries')) ids[r.name] = Number(r.id);
    await prisma.$executeRawUnsafe(`INSERT INTO account_block_cities (name, country_id, created_at, updated_at) VALUES
      ('Cluj-Napoca', ${ids.RO}, ${now}, ${now}), ('Bucharest', ${ids.RO}, ${now}, ${now}), ('Budapest', ${ids.HU}, ${now}, ${now})`);
    for (const r of await rows('SELECT id, name FROM account_block_cities')) ids[r.name] = Number(r.id);
    await prisma.$executeRawUnsafe(`INSERT INTO account_block_schools (name, city_id, created_at, updated_at) VALUES
      ('Colegiul Emil Racoviță', ${ids['Cluj-Napoca']}, ${now}, ${now}), ('Liceul Sf. Sava', ${ids.Bucharest}, ${now}, ${now})`);
    for (const r of await rows('SELECT id, name FROM account_block_schools')) ids[r.name] = Number(r.id);
    await prisma.$executeRawUnsafe(`INSERT INTO categories (name, country_id, position, created_at, updated_at) VALUES
      ('9', ${ids.RO}, 2, ${now}, ${now}), ('10', ${ids.RO}, 3, ${now}, ${now}), ('8', ${ids.RO}, 1, ${now}, ${now}), ('7. osztály', ${ids.HU}, 1, ${now}, ${now})`);
    ids.grade9 = Number((await one<{ id: bigint }>(`SELECT id FROM categories WHERE name = '9'`)).id);
    ids.gradeHu = Number((await one<{ id: bigint }>(`SELECT id FROM categories WHERE country_id = ${ids.HU}`)).id);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at)
      VALUES (0, 'week_of_inactivity', 'A week without Tedix', -100, ${now}, ${now})`);
    // A lesson of grade 9 for the default unit.
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_courses (course_name, category_id, sub_category_id, country_id, created_at, updated_at)
      VALUES ('Algebra', ${ids.grade9}, 1, ${ids.RO}, ${now}, ${now})`);
    const course = Number((await one<{ id: bigint }>('SELECT id FROM bx_block_profile_courses')).id);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_units (name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at)
      VALUES ('Equations', 1, ${course}, ${ids.grade9}, 1, ${ids.RO}, ${now}, ${now})`);
    const unit = Number((await one<{ id: bigint }>('SELECT id FROM bx_block_profile_units')).id);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_lessons (name, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
      VALUES ('Linear equations', ${unit}, ${course}, ${ids.grade9}, 1, 1, ${ids.RO}, now(), now(), ${now}, ${now})`);
    ids.unit = unit;
    // The default unit needs a playable lesson: a micro lesson with an exercise that has a question.
    const lesson = Number((await one<{ id: bigint }>('SELECT id FROM bx_block_profile_lessons')).id);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_micro_lessons (name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
      VALUES ('Solving', ${lesson}, ${course}, ${ids.grade9}, 1, 1, ${unit}, 1, ${ids.RO}, ${now}, ${now})`);
    const micro = Number((await one<{ id: bigint }>('SELECT id FROM bx_block_profile_micro_lessons')).id);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
      VALUES ('E1', ${lesson}, ${micro}, 2, ${ids.grade9}, 1, ${course}, 1, ${unit}, ${ids.RO}, ${now}, ${now})`);
    const exercise = Number((await one<{ id: bigint }>('SELECT id FROM bx_block_assessmenttest_assessments')).id);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
      VALUES (${exercise}, 'x + 1 = 2?', 'x = 1', 'Subtract 1', 2, 'regular', ${now}, ${now})`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    mail = app.get(MailService);
    rate = app.get(RateLimiterService);
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // ------------------------------------------------------------------ master data

  it('lists languages, sign-up roles and countries', async () => {
    const languages = (await api().get('/api/v1/languages').expect(200)).body.data;
    expect(languages.map((l: { name: string }) => l.name)).toEqual(['Hungarian', 'Romanian', 'English']);
    expect(languages.find((l: { name: string }) => l.name === 'Romanian')).toMatchObject({ code: 'ROU', flag: '🇷🇴', isDefault: true });

    const roles = (await api().get('/api/v1/roles').expect(200)).body.data;
    expect(roles).toEqual([
      { id: ids.Student, name: 'Student', signupEnabled: true },
      { id: ids.Teacher, name: 'Teacher', signupEnabled: false },
    ]);

    const countries = await api().get('/api/v1/countries').expect(200);
    expect(countries.headers['cache-control']).toBe('public, max-age=300');
    expect(countries.body.data.map((c: { name: string }) => c.name)).toEqual(['Hungary', 'Romania']);
    expect(countries.body.data[1]).toMatchObject({ alpha2: 'RO', phoneCode: '40', flag: '🇷🇴', isDefault: true });
    expect(countries.body.data[0].isDefault).toBe(false);
  });

  it('lists cities, grades and schools, with clear errors for unknown or invalid ids', async () => {
    const cities = (await api().get(`/api/v1/countries/${ids.RO}/cities`).expect(200)).body.data;
    expect(cities.map((c: { name: string }) => c.name)).toEqual(['Bucharest', 'Cluj-Napoca']);
    expect((await api().get(`/api/v1/countries/${ids.RO}/cities?search=cluj`).expect(200)).body.data).toHaveLength(1);
    expect((await api().get(`/api/v1/countries/${ids.RO}/cities?search=%25`).expect(200)).body.data).toHaveLength(0); // % is literal
    const grades = (await api().get(`/api/v1/countries/${ids.RO}/grades`).expect(200)).body.data;
    expect(grades.map((g: { name: string }) => g.name)).toEqual(['8', '9', '10']);
    const schools = (await api().get(`/api/v1/cities/${ids['Cluj-Napoca']}/schools`).expect(200)).body.data;
    expect(schools).toEqual([{ id: ids['Colegiul Emil Racoviță'], name: 'Colegiul Emil Racoviță', cityId: ids['Cluj-Napoca'] }]);

    expect((await api().get('/api/v1/countries/999999/cities').expect(404)).body).toEqual({ statusCode: 404, code: 'NOT_FOUND', message: 'Country not found' });
    expect((await api().get('/api/v1/countries/abc/grades').expect(422)).body).toMatchObject({ code: 'VALIDATION_FAILED', errors: { countryId: expect.any(Array) } });
    expect((await api().get('/api/v1/cities/0/schools').expect(422)).body.code).toBe('VALIDATION_FAILED');
    expect((await api().get('/api/v1/nothing-here').expect(404)).body).toBeDefined();
  });

  // ------------------------------------------------------------------ sign-up

  it('validates sign-up screen 1 field by field', async () => {
    const bad = await api().post('/api/v1/signup/start').send({ email: 'not-an-email', password: 'short', passwordConfirmation: 'other' }).expect(422);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    expect(bad.body.errors.email).toEqual(['Enter a valid email address']);
    expect(bad.body.errors.password).toEqual(['Password must be at least 8 characters', 'Password must contain at least one number']);
    expect(bad.body.errors.passwordConfirmation).toEqual(["Passwords don't match"]);

    const digits = await api().post('/api/v1/signup/start').send({ email: 'digits@tedix.test', password: '12345678', passwordConfirmation: '12345678' }).expect(422);
    expect(digits.body.errors.password).toEqual(['Password must contain at least one letter']);
    const own = await api().post('/api/v1/signup/start').send({ email: 'maria.ionescu@tedix.test', password: 'Maria.Ionescu1', passwordConfirmation: 'Maria.Ionescu1' }).expect(422);
    expect(own.body.errors.password).toEqual(['Password must not contain your email address']);
    const empty = await api().post('/api/v1/signup/start').send({}).expect(422);
    expect(Object.keys(empty.body.errors).sort()).toEqual(['email', 'password', 'passwordConfirmation']);
    const malformed = await api().post('/api/v1/signup/start').set('Content-Type', 'application/json').send('{"email":').expect(400);
    expect(malformed.body.code).toBe('INVALID_REQUEST');
  });

  it('screen 1 answers a sign-up token and a free user name, without creating an account', async () => {
    const res = await api().post('/api/v1/signup/start').send({ email: ' Ana_Pop@Tedix.test ', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).expect(200);
    expect(res.body.data).toMatchObject({ email: 'ana_pop@tedix.test', suggestedUserName: 'ana.pop' });
    expect(res.body.data.signupToken).toMatch(/^st_/);
    expect(res.body.data.signupToken).not.toContain('Tedix2026');
    expect(Buffer.from(res.body.data.signupToken.slice(3), 'base64url').toString('latin1')).not.toContain('ana_pop');
    expect(await prisma.$queryRawUnsafe(`SELECT id FROM accounts WHERE email = 'ana_pop@tedix.test'`)).toEqual([]);
  });

  it('screen 2 checks the token, role and choices, then creates an unverified account and emails a link', async () => {
    const email = 'elena@tedix.test';
    const start = (await api().post('/api/v1/signup/start').send({ email, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' })).body.data;
    const base = { signupToken: start.signupToken, userName: 'elena', countryId: ids.RO, gradeId: ids.grade9 };

    await api().post('/api/v1/signup/complete').send({ ...base, signupToken: 'st_forged' }).expect(400).expect((r) => expect(r.body.code).toBe('SIGNUP_TOKEN_INVALID'));
    const tampered = start.signupToken.slice(0, -2) + (start.signupToken.endsWith('A') ? 'BB' : 'AA');
    await api().post('/api/v1/signup/complete').send({ ...base, signupToken: tampered }).expect(400);
    expect((await api().post('/api/v1/signup/complete').send({ ...base, roleId: ids.Teacher }).expect(422)).body.code).toBe('ROLE_NOT_AVAILABLE');
    expect((await api().post('/api/v1/signup/complete').send({ ...base, roleId: ids.Admin }).expect(422)).body.errors.roleId).toEqual(['Choose a valid role']);
    const wrong = await api()
      .post('/api/v1/signup/complete')
      .send({ ...base, gradeId: ids.gradeHu, cityId: ids.Budapest, schoolId: ids['Liceul Sf. Sava'], parentEmail: email, appLanguageId: 999 })
      .expect(422);
    expect(Object.keys(wrong.body.errors).sort()).toEqual(['appLanguageId', 'cityId', 'gradeId', 'parentEmail', 'schoolId']);
    const shape = await api().post('/api/v1/signup/complete').send({ ...base, schoolId: ids['Colegiul Emil Racoviță'], studentPhone: '0712', firstName: 'X', userName: 'e!' }).expect(422);
    expect(Object.keys(shape.body.errors).sort()).toEqual(['cityId', 'firstName', 'studentPhone', 'userName']);

    const res = await api()
      .post('/api/v1/signup/complete')
      .set('platform', 'Web')
      .send({
        ...base,
        cityId: ids['Cluj-Napoca'],
        schoolId: ids['Colegiul Emil Racoviță'],
        firstName: '  Elena  Ștefania ',
        lastName: "O'Brien-Pop",
        studentPhone: '+40 712 345 678',
        parentPhone: '',
        parentEmail: 'Mama@Tedix.test',
        notificationsAllowed: true,
      })
      .expect(201);
    expect(res.body.data).toEqual({ email, verificationEmailSent: true, resendAvailableInSeconds: 60 });

    const account = await one<Record<string, unknown>>(`SELECT * FROM accounts WHERE email = '${email}'`);
    expect(account).toMatchObject({ activated: false, type: 'EmailAccount', role_id: BigInt(ids.Student), app_language_id: BigInt(ids.Romanian), platform: 'web', password_source: 'user_set', status: 0 });
    expect(String(account.password_digest)).toMatch(/^\$2[aby]\$12\$/);
    expect(account.unique_auth_id).toBeTruthy();
    const profile = await one<Record<string, unknown>>(`SELECT * FROM bx_block_profile_profiles WHERE account_id = ${account.id}`);
    expect(profile).toMatchObject({
      user_name: 'elena', display_name: 'elena', first_name: 'Elena Ștefania', last_name: "O'Brien-Pop", phone: '+40712345678', parent_phone: null,
      parent_email: 'mama@tedix.test', country: 'Romania', app_country_id: ids.RO, grade: '9', city: 'Cluj-Napoca', school: 'Colegiul Emil Racoviță',
      daily_notification: true, unitid: String(ids.unit), unit_name: 'Equations', topic_name: 'Algebra',
    });
    expect(await one(`SELECT ranking FROM bx_block_educational_gamification_main_leaderboards WHERE account_id = ${account.id}`)).toEqual({ ranking: 1 });

    const link = lastLink(email);
    expect(link.url).toMatch(/^https:\/\/app\.tedix\.test\/EmailLogin\?token=ev_[A-Za-z0-9_-]{43}$/);
    expect(link.message.subject).toBe('Verify your email address');
    expect(link.message.html).toContain('Hello, elena!');
    const stored = await one<{ token_hash: string; expires_at: Date }>(`SELECT token_hash, expires_at FROM app_auth_tokens WHERE account_id = ${account.id}`);
    expect(stored.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.token_hash).not.toBe(link.token);
    expect(Math.round((stored.expires_at.getTime() - Date.now()) / 3600000)).toBe(24);

    // Unverified: no sign-in, and the user name can't be taken by someone else.
    expect((await api().post('/api/v1/auth/login').send({ email, password: 'Tedix2026' }).expect(403)).body.code).toBe('EMAIL_NOT_VERIFIED');
    expect((await api().post('/api/v1/auth/login').send({ email, password: 'Wrong2026' }).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
    const other = (await api().post('/api/v1/signup/start').send({ email: 'other@tedix.test', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' })).body.data;
    const taken = await api().post('/api/v1/signup/complete').send({ signupToken: other.signupToken, userName: 'ELENA', countryId: ids.RO, gradeId: ids.grade9 }).expect(409);
    expect(taken.body.code).toBe('USER_NAME_TAKEN');
    expect(taken.body.errors.userName[0]).toMatch(/^This user name is taken\. Try "ELENA\d+"\.$/);
  });

  it('resends the verification email with limits, the same answer for unknown emails, and only the newest link works', async () => {
    const email = 'elena@tedix.test';
    const first = lastLink(email).token;
    const cooldown = await api().post('/api/v1/signup/resend-verification').send({ email }).expect(429);
    expect(cooldown.body).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: expect.any(Number) });
    expect(Number(cooldown.headers['retry-after'])).toBeGreaterThan(0);

    clearEmailLimits(email);
    const sentBefore = mail.sent.length;
    const resent = await api().post('/api/v1/signup/resend-verification').send({ email: 'ELENA@tedix.test' }).expect(202);
    expect(mail.sent.length).toBe(sentBefore + 1);
    const unknown = await api().post('/api/v1/signup/resend-verification').send({ email: 'nobody@tedix.test' }).expect(202);
    expect(unknown.body).toEqual(resent.body);
    expect(mail.sent.length).toBe(sentBefore + 1);

    const old = await api().post('/api/v1/signup/verify-email').send({ token: first }).expect(400);
    expect(old.body.code).toBe('TOKEN_INVALID');
    await api().post('/api/v1/signup/verify-email').send({ token: 'ev_unknown' }).expect(400);
    await api().post('/api/v1/signup/verify-email').send({ token: 'pr_wrongkind' }).expect(400);
  });

  it('signing up again before verifying replaces the pending sign-up and its link', async () => {
    const email = 'elena@tedix.test';
    const before = lastLink(email).token;
    const accountsBefore = await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM accounts WHERE email = '${email}'`);
    const start = (await api().post('/api/v1/signup/start').send({ email, password: 'Changed2026', passwordConfirmation: 'Changed2026' }).expect(200)).body.data;
    expect(start.suggestedUserName).toBe('elena'); // its own pending name is free for it
    await api().post('/api/v1/signup/complete').send({ signupToken: start.signupToken, userName: 'elena.p', countryId: ids.RO, gradeId: ids.grade9 }).expect(201);
    expect(await one(`SELECT COUNT(*)::int AS n FROM accounts WHERE email = '${email}'`)).toEqual(accountsBefore);
    expect(await one(`SELECT p.user_name, p.city, p.school, p.daily_notification FROM bx_block_profile_profiles p JOIN accounts a ON a.id = p.account_id WHERE a.email = '${email}'`)).toEqual({
      user_name: 'elena.p', city: null, school: null, daily_notification: false,
    });
    expect((await api().post('/api/v1/signup/verify-email').send({ token: before }).expect(400)).body.code).toBe('TOKEN_INVALID');

    const verified = await api().post('/api/v1/signup/verify-email').send({ token: lastLink(email).token, rememberMe: true }).expect(200);
    const session = verified.body.data;
    expect(session).toMatchObject({ tokenType: 'Bearer', rememberMe: true, user: { email, userName: 'elena.p', role: { name: 'Student' }, needsAvatarSetup: true, favoriteColor: null, loginCount: 1 } });
    expect(session.user.appLanguage).toEqual({ id: ids.Romanian, name: 'Romanian', code: 'ROU' });
    expect(session.user.grade).toEqual({ id: ids.grade9, name: '9' });
    expect((await api().get('/api/v1/auth/me').set(bearer(session.accessToken)).expect(200)).body.data.email).toBe(email);

    expect((await api().post('/api/v1/signup/verify-email').send({ token: lastLink(email).token }).expect(409)).body.code).toBe('EMAIL_ALREADY_VERIFIED');
    expect((await api().post('/api/v1/signup/start').send({ email, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).expect(409)).body.code).toBe('EMAIL_ALREADY_REGISTERED');
    await api().post('/api/v1/auth/login').send({ email, password: 'Tedix2026' }).expect(401);
    await api().post('/api/v1/auth/login').send({ email, password: 'Changed2026' }).expect(200);
    clearEmailLimits(email);
  });

  it('refuses an expired verification link and one whose password changed meanwhile', async () => {
    const email = 'late@tedix.test';
    const start = (await api().post('/api/v1/signup/start').send({ email, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' })).body.data;
    await api().post('/api/v1/signup/complete').send({ signupToken: start.signupToken, userName: 'late', countryId: ids.RO, gradeId: ids.grade9 }).expect(201);
    const { token } = lastLink(email);
    await prisma.$executeRawUnsafe(`UPDATE app_auth_tokens SET expires_at = now() - interval '1 minute' WHERE purpose = 'email_verification' AND used_at IS NULL AND revoked_at IS NULL`);
    expect((await api().post('/api/v1/signup/verify-email').send({ token }).expect(400)).body.code).toBe('TOKEN_EXPIRED');
    clearEmailLimits(email);
    await api().post('/api/v1/signup/resend-verification').send({ email }).expect(202);
    const fresh = lastLink(email).token;
    await prisma.$executeRawUnsafe(`UPDATE accounts SET password_digest = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO' WHERE email = '${email}'`);
    expect((await api().post('/api/v1/signup/verify-email').send({ token: fresh }).expect(400)).body.code).toBe('TOKEN_INVALID');
  });

  it('creates one account when the same sign-up is sent twice at once', async () => {
    const email = 'twice@tedix.test';
    const start = (await api().post('/api/v1/signup/start').send({ email, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' })).body.data;
    const body = { signupToken: start.signupToken, userName: 'twice', countryId: ids.RO, gradeId: ids.grade9 };
    const results = await Promise.all([api().post('/api/v1/signup/complete').send(body), api().post('/api/v1/signup/complete').send(body)]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(await one(`SELECT COUNT(*)::int AS n FROM accounts WHERE email = '${email}'`)).toEqual({ n: 1 });
    expect(await one(`SELECT COUNT(*)::int AS n FROM app_auth_tokens t JOIN accounts a ON a.id = t.account_id WHERE a.email = '${email}' AND t.revoked_at IS NULL`)).toEqual({ n: 1 });
  });

  // ------------------------------------------------------------------ login, refresh, logout

  it('signs in with Remember Me or without, and applies the Rails sign-in effects', async () => {
    const email = 'ion@tedix.test';
    await signUpVerified(email, 'Tedix2026');
    const id = Number((await one<{ id: bigint }>(`SELECT id FROM accounts WHERE email = '${email}'`)).id);
    // Ten days away (India days) with 50 XP: the -100 penalty is capped at 50, health becomes "healthy". Signing in no longer
    // touches the streak (2.0 counts days with a completed learning session): the old app's streak_active_dates stay as they are.
    // Stored as Rails stores it: UTC wall clock, whatever the session time zone.
    await prisma.$executeRawUnsafe(
      `UPDATE accounts SET last_sign_in_at = (now() AT TIME ZONE 'UTC') - interval '10 days', total_xp = 50,
         streak_active_dates = ARRAY[((now() AT TIME ZONE 'Asia/Kolkata') - interval '10 days')::date] WHERE id = ${id}`,
    );
    const remembered = (await api().post('/api/v1/auth/login').send({ email: ' ION@tedix.test', password: 'Tedix2026', rememberMe: true }).expect(200)).body.data;
    expect(remembered.rememberMe).toBe(true);
    expect(Math.round((Date.parse(remembered.refreshTokenExpiresAt) - Date.now()) / 86400000)).toBe(30);
    expect(Math.round((Date.parse(remembered.accessTokenExpiresAt) - Date.now()) / 60000)).toBe(15);
    expect(remembered.user).toMatchObject({ loginCount: 2, avatarHealth: 'healthy', activeSessionLoginAt: expect.any(String), priorSessionLoginAt: expect.any(String) });
    expect(Date.parse(remembered.user.priorSessionLoginAt)).toBeLessThan(Date.parse(remembered.user.activeSessionLoginAt));
    const after = await one<{ total_xp: number; streak: string; learning_premium: boolean; untouched: boolean }>(
      `SELECT total_xp, array_length(streak_active_dates, 1)::text AS streak, learning_premium,
              streak_active_dates[1] = ((now() AT TIME ZONE 'Asia/Kolkata') - interval '10 days')::date AS untouched FROM accounts WHERE id = ${id}`,
    );
    expect(after).toEqual({ total_xp: 0, streak: '1', learning_premium: false, untouched: true });
    expect(await one(`SELECT xp, metadata FROM bx_block_educational_gamification_accounts_event_points WHERE account_id = ${id}`)).toEqual({ xp: -50, metadata: { inactive_days: 10, capped_from: -100 } });

    const normal = (await api().post('/api/v1/auth/login').send({ email, password: 'Tedix2026' }).expect(200)).body.data;
    expect(normal.rememberMe).toBe(false);
    expect(Math.round((Date.parse(normal.refreshTokenExpiresAt) - Date.now()) / 3600000)).toBe(24);
    expect(await one(`SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points WHERE account_id = ${id}`)).toEqual({ n: 1 });
  });

  it('signs up and in with a password without an uppercase letter', async () => {
    await signUpVerified('mica@tedix.test', 'parola2026');
    await api().post('/api/v1/auth/login').send({ email: 'mica@tedix.test', password: 'parola2026' }).expect(200);
  });

  it('rejects missing, forged and admin tokens on protected routes', async () => {
    expect((await api().get('/api/v1/auth/me').expect(401)).body).toEqual({ statusCode: 401, code: 'ACCESS_TOKEN_INVALID', message: expect.any(String) });
    await api().get('/api/v1/auth/me').set(bearer('not.a.jwt')).expect(401);
    const jwt = await import('jsonwebtoken');
    const adminLike = jwt.sign({ sub: '1', typ: 'admin', pv: 'x' }, process.env.ADMIN_JWT_SECRET!, { expiresIn: 60 });
    await api().get('/api/v1/auth/me').set(bearer(adminLike)).expect(401);
    const wrongSecret = jwt.sign({ sub: '1', typ: 'app_access', sid: '00000000-0000-0000-0000-000000000000', pv: 'x' }, 'another-secret-another-secret-another', { expiresIn: 60, issuer: 'tedix-api', audience: 'tedix-app' });
    await api().get('/api/v1/auth/me').set(bearer(wrongSecret)).expect(401);
  });

  it('rotates refresh tokens, tolerates a parallel refresh, and ends the session when an old token is reused', async () => {
    const session = (await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026', rememberMe: true }).expect(200)).body.data;
    const second = (await api().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken }).expect(200)).body.data;
    expect(second.refreshToken).not.toBe(session.refreshToken);
    expect(second.rememberMe).toBe(true);
    await api().get('/api/v1/auth/me').set(bearer(second.accessToken)).expect(200);
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken }).expect(409)).body.code).toBe('REFRESH_TOKEN_ROTATED');

    // The same old token again, after the 30 s grace: treated as stolen, the whole session ends.
    await prisma.$executeRawUnsafe(`UPDATE app_auth_tokens SET used_at = now() - interval '1 minute' WHERE used_at IS NOT NULL AND purpose = 'refresh'`);
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken }).expect(401)).body.code).toBe('REFRESH_TOKEN_REUSED');
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: second.refreshToken }).expect(401)).body.code).toBe('REFRESH_TOKEN_INVALID');
    expect((await api().get('/api/v1/auth/me').set(bearer(second.accessToken)).expect(401)).body.code).toBe('SESSION_REVOKED');
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: 'rt_unknown' }).expect(401)).body.code).toBe('REFRESH_TOKEN_INVALID');
    await api().post('/api/v1/auth/refresh').send({}).expect(422);
  });

  it('expires sessions: 24 hours without Remember Me, 30 days after the last use with it', async () => {
    const normal = (await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' }).expect(200)).body.data;
    const next = (await api().post('/api/v1/auth/refresh').send({ refreshToken: normal.refreshToken }).expect(200)).body.data;
    expect(next.refreshTokenExpiresAt).toBe(normal.refreshTokenExpiresAt); // not extended
    await prisma.$executeRawUnsafe(`UPDATE app_auth_tokens SET absolute_expires_at = now() - interval '1 second', expires_at = now() - interval '1 second' WHERE purpose = 'refresh' AND used_at IS NULL AND revoked_at IS NULL AND remember_me = false`);
    await api().post('/api/v1/auth/refresh').send({ refreshToken: next.refreshToken }).expect(401);
    await api().get('/api/v1/auth/me').set(bearer(next.accessToken)).expect(401);
  });

  it('logs out one device, or every device', async () => {
    const a = (await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' })).body.data;
    const b = (await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' })).body.data;
    await api().post('/api/v1/auth/logout').send({ refreshToken: a.refreshToken }).expect(204);
    await api().post('/api/v1/auth/logout').send({ refreshToken: 'rt_unknown' }).expect(204);
    await api().get('/api/v1/auth/me').set(bearer(a.accessToken)).expect(401);
    await api().post('/api/v1/auth/refresh').send({ refreshToken: a.refreshToken }).expect(401);
    await api().get('/api/v1/auth/me').set(bearer(b.accessToken)).expect(200);
    await api().post('/api/v1/auth/logout-all').set(bearer(b.accessToken)).expect(204);
    await api().get('/api/v1/auth/me').set(bearer(b.accessToken)).expect(401);
    await api().post('/api/v1/auth/refresh').send({ refreshToken: b.refreshToken }).expect(401);
  });

  it('refuses suspended and Google-only accounts, and disables a session when the account is suspended', async () => {
    const session = (await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' })).body.data;
    await prisma.$executeRawUnsafe(`UPDATE accounts SET status = 1 WHERE email = 'ion@tedix.test'`);
    expect((await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' }).expect(403)).body.code).toBe('ACCOUNT_DISABLED');
    expect((await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Wrong2026' }).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
    expect((await api().get('/api/v1/auth/me').set(bearer(session.accessToken)).expect(403)).body.code).toBe('ACCOUNT_DISABLED');
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken }).expect(401)).body.code).toBe('SESSION_REVOKED');
    await prisma.$executeRawUnsafe(`UPDATE accounts SET status = 0, suspend_until = current_date + 3 WHERE email = 'ion@tedix.test'`);
    await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' }).expect(403);
    await prisma.$executeRawUnsafe(`UPDATE accounts SET suspend_until = current_date - 1 WHERE email = 'ion@tedix.test'`);
    await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' }).expect(200);

    await prisma.$executeRawUnsafe(`UPDATE accounts SET password_source = 'social_auto', type = 'SocialAccount' WHERE email = 'twice@tedix.test'`);
    await prisma.$executeRawUnsafe(`UPDATE accounts SET activated = true WHERE email = 'twice@tedix.test'`);
    expect((await api().post('/api/v1/auth/login').send({ email: 'twice@tedix.test', password: 'Anything1' }).expect(403)).body.code).toBe('PASSWORD_LOGIN_NOT_AVAILABLE');
  });

  it('limits failed sign-ins per email and IP', async () => {
    for (let i = 0; i < 10; i++) await api().post('/api/v1/auth/login').send({ email: 'brute@tedix.test', password: `Wrong${i}x` }).expect(401);
    const blocked = await api().post('/api/v1/auth/login').send({ email: 'brute@tedix.test', password: 'Wrong11x' }).expect(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(800);
    await api().post('/api/v1/auth/login').send({ email: 'ion@tedix.test', password: 'Tedix2026' }).expect(200); // other emails still work
  });

  // ------------------------------------------------------------------ forgot / reset password

  it('emails a reset link only to verified accounts, with the same answer for every email', async () => {
    clearEmailLimits('ion@tedix.test');
    const known = await api().post('/api/v1/auth/password/forgot').send({ email: 'ion@tedix.test' }).expect(202);
    const link = lastLink('ion@tedix.test');
    expect(link.url).toMatch(/^https:\/\/app\.tedix\.test\/CreateNewPassword\?token=pr_/);
    expect(link.message.subject).toBe('Reset your Tedix password');
    const count = mail.sent.length;
    const unknown = await api().post('/api/v1/auth/password/forgot').send({ email: 'ghost@tedix.test' }).expect(202);
    const pending = await api().post('/api/v1/auth/password/forgot').send({ email: 'late@tedix.test' }).expect(202);
    expect(unknown.body).toEqual(known.body);
    expect(pending.body).toEqual(known.body);
    expect(mail.sent.length).toBe(count);
    expect((await api().post('/api/v1/auth/password/forgot').send({ email: 'ion@tedix.test' }).expect(429)).body.code).toBe('RATE_LIMITED');
    expect((await api().post('/api/v1/auth/password/forgot').send({ email: 'ghost@tedix.test' }).expect(429)).body.code).toBe('RATE_LIMITED');
  });

  it('resets the password once with the newest link and ends every session', async () => {
    const email = 'ion@tedix.test';
    const session = (await api().post('/api/v1/auth/login').send({ email, password: 'Tedix2026', rememberMe: true })).body.data;
    const first = lastLink(email).token;
    clearEmailLimits(email);
    await api().post('/api/v1/auth/password/forgot').send({ email }).expect(202); // "send it again"
    const { token } = lastLink(email);
    expect(token).not.toBe(first);
    expect((await api().post('/api/v1/auth/password/reset/verify').send({ token: first }).expect(400)).body.code).toBe('TOKEN_INVALID');
    expect((await api().post('/api/v1/auth/password/reset/verify').send({ token }).expect(200)).body.data).toMatchObject({ valid: true, email: 'i***n@tedix.test' });

    const weak = await api().post('/api/v1/auth/password/reset').send({ token, password: 'weak', passwordConfirmation: 'weak' }).expect(422);
    expect(weak.body.errors.password).toEqual(expect.arrayContaining(['Password must be at least 8 characters']));
    const digits = await api().post('/api/v1/auth/password/reset').send({ token, password: '12345678', passwordConfirmation: '12345678' }).expect(422);
    expect(digits.body.errors.password).toEqual(['Password must contain at least one letter']);
    await api().post('/api/v1/auth/password/reset').send({ token, password: 'Fresh2026', passwordConfirmation: 'Other2026' }).expect(422);
    expect((await api().post('/api/v1/auth/password/reset').send({ token, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' }).expect(422)).body.code).toBe('SAME_PASSWORD');
    await api().post('/api/v1/auth/password/reset').send({ token, password: 'fresh2026', passwordConfirmation: 'fresh2026' }).expect(200);

    expect((await api().post('/api/v1/auth/password/reset').send({ token, password: 'Again2026', passwordConfirmation: 'Again2026' }).expect(400)).body.code).toBe('TOKEN_ALREADY_USED');
    await api().get('/api/v1/auth/me').set(bearer(session.accessToken)).expect(401);
    await api().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken }).expect(401);
    await api().post('/api/v1/auth/login').send({ email, password: 'Tedix2026' }).expect(401);
    await api().post('/api/v1/auth/login').send({ email, password: 'Fresh2026' }).expect(401); // upper and lower case still differ
    await api().post('/api/v1/auth/login').send({ email, password: 'fresh2026' }).expect(200);
    expect(await one(`SELECT password_source FROM accounts WHERE email = '${email}'`)).toEqual({ password_source: 'user_set' });
  });

  it('refuses an expired reset link', async () => {
    const email = 'elena@tedix.test';
    clearEmailLimits(email);
    await api().post('/api/v1/auth/password/forgot').send({ email }).expect(202);
    const { token } = lastLink(email);
    await prisma.$executeRawUnsafe(`UPDATE app_auth_tokens SET expires_at = now() - interval '1 second' WHERE purpose = 'password_reset' AND used_at IS NULL AND revoked_at IS NULL`);
    expect((await api().post('/api/v1/auth/password/reset/verify').send({ token }).expect(400)).body.code).toBe('TOKEN_EXPIRED');
    expect((await api().post('/api/v1/auth/password/reset').send({ token, password: 'Fresh2026', passwordConfirmation: 'Fresh2026' }).expect(400)).body.code).toBe('TOKEN_EXPIRED');
  });

  // ------------------------------------------------------------------ Swagger

  it('documents the app API in its own groups with bodies, answers and the token lock', () => {
    const document = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().addBearerAuth(undefined, 'app').addBearerAuth(undefined, 'admin').build()));
    const tags = (document.tags ?? []).map((t) => t.name);
    // tidyDocument sorts the groups by name; the app groups are all there.
    expect(tags).toEqual(expect.arrayContaining(['App - Auth', 'App - Master Data', 'App - Signup']));
    const op = (path: string, method: 'get' | 'post') => (document.paths[path] as Record<string, { tags: string[]; security: unknown[]; requestBody?: { content: Record<string, { schema: { required?: string[] } }> }; responses: Record<string, unknown> }>)[method];
    expect(op('/api/v1/signup/start', 'post').tags).toEqual(['App - Signup']);
    expect(op('/api/v1/signup/start', 'post').requestBody!.content['application/json'].schema.required).toEqual(['email', 'password', 'passwordConfirmation']);
    expect(Object.keys(op('/api/v1/signup/start', 'post').responses).sort()).toEqual(['200', '409', '422', '429', '503']);
    expect(op('/api/v1/auth/login', 'post').security).toEqual([]);
    expect(op('/api/v1/auth/me', 'get').security).toEqual([{ app: [] }]);
    expect(op('/api/v1/countries/{countryId}/cities', 'get').tags).toEqual(['App - Master Data']);
    expect(op('/admin/api/roles', 'get').security).toEqual([{ admin: [] }]);
  });
});
