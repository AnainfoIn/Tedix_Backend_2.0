/**
 * End-to-end tests for the admin API against a real Postgres.
 * Needs TEST_DATABASE_URL pointing at a throwaway database; the tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { currentTotp } from '../src/admin/auth/totp';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;

// Devise hash of "secret123" made by Ruby's bcrypt gem, as the Rails app stores it.
const DEVISE_HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

describeDb('admin API (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let ids: Record<string, number>;

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    prisma = new PrismaClient({ datasourceUrl: DB });
    const ddl = readFileSync(join(__dirname, 'rails-schema.sql'), 'utf8');
    for (const statement of ddl.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) {
      await prisma.$executeRawUnsafe(statement);
    }
    const now = "now()";
    await prisma.$executeRawUnsafe(
      `INSERT INTO roles (name, created_at, updated_at) VALUES ('Admin', ${now}, ${now}), ('sub_admin', ${now}, ${now}), ('Teacher', ${now}, ${now}), ('Editor', ${now}, ${now})`,
    );
    const roles = await prisma.role.findMany();
    const roleId = (name: string) => Number(roles.find((r) => r.name === name)!.id);
    await prisma.$executeRawUnsafe(
      `INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES
        ('admin@tedix.test', '${DEVISE_HASH}', ${roleId('Admin')}, ${now}, ${now}),
        ('sub@tedix.test', '${DEVISE_HASH}', ${roleId('sub_admin')}, ${now}, ${now}),
        ('viewer@tedix.test', '${DEVISE_HASH}', ${roleId('Editor')}, ${now}, ${now})`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO admin_users (email, encrypted_password, role_id, two_factor_enabled, google_secret, created_at, updated_at)
       VALUES ('otp@tedix.test', '${DEVISE_HASH}', ${roleId('Admin')}, true, '${TOTP_SECRET}', ${now}, ${now})`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO accounts (email, role_id, created_at, updated_at) VALUES ('kid@tedix.test', ${roleId('Teacher')}, ${now}, ${now})`,
    );
    ids = { Admin: roleId('Admin'), Teacher: roleId('Teacher'), Editor: roleId('Editor'), sub_admin: roleId('sub_admin') };

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  const login = (email: string, password = 'secret123') =>
    request(app.getHttpServer()).post('/admin/api/auth/login').send({ email, password });
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  it('answers the Rails-compatible health check', async () => {
    await request(app.getHttpServer()).get('/healthcheck').expect(200, 'Ok');
  });

  it('bootstraps an admin from environment variables', async () => {
    const { bootstrapAdmin } = await import('../src/prisma/bootstrap-admin');
    const { Logger } = await import('@nestjs/common');
    await bootstrapAdmin(prisma, new Logger('test'), { ADMIN_BOOTSTRAP_EMAIL: 'Boot@Tedix.test', ADMIN_BOOTSTRAP_PASSWORD: 'bootpass1' });
    await login('boot@tedix.test', 'bootpass1').expect(200);
    await bootstrapAdmin(prisma, new Logger('test'), { ADMIN_BOOTSTRAP_EMAIL: 'boot@tedix.test', ADMIN_BOOTSTRAP_PASSWORD: 'bootpass2' });
    await login('boot@tedix.test', 'bootpass2').expect(200);
    await prisma.adminUser.delete({ where: { email: 'boot@tedix.test' } });
  });

  it('reports database status without data', async () => {
    const res = await request(app.getHttpServer()).get('/healthcheck/db').expect(200);
    expect(res.body).toMatchObject({ database: 'ok', adminTablesPresent: true });
  });

  it('signs in with a password hashed by Rails/Devise', async () => {
    const res = await login(' Admin@Tedix.test ').expect(200);
    expect(res.body.data.otpRequired).toBe(false);
    expect(res.body.data.admin).toMatchObject({ email: 'admin@tedix.test', role: 'Admin' });
    adminToken = res.body.data.token;
  });

  it('rejects a wrong password and requests without a token', async () => {
    await login('admin@tedix.test', 'nope').expect(401);
    await request(app.getHttpServer()).get('/admin/api/roles').expect(401);
    await request(app.getHttpServer()).get('/admin/api/roles').set(auth('garbage')).expect(401);
  });

  it('asks for the authenticator code when 2FA is on', async () => {
    const step1 = await login('otp@tedix.test').expect(200);
    expect(step1.body.data).toEqual({ otpRequired: true, challengeToken: expect.any(String) });
    const challengeToken = step1.body.data.challengeToken;

    // The challenge token is not a session token.
    await request(app.getHttpServer()).get('/admin/api/auth/me').set(auth(challengeToken)).expect(401);
    await request(app.getHttpServer()).post('/admin/api/auth/verify-otp').send({ challengeToken, otp: '000000' }).expect(401);
    const step2 = await request(app.getHttpServer())
      .post('/admin/api/auth/verify-otp')
      .send({ challengeToken, otp: currentTotp(TOTP_SECRET) })
      .expect(200);
    expect(step2.body.data.admin.email).toBe('otp@tedix.test');
  });

  it('lists the roles read-only, with their purpose and usage', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/api/roles?page=1&perPage=2&sort=id&order=DESC')
      .set(auth(adminToken))
      .expect(200);
    expect(res.body.total).toBe(4);
    expect(res.body.data.map((r: { name: string }) => r.name)).toEqual(['Editor', 'Teacher']);
    const all = await request(app.getHttpServer()).get('/admin/api/roles?sort=id&order=ASC').set(auth(adminToken)).expect(200);
    const admin = all.body.data.find((r: { name: string }) => r.name === 'Admin');
    const admins = await prisma.adminUser.count({ where: { roleId: BigInt(ids.Admin) } });
    expect(admin).toMatchObject({ kind: 'admin', adminUsersCount: admins, accountsCount: 0 });
    expect(all.body.data.find((r: { name: string }) => r.name === 'Teacher')).toMatchObject({ kind: 'app', accountsCount: 1 });
    expect(all.body.data.find((r: { name: string }) => r.name === 'Editor')).toMatchObject({ kind: 'other' });
    const one = await request(app.getHttpServer()).get(`/admin/api/roles/${ids.Teacher}`).set(auth(adminToken)).expect(200);
    expect(one.body.data.description).toContain('teacher');
    const search = await request(app.getHttpServer()).get('/admin/api/roles?q=edi').set(auth(adminToken)).expect(200);
    expect(search.body.data).toHaveLength(1);
    await request(app.getHttpServer()).get('/admin/api/roles?sort=encrypted_password').set(auth(adminToken)).expect(400);
  });

  it('has no way to rename or delete roles', async () => {
    await request(app.getHttpServer()).put(`/admin/api/roles/${ids.Teacher}`).set(auth(adminToken)).send({ name: 'Tutor' }).expect(404);
    await request(app.getHttpServer()).delete(`/admin/api/roles/${ids.Editor}`).set(auth(adminToken)).expect(404);
    expect((await prisma.role.findMany()).map((r) => r.name).sort()).toEqual(['Admin', 'Editor', 'Teacher', 'sub_admin']);
  });

  it('applies sub_admin and read-only permissions', async () => {
    const sub = (await login('sub@tedix.test')).body.data.token;
    await request(app.getHttpServer()).get('/admin/api/roles').set(auth(sub)).expect(200);
    await request(app.getHttpServer()).get('/admin/api/admin_users').set(auth(sub)).expect(403);

    const viewer = (await login('viewer@tedix.test')).body.data.token;
    await request(app.getHttpServer()).get('/admin/api/admin_users').set(auth(viewer)).expect(200);
    await request(app.getHttpServer()).post('/admin/api/admin_users').set(auth(viewer)).send({ email: 'x@tedix.test' }).expect(403);
  });

  it('creates admins with the Admin role and validates email and password', async () => {
    const invalid = await request(app.getHttpServer())
      .post('/admin/api/admin_users')
      .set(auth(adminToken))
      .send({ email: ' ADMIN@tedix.test ', password: 'abc', passwordConfirmation: 'abd' })
      .expect(422);
    expect(invalid.body.errors.email).toContain('Email is already used by another admin');
    expect(invalid.body.errors.password).toEqual(
      expect.arrayContaining(['Password is too short (minimum is 10 characters)', "Password confirmation doesn't match with password"]),
    );
    const badEmail = await request(app.getHttpServer())
      .post('/admin/api/admin_users')
      .set(auth(adminToken))
      .send({ email: 'someone@tedix', password: 'Welcome2026x', passwordConfirmation: 'Welcome2026x' })
      .expect(422);
    expect(badEmail.body.errors.email).toContain('Email must be a valid email address');

    // A role in the request is ignored: admins always get the Admin role.
    const created = await request(app.getHttpServer())
      .post('/admin/api/admin_users')
      .set(auth(adminToken))
      .send({ email: 'New@Tedix.test', roleId: ids.Teacher, password: 'Welcome2026x', passwordConfirmation: 'Welcome2026x' })
      .expect(201);
    expect(created.body.data).toMatchObject({ email: 'new@tedix.test', role: { name: 'Admin' }, twoFactorEnabled: false });
    expect(created.body.data).not.toHaveProperty('encryptedPassword');
    expect(created.body.data).not.toHaveProperty('googleSecret');
    const stored = await prisma.adminUser.findUniqueOrThrow({ where: { id: BigInt(created.body.data.id) } });
    expect(stored.encryptedPassword).toMatch(/^\$2[aby]\$12\$/);
    await login('new@tedix.test', 'Welcome2026x').expect(200);
  });

  it("edits another admin's email, resets their password and 2FA, and never shows a 2FA secret", async () => {
    const id = (await prisma.adminUser.findUniqueOrThrow({ where: { email: 'new@tedix.test' } })).id.toString();
    const newToken = (await login('new@tedix.test', 'Welcome2026x').expect(200)).body.data.token;

    const clash = await request(app.getHttpServer()).put(`/admin/api/admin_users/${id}`).set(auth(adminToken)).send({ email: 'OTP@tedix.test' }).expect(422);
    expect(clash.body.errors.email).toContain('Email is already used by another admin');
    const renamed = await request(app.getHttpServer()).put(`/admin/api/admin_users/${id}`).set(auth(adminToken)).send({ email: 'Renamed@Tedix.test', password: 'ignored123' }).expect(200);
    expect(renamed.body.data.email).toBe('renamed@tedix.test');
    await login('renamed@tedix.test', 'Welcome2026x').expect(200); // the password did not change

    const weak = await request(app.getHttpServer()).post(`/admin/api/admin_users/${id}/reset_password`).set(auth(adminToken)).send({ password: 'renamed1234', passwordConfirmation: 'renamed1234' }).expect(422);
    expect(weak.body.errors.password).toContain('Password must not contain the email address');
    await request(app.getHttpServer()).post(`/admin/api/admin_users/${id}/reset_password`).set(auth(adminToken)).send({ password: 'Changed2026x', passwordConfirmation: 'Changed2026x' }).expect(200);
    // Resetting the password signs that admin out everywhere.
    await request(app.getHttpServer()).get('/admin/api/auth/me').set(auth(newToken)).expect(401);
    await login('renamed@tedix.test', 'Changed2026x').expect(200);

    // 2FA: only the owner sets it up; another admin can only reset it.
    const otp = await prisma.adminUser.findUniqueOrThrow({ where: { email: 'otp@tedix.test' } });
    const shown = await request(app.getHttpServer()).get(`/admin/api/admin_users/${otp.id}`).set(auth(adminToken)).expect(200);
    expect(shown.body.data.twoFactorEnabled).toBe(true);
    expect(JSON.stringify(shown.body)).not.toContain(TOTP_SECRET);
    const list = await request(app.getHttpServer()).get('/admin/api/admin_users?twoFactorEnabled=true').set(auth(adminToken)).expect(200);
    expect(list.body.data.map((a: { email: string }) => a.email)).toEqual(['otp@tedix.test']);
    expect(JSON.stringify(list.body)).not.toContain(TOTP_SECRET);
    await request(app.getHttpServer()).post(`/admin/api/admin_users/${otp.id}/enable_2fa`).set(auth(adminToken)).expect(404);
    await request(app.getHttpServer()).post(`/admin/api/admin_users/${id}/reset_2fa`).set(auth(adminToken)).expect(422);
  });

  it('does not let admins delete or reset their own account from Admin Users', async () => {
    const me = (await request(app.getHttpServer()).get('/admin/api/auth/me').set(auth(adminToken)).expect(200)).body.data.id;
    const self = (path: string) => request(app.getHttpServer()).post(`/admin/api/admin_users/${me}/${path}`).set(auth(adminToken));
    expect((await request(app.getHttpServer()).delete(`/admin/api/admin_users/${me}`).set(auth(adminToken)).expect(422)).body.message).toBe('You cannot delete your own account.');
    await request(app.getHttpServer()).put(`/admin/api/admin_users/${me}`).set(auth(adminToken)).send({ email: 'me2@tedix.test' }).expect(422);
    await self('reset_password').send({ password: 'Changed2026x', passwordConfirmation: 'Changed2026x' }).expect(422);
    await self('reset_2fa').expect(422);
  });

  it('always keeps one admin, even when two admins delete each other at the same moment', async () => {
    // Leave exactly two Admin-role admins (others moved to another role for this test).
    const others = await prisma.adminUser.findMany({ where: { roleId: BigInt(ids.Admin) }, select: { id: true } });
    await prisma.adminUser.updateMany({ where: { roleId: BigInt(ids.Admin) }, data: { roleId: BigInt(ids.Editor) } });
    await prisma.$executeRawUnsafe(
      `INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES
        ('a@tedix.test', '${DEVISE_HASH}', ${ids.Admin}, now(), now()), ('b@tedix.test', '${DEVISE_HASH}', ${ids.Admin}, now(), now())`,
    );
    const a = await prisma.adminUser.findUniqueOrThrow({ where: { email: 'a@tedix.test' } });
    const b = await prisma.adminUser.findUniqueOrThrow({ where: { email: 'b@tedix.test' } });
    const [ta, tb] = [(await login('a@tedix.test')).body.data.token, (await login('b@tedix.test')).body.data.token];
    const results = await Promise.all([
      request(app.getHttpServer()).delete(`/admin/api/admin_users/${b.id}`).set(auth(ta)),
      request(app.getHttpServer()).delete(`/admin/api/admin_users/${a.id}`).set(auth(tb)),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([401, 422]).toContain(statuses[1]); // refused as the last admin, or already signed out
    expect(await prisma.adminUser.count({ where: { email: { in: ['a@tedix.test', 'b@tedix.test'] } } })).toBe(1);
    await prisma.adminUser.deleteMany({ where: { email: { in: ['a@tedix.test', 'b@tedix.test'] } } });
    await prisma.adminUser.updateMany({ where: { id: { in: others.map((o) => o.id) } }, data: { roleId: BigInt(ids.Admin) } });
  });

  it('lets each admin manage their own email, password and 2FA in My Account', async () => {
    await request(app.getHttpServer()).post('/admin/api/admin_users').set(auth(adminToken))
      .send({ email: 'self@tedix.test', password: 'Welcome2026x', passwordConfirmation: 'Welcome2026x' }).expect(201);
    let token = (await login('self@tedix.test', 'Welcome2026x').expect(200)).body.data.token;
    const other = (await login('self@tedix.test', 'Welcome2026x')).body.data.token;
    const api = (method: 'get' | 'put' | 'post', path: string, t = token) => request(app.getHttpServer())[method](`/admin/api/account${path}`).set(auth(t));

    expect((await api('get', '').expect(200)).body.data).toMatchObject({ email: 'self@tedix.test', role: 'Admin', twoFactorEnabled: false });

    // Email: needs the current password.
    expect((await api('put', '/email').send({ email: 'me@tedix.test', currentPassword: 'nope' }).expect(422)).body.errors.currentPassword).toEqual(['Current password is incorrect']);
    expect((await api('put', '/email').send({ email: 'otp@tedix.test', currentPassword: 'Welcome2026x' }).expect(422)).body.errors.email).toContain('Email is already used by another admin');
    expect((await api('put', '/email').send({ email: ' Me@Tedix.test ', currentPassword: 'Welcome2026x' }).expect(200)).body.data.email).toBe('me@tedix.test');

    // Password: current password, rules, must differ; this device gets a new session, others are signed out.
    await api('put', '/password').send({ currentPassword: 'Welcome2026x', password: 'Welcome2026x', passwordConfirmation: 'Welcome2026x' }).expect(422);
    const changed = await api('put', '/password').send({ currentPassword: 'Welcome2026x', password: 'Another2026y', passwordConfirmation: 'Another2026y' }).expect(200);
    await api('get', '').expect(401);
    await request(app.getHttpServer()).get('/admin/api/auth/me').set(auth(other)).expect(401);
    token = changed.body.data.token;
    expect(changed.body.data.admin.email).toBe('me@tedix.test');
    await api('get', '').expect(200);

    // 2FA: nothing is saved until a correct code is entered.
    const setup = (await api('post', '/2fa/setup').expect(200)).body.data;
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.qrCodeSvg).toContain('<svg');
    expect((await api('get', '')).body.data.twoFactorEnabled).toBe(false);
    await request(app.getHttpServer()).get('/admin/api/auth/me').set(auth(setup.setupToken)).expect(401); // not a session token
    expect((await api('post', '/2fa/enable').send({ setupToken: setup.setupToken, code: '000000' }).expect(422)).body.errors.code).toBeDefined();
    await api('post', '/2fa/enable').send({ setupToken: 'garbage', code: currentTotp(setup.secret) }).expect(422);
    // Another admin's setup token can't be used here.
    const otherSetup = (await request(app.getHttpServer()).post('/admin/api/account/2fa/setup').set(auth(adminToken)).expect(200)).body.data;
    await api('post', '/2fa/enable').send({ setupToken: otherSetup.setupToken, code: currentTotp(otherSetup.secret) }).expect(422);
    expect((await api('post', '/2fa/enable').send({ setupToken: setup.setupToken, code: currentTotp(setup.secret) }).expect(200)).body.data.twoFactorEnabled).toBe(true);
    await api('post', '/2fa/setup').expect(422);
    expect((await login('me@tedix.test', 'Another2026y')).body.data.otpRequired).toBe(true);

    // Turning it off needs the password and a code.
    await api('post', '/2fa/disable').send({ currentPassword: 'Another2026y', code: '000000' }).expect(422);
    await api('post', '/2fa/disable').send({ currentPassword: 'wrong', code: currentTotp(setup.secret) }).expect(422);
    expect((await api('post', '/2fa/disable').send({ currentPassword: 'Another2026y', code: currentTotp(setup.secret) }).expect(200)).body.data.twoFactorEnabled).toBe(false);
    expect((await login('me@tedix.test', 'Another2026y')).body.data.otpRequired).toBe(false);
  }, 30_000); // many bcrypt (cost 12) hashes

  it('limits wrong current-password attempts in My Account', async () => {
    const token = (await login('me@tedix.test', 'Another2026y')).body.data.token;
    for (let i = 0; i < 10; i++) {
      await request(app.getHttpServer()).put('/admin/api/account/email').set(auth(token)).send({ email: 'x@tedix.test', currentPassword: 'wrong' }).expect(422);
    }
    await request(app.getHttpServer()).put('/admin/api/account/email').set(auth(token)).send({ email: 'x@tedix.test', currentPassword: 'Another2026y' }).expect(429);
  });

  it('shows dashboard numbers', async () => {
    const res = await request(app.getHttpServer()).get('/admin/api/dashboard').set(auth(adminToken)).expect(200);
    expect(res.body.data).toEqual({ adminUsers: await prisma.adminUser.count(), roles: 4, appAccounts: 1 });
  });

});
