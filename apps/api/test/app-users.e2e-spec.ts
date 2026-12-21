/**
 * End-to-end tests of App Users in the admin panel (/admin/api/app_users): the list (records), the user's page, editing,
 * suspending, the sign-in help emails, signing out and deleting, against a real Postgres with changes 006 and 015, and the
 * app's own sign-in to prove the effect. Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { MailService } from '../src/mail/mail.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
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

jest.setTimeout(30_000);

describeDb('Admin App Users (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mail: MailService;
  let rate: RateLimiterService;
  const ids: Record<string, number> = {};
  const adminTokens: Record<string, string> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const lastMail = (to: string) => [...mail.sent].reverse().find((m) => m.to === to);

  const admin = (who = 'boss') => {
    const auth = { Authorization: `Bearer ${adminTokens[who]}` };
    return {
      get: (url: string) => http().get(`/admin/api${url}`).set(auth),
      put: (url: string, body: object) => http().put(`/admin/api${url}`).set(auth).send(body),
      post: (url: string, body: object = {}) => http().post(`/admin/api${url}`).set(auth).send(body),
      del: (url: string) => http().delete(`/admin/api${url}`).set(auth),
    };
  };
  const appLogin = (email: string) => http().post('/api/v1/auth/login').send({ email, password: 'secret123' });
  const refresh = (refreshToken: string) => http().post('/api/v1/auth/refresh').send({ refreshToken });

  /** An app account (with a profile unless `noProfile`); returns its id. */
  async function user(key: string, extra: { activated?: boolean; noProfile?: boolean; parentVerified?: boolean } = {}) {
    const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, password_source, created_at, updated_at)
      VALUES ('${key}@tedix.test', '${HASH}', ${extra.activated ?? true}, 'EmailAccount', ${ids.Student}, ${ids.ro}, 0, 120, 'user_set', now(), now()) RETURNING id`);
    ids[key] = Number(a.id);
    if (!extra.noProfile) {
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, display_name, first_name, last_name, phone, parent_phone, parent_email, parent_verified,
          country_id, country, app_country_id, category_id, grade, city_id, city, school_id, school, created_at, updated_at)
        VALUES (${a.id}, '${key}', '${key}', 'Maria', 'Popescu', '0712345678', '+40712345679', 'parent.${key}@example.com', ${extra.parentVerified ?? false},
          ${ids.RO}, 'Romania', ${ids.RO}, ${ids.g9}, '9', ${ids.cluj}, 'Cluj', ${ids.sch1}, 'Liceul 1', now(), now())`);
    }
    return ids[key];
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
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
    await x(`INSERT INTO roles (name, created_at, updated_at) VALUES ('Admin', now(), now()), ('Student', now(), now()), ('Teacher', now(), now()), ('Editor', now(), now())`);
    ids.Admin = await one(`SELECT id FROM roles WHERE name = 'Admin'`);
    ids.Student = await one(`SELECT id FROM roles WHERE name = 'Student'`);
    ids.Teacher = await one(`SELECT id FROM roles WHERE name = 'Teacher'`);
    ids.Editor = await one(`SELECT id FROM roles WHERE name = 'Editor'`);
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
    for (const [email, role] of [['boss@tedix.test', ids.Admin], ['viewer@tedix.test', ids.Editor]] as const) {
      await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('${email}', '${HASH}', ${role}, now(), now())`);
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    mail = app.get(MailService);
    rate = app.get(RateLimiterService);
    for (const who of ['boss', 'viewer']) {
      const res = await http().post('/admin/api/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!res.body.data?.token) throw new Error(`admin login ${who}: ${res.status} ${JSON.stringify(res.body)}`);
      adminTokens[who] = res.body.data.token;
    }
  }, 120_000);

  beforeEach(() => (rate as unknown as { buckets: Map<string, unknown> }).buckets.clear());

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('lists app users with their status, searches and filters them; read-only roles can only look', async () => {
    await user('ana');
    await user('ben', { activated: false });
    const cara = await user('cara');
    await x(`UPDATE accounts SET suspend_until = CURRENT_DATE + 3 WHERE id = ${cara}`);
    const dan = await user('dan');
    await x(`UPDATE accounts SET status = 2 WHERE id = ${dan}`);

    const all = await admin().get('/app_users?sort=id&order=ASC').expect(200);
    expect(all.body.data.map((r: { email: string; state: string }) => [r.email, r.state])).toEqual([
      ['ana@tedix.test', 'active'], ['ben@tedix.test', 'unverified'], ['cara@tedix.test', 'suspended'], ['dan@tedix.test', 'deleted'],
    ]);
    expect((await admin().get('/app_users?state=suspended').expect(200)).body.data.map((r: { email: string }) => r.email)).toEqual(['cara@tedix.test']);
    expect((await admin().get('/app_users?state=unverified').expect(200)).body.total).toBe(1);
    expect((await admin().get('/app_users?q=ana@').expect(200)).body.total).toBe(1);
    expect((await admin().get(`/app_users?gradeId=${ids.g9}`).expect(200)).body.total).toBe(4);

    expect((await admin('viewer').get(`/app_users/${ids.ana}`)).status).toBe(200);
    expect((await admin('viewer').put(`/app_users/${ids.ana}`, { firstName: 'Ioana' })).status).toBe(403);
    expect((await admin('viewer').post(`/app_users/${ids.ana}/suspend`, {})).status).toBe(403);
    expect((await admin('viewer').del(`/app_users/${ids.ana}`)).status).toBe(403);
  });

  it("shows one user's account, profile, progress and sign-in details", async () => {
    const res = await admin().get(`/app_users/${ids.ana}`).expect(200);
    expect(res.body.data).toMatchObject({
      id: ids.ana, email: 'ana@tedix.test', state: 'active', suspension: null, activated: true,
      role: { id: ids.Student, name: 'Student' }, appLanguage: { id: ids.ro, name: 'Romanian' },
      hasProfile: true, userName: 'ana', firstName: 'Maria', country: { id: ids.RO, name: 'Romania' }, grade: { id: ids.g9, name: '9' },
      city: { id: ids.cluj, name: 'Cluj' }, school: { id: ids.sch1, name: 'Liceul 1' }, totalXp: 120, premium: false,
      currentStreak: 0, dailyGoal: 1, streakGoal: 2, signInMethods: ['password'], activeSessions: 0, joinedAsGuest: false,
    });
    const cara = (await admin().get(`/app_users/${ids.cara}`).expect(200)).body.data;
    expect(cara).toMatchObject({ state: 'suspended', suspension: { kind: 'until' } });
    expect((await admin().get('/app_users/999999')).status).toBe(404);
  });

  it('edits the profile with the app rules: only changes are checked, names follow the ids, user names stay unique', async () => {
    // The whole record sent back unchanged (old phone without "+") saves; read-only fields are ignored.
    const page = (await admin().get(`/app_users/${ids.ana}`)).body.data;
    expect((await admin().put(`/app_users/${ids.ana}`, { ...page, totalXp: 99999, status: 1 }).expect(200)).body.data.changed).toEqual([]);

    const bad = await admin().put(`/app_users/${ids.ana}`, { userName: 'x', phone: 'abc', gradeId: ids.md9, roleId: ids.Admin, parentEmail: 'ana@tedix.test' }).expect(422);
    expect(Object.keys(bad.body.errors).sort()).toEqual(['gradeId', 'parentEmail', 'phone', 'roleId', 'userName']);
    expect((await admin().put(`/app_users/${ids.ana}`, { userName: 'cara' }).expect(422)).body.errors.userName[0]).toMatch(/taken. Try "cara/);
    expect((await admin().put(`/app_users/${ids.ana}`, { countryId: ids.MD }).expect(422)).body.errors.gradeId).toEqual(['Choose a grade of the new country']);

    const ok = await admin()
      .put(`/app_users/${ids.ana}`, { userName: 'ana.p', firstName: 'Ioana', parentEmail: 'mama@example.com', cityId: ids.iasi, schoolId: ids.sch2, gradeId: ids.g10, roleId: ids.Teacher, appLanguageId: ids.en })
      .expect(200);
    expect(ok.body.data).toMatchObject({ userName: 'ana.p', firstName: 'Ioana', city: { name: 'Iasi' }, school: { name: 'Liceul Iasi' }, grade: { name: '10' }, role: { name: 'Teacher' }, appLanguage: { name: 'English' } });
    expect(ok.body.data.changed.sort()).toEqual(['appLanguageId', 'cityId', 'firstName', 'gradeId', 'parentEmail', 'roleId', 'schoolId', 'userName']);
    const [p] = await q(`SELECT display_name, city, school, grade, parent_verified FROM bx_block_profile_profiles WHERE account_id = ${ids.ana}`);
    expect(p).toEqual({ display_name: 'ana.p', city: 'Iasi', school: 'Liceul Iasi', grade: '10', parent_verified: false });
    // Clearing a city clears the school with it when the school is not sent.
    expect((await admin().put(`/app_users/${ids.ana}`, { cityId: null }).expect(200)).body.data).toMatchObject({ city: null, school: null });

    const noProfile = await user('eve', { noProfile: true });
    expect((await admin().put(`/app_users/${noProfile}`, { firstName: 'Eve' }).expect(422)).body.errors.base[0]).toMatch(/not completed the sign-up profile/);
    expect((await admin().put(`/app_users/${noProfile}`, { roleId: ids.Teacher }).expect(200)).body.data.role.name).toBe('Teacher');
  });

  it('changes the login email: unique, valid, and the old sessions end', async () => {
    const fay = await user('fay');
    const s = (await appLogin('fay@tedix.test').expect(200)).body.data;
    expect((await admin().get(`/app_users/${fay}`)).body.data.activeSessions).toBe(1);
    expect((await admin().put(`/app_users/${fay}`, { email: 'BEN@tedix.test' }).expect(422)).body.errors.email).toEqual(['Another account already uses this email address']);
    expect((await admin().put(`/app_users/${fay}`, { email: 'not-an-email' }).expect(422)).body.errors.email).toBeDefined();
    // The same address in other letters is no change.
    expect((await admin().put(`/app_users/${fay}`, { email: ' FAY@tedix.test ' }).expect(200)).body.data.changed).toEqual([]);

    const res = await admin().put(`/app_users/${fay}`, { email: 'Fay.New@tedix.test' }).expect(200);
    expect(res.body.data).toMatchObject({ email: 'fay.new@tedix.test', changed: ['email'], activeSessions: 0 });
    expect((await refresh(s.refreshToken)).status).toBe(401);
    expect((await appLogin('fay@tedix.test')).status).toBe(401);
    await appLogin('fay.new@tedix.test').expect(200);
  });

  it('suspends until a day or until reactivated, ending the sessions; reactivating lifts every kind', async () => {
    const gus = await user('gus');
    const s = (await appLogin('gus@tedix.test').expect(200)).body.data;
    expect((await admin().post(`/app_users/${gus}/suspend`, { until: '2020-01-01' }).expect(422)).body.errors.until).toEqual(['Choose today or a later day']);
    const until = (await q<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date + 7, 'YYYY-MM-DD') AS d`))[0].d;
    const res = await admin().post(`/app_users/${gus}/suspend`, { until }).expect(200);
    expect(res.body.data).toMatchObject({ state: 'suspended', suspension: { kind: 'until', until }, activeSessions: 0 });
    expect((await refresh(s.refreshToken)).status).toBe(401);
    expect((await appLogin('gus@tedix.test').expect(403)).body.code).toBe('ACCOUNT_DISABLED');

    expect((await admin().post(`/app_users/${gus}/suspend`, {}).expect(200)).body.data).toMatchObject({ status: 1, suspension: { kind: 'indefinite' } });
    expect((await admin().post(`/app_users/${gus}/reactivate`).expect(200)).body.data).toMatchObject({ state: 'active', status: 0, suspension: null });
    await appLogin('gus@tedix.test').expect(200);
    expect((await admin().post(`/app_users/${gus}/reactivate`).expect(422)).body.message).toBe('This account is not suspended.');

    // The old admin's blacklist (and Rails' black_list_users row) is lifted too.
    await x(`UPDATE accounts SET is_blacklisted = true WHERE id = ${gus}`);
    await x(`INSERT INTO black_list_users (account_id, created_at, updated_at) VALUES (${gus}, now(), now())`);
    expect((await admin().get(`/app_users/${gus}`)).body.data.suspension).toEqual({ kind: 'blocked' });
    await admin().post(`/app_users/${gus}/reactivate`).expect(200);
    expect(await q(`SELECT is_blacklisted FROM accounts WHERE id = ${gus}`)).toEqual([{ is_blacklisted: false }]);
    expect(await q(`SELECT id FROM black_list_users WHERE account_id = ${gus}`)).toEqual([]);
  });

  it('signs the user out everywhere and sends the sign-in help emails', async () => {
    const hal = await user('hal');
    const s = (await appLogin('hal@tedix.test').expect(200)).body.data;
    expect((await admin().post(`/app_users/${hal}/sign_out`).expect(200)).body.data.activeSessions).toBe(0);
    expect((await refresh(s.refreshToken)).status).toBe(401);

    const reset = await admin().post(`/app_users/${hal}/password_reset`).expect(200);
    expect(reset.body.data.message).toBe('A password reset link was sent to hal@tedix.test.');
    expect(lastMail('hal@tedix.test')!.subject).toContain('Reset your Tedix password');
    expect((await admin().post(`/app_users/${hal}/resend_verification`).expect(422)).body.message).toBe('This email is already verified.');

    const ben = ids.ben;
    expect((await admin().post(`/app_users/${ben}/password_reset`).expect(422)).body.message).toMatch(/not verified yet/);
    await admin().post(`/app_users/${ben}/resend_verification`).expect(200);
    expect(lastMail('ben@tedix.test')!.subject).toContain('Verify your email address');
    const link = lastMail('ben@tedix.test')!.text.match(/token=([^\s&]+)/)![1];
    await http().post('/api/v1/signup/verify-email').send({ token: decodeURIComponent(link) }).expect(200);
  });

  it('deletes by anonymising, with the app refusals; a deleted account is read-only', async () => {
    const ivy = await user('ivy');
    await x(`INSERT INTO bx_block_stripe_integration_subscriptions (plan_id, account_id, status, active, created_at, updated_at) VALUES (1, ${ivy}, 'active', true, now(), now())`);
    expect((await admin().del(`/app_users/${ivy}`).expect(409)).body.message).toMatch(/active subscription/);
    await x(`UPDATE bx_block_stripe_integration_subscriptions SET status = 'canceled' WHERE account_id = ${ivy}`);
    const s = (await appLogin('ivy@tedix.test').expect(200)).body.data;

    const res = await admin().del(`/app_users/${ivy}`).expect(200);
    expect(res.body.data).toMatchObject({ state: 'deleted', email: `deleted-${ivy}@deleted.invalid`, userName: `deleted_${ivy}`, firstName: null, phone: null, signInMethods: [] });
    expect((await refresh(s.refreshToken)).status).toBe(401);
    expect((await appLogin('ivy@tedix.test')).status).toBe(401);
    expect((await admin().del(`/app_users/${ivy}`).expect(422)).body.message).toBe('This account is already deleted.');
    expect((await admin().put(`/app_users/${ivy}`, { firstName: 'Ivy' }).expect(422)).body.message).toBe('A deleted account cannot be edited.');
    expect((await admin().post(`/app_users/${ivy}/suspend`, {}).expect(422)).body.message).toBe('A deleted account cannot be suspended.');
    expect((await admin().post(`/app_users/${ivy}/sign_out`).expect(422)).body.message).toBe('You cannot sign out a deleted account.');
    // No notice email: the app's one says the user asked for it.
    expect(lastMail('ivy@tedix.test')).toBeUndefined();
  });
});
