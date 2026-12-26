/**
 * End-to-end tests of Premium (db change 030) against a real Postgres: what a student has (GET /me/premium, /me), before and
 * after the change, and the grants behind Paid Premium: kept, given, ended, run out, audited. The arenas' own entry rules with
 * grants are in campaign-arena.e2e-spec.ts. Needs TEST_DATABASE_URL pointing at a throwaway database: its tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { EntitlementsService } from '../src/app-api/entitlements/entitlements.service';
import { GivePremium, PremiumGrantsService } from '../src/app-api/entitlements/premium-grants.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
const CHANGE = '030-premium-grants';
/** bcrypt of "secret123" */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';

/** Splits a SQL file into statements, keeping $$ ... $$ blocks whole; BEGIN / COMMIT / SET LOCAL dropped. */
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

describeDb('Premium (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let grants: PremiumGrantsService;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const get = (who: string, url = '/me/premium') => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
  const premium = async (who: string) => (await get(who)).body.data;
  const now = "(now() AT TIME ZONE 'UTC')";
  const sqlOf = (file: string) => statements(readFileSync(join(ROOT, 'db', 'changes', CHANGE, file), 'utf8'));
  const run = (file: string) => prisma.$transaction(sqlOf(file).map((s) => prisma.$executeRawUnsafe(s)));
  const HOUR = 3_600_000;
  const system = { type: 'system' } as const;
  const give = (who: string, p: Partial<GivePremium> = {}) =>
    prisma.$transaction((tx) => grants.give(tx, { accountId: BigInt(ids[who]), source: 'gift', endsAt: new Date(Date.now() + 24 * HOUR), actor: system, ...p }));
  const end = (grantId: bigint, reason = 'test') => prisma.$transaction((tx) => grants.end(tx, { grantId, reason, actor: { type: 'admin', id: 7n } }));
  const flag = async (who: string) => (await q(`SELECT payment_premium AS p FROM accounts WHERE id = ${ids[who]}`))[0].p;
  const rows = (who: string) => q(`SELECT source, source_ref, ends_at, ended_at, end_reason FROM premium_grants WHERE account_id = ${ids[who]} ORDER BY id`);
  const audit = (who: string) => q(`SELECT actor_type, actor_id, action, target_type, before, after, reason FROM billing_audit_log WHERE account_id = ${ids[who]} ORDER BY id`);

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 'days', true, ${now}, ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'C', 1, ${now}, ${now})`);
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${i}, 1, 'S${i}', 't', 'c', ${now}, ${now})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (2, 'Student', ${now}, ${now})`);
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${now}, ${now})`);
    for (const [who, xp, paid] of [['free', 999, 'NULL'], ['learn', 1000, 'false'], ['legacy', 0, 'true'], ['keeps', 0, 'true'], ['gift', 0, 'NULL'], ['two', 0, 'false'], ['late', 0, 'false'], ['race', 0, 'false'], ['now', 0, 'false'], ['other', 0, 'false']] as const) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, learning_premium, payment_premium, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, ${xp}, ${xp >= 1000}, ${paid}, ${now}, ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES (${ids.learn}, ${i}, ${now}, false, ${now}, ${now}), (${ids.free}, ${i}, ${now}, false, ${now}, ${now})`);
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d) && d < CHANGE).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    grants = app.get(PremiumGrantsService);
    for (const who of Object.keys(ids)) {
      const r = await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!r.body.data?.accessToken) throw new Error(`login failed for ${who}: ${r.status} ${JSON.stringify(r.body)}`);
      tokens[who] = r.body.data.accessToken;
    }
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  const FREE = {
    tier: 'freemium', premium: false, learning: { active: false, xp: 999, xpNeeded: 1000 }, paid: { active: false, sources: [], until: null },
    periodicArena: { unlimited: false, freeCompetitions: { limit: 3, used: 0, left: 3 }, attemptsPerCompetition: 3 }, specialArena: { unlocked: false, shadows: 5, shadowsNeeded: 5 },
  };
  const everybody = async () => Promise.all(['free', 'learn', 'legacy'].map(premium));
  let before: unknown;

  it('needs a signed-in student', async () => {
    expect((await http().get('/api/v1/me/premium')).body.code).toBe('ACCESS_TOKEN_INVALID');
  });

  it('works before db change 030: payment_premium and the XP, as until now', async () => {
    expect(await premium('free')).toEqual(FREE);
    expect(await premium('learn')).toMatchObject({ tier: 'learning', premium: true, periodicArena: { unlimited: true }, specialArena: { unlocked: true, shadows: 5 } });
    expect(await premium('legacy')).toMatchObject({ tier: 'paid', premium: true, paid: { active: true, sources: ['legacy'], until: null }, specialArena: { unlocked: false, shadows: 0 } });
    expect((await get('learn', '/me')).body.data).toMatchObject({ premium: { active: true, tier: 'learning' }, xp: { learningPremium: true, paymentPremium: false } });
    expect(await grants.syncDue()).toBe(0);
    before = await everybody();
  });

  it('db change 030 gives nobody anything and takes nothing away', async () => {
    const accounts = () => q('SELECT * FROM accounts ORDER BY id');
    const untouched = await accounts();
    await run('up.sql');
    await expect(run('up.sql')).rejects.toThrow(/already applied/);
    expect(await accounts()).toEqual(untouched);
    expect(await everybody()).toEqual(before);
    expect(await grants.syncDue()).toBe(0);
    expect(await accounts()).toEqual(untouched);
    expect(await q('SELECT 1 FROM premium_grants')).toEqual([]);
  });

  it('a gift: Paid Premium until its end, with the summary and an audit row; the same source gives it once', async () => {
    const endsAt = new Date(Date.now() + 24 * HOUR);
    const first = await give('gift', { source: 'prize', sourceRef: 'allocation:12', endsAt, reason: 'TIP prize' });
    expect(first.created).toBe(true);
    expect(await premium('gift')).toMatchObject({ tier: 'paid', premium: true, paid: { active: true, sources: ['prize'], until: endsAt.toISOString() }, periodicArena: { unlimited: true } });
    expect(await flag('gift')).toBe(true);
    const again = await give('gift', { source: 'prize', sourceRef: 'allocation:12', endsAt: null });
    expect([again.created, again.grant.id, again.grant.endsAt]).toEqual([false, first.grant.id, endsAt]);
    expect(await audit('gift')).toEqual([expect.objectContaining({ actor_type: 'system', action: 'premium_grant.given', target_type: 'premium_grant', reason: 'TIP prize', after: expect.objectContaining({ source: 'prize', endsAt: endsAt.toISOString() }) })]);
    await expect(give('other', { source: 'prize', sourceRef: 'allocation:12' })).rejects.toThrow(/another account/);
    expect([await flag('other'), await rows('other')]).toEqual([false, []]);
  });

  it('Paid Premium from before stays when a later subscription ends', async () => {
    const { grant } = await give('keeps', { source: 'subscription', sourceRef: 'sub_1' });
    expect((await rows('keeps')).map((r) => r.source)).toEqual(['legacy', 'subscription']);
    expect((await premium('keeps')).paid).toEqual({ active: true, sources: ['subscription', 'legacy'], until: null });
    expect((await end(grant.id, 'Subscription ended')).ended).toBe(true);
    expect((await premium('keeps')).paid).toEqual({ active: true, sources: ['legacy'], until: null });
    expect(await flag('keeps')).toBe(true);
    expect((await audit('keeps')).map((a) => a.action)).toEqual(['premium_grant.legacy_recorded', 'premium_grant.given', 'premium_grant.ended']);
  });

  it('Premium given now counts at once, every time', async () => {
    for (let i = 0; i < 20; i++) {
      const { grant } = await give('now');
      expect([i, await flag('now'), (await premium('now')).tier]).toEqual([i, true, 'paid']);
      await end(grant.id);
      expect([i, await flag('now'), (await premium('now')).tier]).toEqual([i, false, 'freemium']);
    }
  });

  it('two grants: ending one keeps Premium, ending the last closes it; ending twice changes nothing', async () => {
    const a = await give('two', { source: 'subscription', sourceRef: 'sub_2' });
    const b = await give('two');
    await end(a.grant.id);
    expect([(await premium('two')).tier, await flag('two')]).toEqual(['paid', true]);
    await end(b.grant.id);
    expect([(await premium('two')).tier, await flag('two')]).toEqual(['freemium', false]);
    expect((await end(b.grant.id)).ended).toBe(false);
    const log = await audit('two');
    expect(log).toHaveLength(4);
    expect(log[3]).toMatchObject({ actor_type: 'admin', actor_id: 7n, before: { endedAt: null }, reason: 'test' });
    // Learning Premium is not touched by any of it.
    await x(`UPDATE accounts SET total_xp = 1000 WHERE id = ${ids.two}`);
    expect(await premium('two')).toMatchObject({ tier: 'learning', premium: true });
  });

  it('grants start and run out by the clock, at once for the student; the summary follows', async () => {
    const { grant } = await give('late', { startsAt: new Date(Date.now() + HOUR) });
    expect([(await premium('late')).tier, await flag('late')]).toEqual(['freemium', false]);
    await x(`UPDATE premium_grants SET starts_at = now() - interval '1 hour' WHERE id = ${grant.id}`);
    expect([(await premium('late')).tier, await flag('late')]).toEqual(['paid', false]);
    expect(await grants.syncDue()).toBe(1);
    expect(await flag('late')).toBe(true);
    await x(`UPDATE premium_grants SET ends_at = now() - interval '1 second' WHERE id = ${grant.id}`);
    expect([(await premium('late')).tier, await flag('late')]).toEqual(['freemium', true]);
    expect((await end(grant.id)).ended).toBe(false);
    expect(await grants.syncDue()).toBe(1);
    expect(await flag('late')).toBe(false);
    // The account without grants keeps what it had.
    expect(await flag('legacy')).toBe(true);
  });

  it('the same subscription confirmed five times at once gives Premium once', async () => {
    const all = await Promise.all(Array.from({ length: 5 }, () => give('race', { source: 'subscription', sourceRef: 'sub_race' })));
    expect(all.filter((r) => r.created)).toHaveLength(1);
    expect(await rows('race')).toHaveLength(1);
    expect(await audit('race')).toHaveLength(1);
  });

  it('a change that fails is undone whole: no grant, no summary, no audit row', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await grants.give(tx, { accountId: BigInt(ids.other), source: 'gift', endsAt: null, actor: system });
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect([await flag('other'), await rows('other'), await audit('other')]).toEqual([false, [], []]);
    await expect(give('other', { endsAt: new Date(Date.now() - HOUR) })).rejects.toThrow(/premium_grants_period/);
  });

  it('the audit log cannot be changed, and the undo is refused while grants are recorded', async () => {
    for (const sql of [`UPDATE billing_audit_log SET reason = 'x'`, 'DELETE FROM billing_audit_log', 'TRUNCATE billing_audit_log']) await expect(x(sql)).rejects.toThrow(/cannot be changed or deleted/);
    await expect(run('down.sql')).rejects.toThrow(/tables are kept/);
    expect((await q('SELECT COUNT(*)::int AS n FROM premium_grants'))[0].n).toBeGreaterThan(0);
  });

  it('Freemium has no limit but the two arenas: the service answers the same inside a transaction', async () => {
    const e = await prisma.$transaction((tx) => app.get(EntitlementsService).of(BigInt(ids.free), tx));
    expect(e.tier).toBe('freemium');
    expect(await premium('free')).toEqual(FREE);
  });
});
