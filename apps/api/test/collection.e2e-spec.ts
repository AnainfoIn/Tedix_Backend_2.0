/**
 * End-to-end tests of the Collection (Shadows and Shields) against a real Postgres: what each student sees, what stays
 * hidden, claiming a Shield, activating it, and the XP it boosts. Needs TEST_DATABASE_URL pointing at a throwaway database: its tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ShadowRewardService } from '../src/app-api/rewards/shadow-reward.service';
import { CollectionService } from '../src/app-api/collection/collection.service';
import { XP_KEYS, XpService } from '../src/app-api/xp/xp.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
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

describeDb('Collection (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const get = (who: string) => http().get('/api/v1/collection').set('Authorization', `Bearer ${tokens[who]}`);
  const claim = (who: string, shield: number | string, body: object = {}) => http().post(`/api/v1/shields/${shield}/claim`).set('Authorization', `Bearer ${tokens[who]}`).send(body);
  const activate = (who: string, shield: number | string, body: object = {}) => http().post(`/api/v1/shields/${shield}/activate`).set('Authorization', `Bearer ${tokens[who]}`).send(body);
  const shadowsOf = (shield: any) => shield.categories.flatMap((c: any) => c.shadows);
  const now = "(now() AT TIME ZONE 'UTC')";
  const own = (who: string, ...shadows: number[]) =>
    x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES ${shadows.map((s) => `(${ids[who]}, ${s}, ${now}, false, ${now}, ${now})`).join(', ')}`);
  /** XP, rewards and every row the student earned, except the Shield claims. */
  const progress = async () =>
    JSON.stringify(await q(`SELECT (SELECT json_agg(json_build_array(id, total_xp, learning_premium) ORDER BY id) FROM accounts) AS a, (SELECT json_agg(s ORDER BY id) FROM account_shadows s) AS s,
      (SELECT COUNT(*)::int FROM bx_block_educational_gamification_accounts_event_points) AS xp`));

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
    // 1 Focus: Shadows 1, 2 (first category), 3 (second category). 2 Team: none. 3 Retired: inactive, Shadow 4.
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES
      (1, 'Focus', '<p>Secret power</p><script>alert(1)</script>', 2, 1, 'days', true, '2026-01-01', ${now}), (2, 'Team', 'Team secret', 2, 1, 'days', true, '2026-01-02', ${now}),
      (3, 'Retired', 'Old power', 2, 1, 'days', false, '2026-01-03', ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Late', 2, ${now}, ${now}), (2, 1, 'Early', 1, ${now}, ${now}), (3, 3, 'Old', 1, ${now}, ${now}), (4, 1, 'Empty', 3, ${now}, ${now})`);
    await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES
      (1, 2, 'Doubt', 'Sure?', '<p onclick="x()">d</p>', '2026-01-01', ${now}), (2, 2, 'Ping', 'Ping!', 'p', '2026-01-02', ${now}), (3, 1, 'Bullie', 'Hehe', 'b', '2026-01-01', ${now}), (4, 3, 'Ghost', 'Boo', 'g', '2026-01-01', ${now})`);
    await x(`INSERT INTO active_storage_blobs (id, key, filename, byte_size, checksum, service_name, created_at) SELECT i, 'blob' || i, i || '.png', 1, 'x', 'minio', ${now} FROM generate_series(1, 14) i`);
    await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) SELECT 'image', 'BxBlockEducationalGamification::Shadow', i, i, ${now} FROM generate_series(1, 4) i`);
    await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) SELECT 'image', 'BxBlockEducationalGamification::Shield', i, i + 10, ${now} FROM generate_series(1, 3) i`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (2, 'Student', ${now}, ${now})`);
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${now}, ${now})`);
    for (const who of ['new', 'part', 'full', 'owner', 'old', 'mover', 'editor']) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 70, ${now}, ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    await own('part', 1);
    await own('full', 1, 2, 3);
    await own('old', 4);
    // The old app: a Shield unlocked and activated with fewer Shadows than it has now.
    await x(`INSERT INTO account_shields (account_id, shield_id, unlocked_at, active, activated_at, active_until, created_at, updated_at) VALUES (${ids.owner}, 1, '2026-02-01', true, '2026-02-01', '2026-02-02', ${now}, ${now})`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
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

  it('needs a signed-in student', async () => {
    expect((await http().get('/api/v1/collection')).body.code).toBe('ACCESS_TOKEN_INVALID');
    expect((await http().post('/api/v1/shields/1/claim')).body.code).toBe('ACCESS_TOKEN_INVALID');
    expect((await http().post('/api/v1/shields/1/activate')).body.code).toBe('ACCESS_TOKEN_INVALID');
  });

  it('a new student sees the slots and nothing of what is locked', async () => {
    const r = await get('new');
    expect(r.status).toBe(200);
    const locked = (id: number, slot: number) => ({ id, slot, unlocked: false });
    expect(r.body.data).toEqual({
      summary: { shadows: { unlocked: 0, total: 3 }, shields: { unlocked: 0, total: 2 } },
      currentShieldId: 1,
      activeBoost: null,
      shields: [
        { id: 1, position: 1, name: 'Focus', status: 'locked', progress: { unlocked: 0, total: 3 }, unlockedAt: null, content: null, imageUrl: null, boost: { status: 'locked', canActivate: false, multiplier: 2, durationValue: 1, durationUnit: 'days', activatedAt: null, activeUntil: null, remainingSeconds: 0 }, categories: [
          { id: 2, position: 1, name: 'Early', progress: { unlocked: 0, total: 2 }, shadows: [locked(1, 1), locked(2, 2)] },
          { id: 1, position: 2, name: 'Late', progress: { unlocked: 0, total: 1 }, shadows: [locked(3, 3)] },
          { id: 4, position: 3, name: 'Empty', progress: { unlocked: 0, total: 0 }, shadows: [] },
        ] },
        { id: 2, position: 2, name: 'Team', status: 'coming_soon', progress: { unlocked: 0, total: 0 }, unlockedAt: null, content: null, imageUrl: null, boost: { status: 'locked', canActivate: false, multiplier: 2, durationValue: 1, durationUnit: 'days', activatedAt: null, activeUntil: null, remainingSeconds: 0 }, categories: [] },
      ],
    });
    expect(JSON.stringify(r.body)).not.toMatch(/Doubt|Ping|Bullie|Ghost|Retired|secret|Secret|blob/);
  });

  it('shows the cards of unlocked Shadows only, with cleaned content', async () => {
    const focus = (await get('part')).body.data.shields[0];
    expect(focus).toMatchObject({ status: 'locked', progress: { unlocked: 1, total: 3 }, content: null, imageUrl: null });
    expect(focus.categories.map((c: any) => [c.name, c.progress])).toEqual([['Early', { unlocked: 1, total: 2 }], ['Late', { unlocked: 0, total: 1 }], ['Empty', { unlocked: 0, total: 0 }]]);
    expect(shadowsOf(focus)[0]).toMatchObject({ id: 1, slot: 1, unlocked: true, name: 'Doubt', tagline: 'Sure?', content: '<p>d</p>', imageUrl: 'memory://blob1' });
    expect(shadowsOf(focus).slice(1)).toEqual([{ id: 2, slot: 2, unlocked: false }, { id: 3, slot: 3, unlocked: false }]);
  });

  it('keeps what was earned: a Shield claimed in the old app, and Shadows of an inactive Shield', async () => {
    const owner = (await get('owner')).body.data;
    expect(owner.shields[0]).toMatchObject({ status: 'unlocked', progress: { unlocked: 0, total: 3 }, content: '<p>Secret power</p>', imageUrl: 'memory://blob11', unlockedAt: '2026-02-01T00:00:00.000Z' });
    expect(owner.summary.shields).toEqual({ unlocked: 1, total: 2 });
    const old = (await get('old')).body.data;
    expect(old.shields[2]).toMatchObject({ id: 3, status: 'locked', progress: { unlocked: 1, total: 1 } });
    expect(old.summary.shadows).toEqual({ unlocked: 1, total: 4 });
  });

  it('refuses a claim that is not earned, and writes nothing', async () => {
    const before = await progress();
    const part = await claim('part', 1, { unlocked: true, accountId: ids.full });
    expect([part.status, part.body.code, part.body.errors]).toEqual([409, 'SHIELD_NOT_COMPLETE', { shadows: ['1 of 3'] }]);
    expect((await claim('full', 2)).body.code).toBe('SHIELD_NOT_COMPLETE'); // no Shadows yet
    expect((await claim('old', 3)).status).toBe(404); // inactive
    expect((await claim('full', 999)).status).toBe(404);
    expect((await claim('full', 'abc')).body.code).toBe('VALIDATION_FAILED');
    expect(await progress()).toBe(before);
    expect(await q(`SELECT account_id::int AS a FROM account_shields`)).toEqual([{ a: ids.owner }]);
  });

  it('claims a complete Shield once, whatever the taps; XP and Shadows do not change', async () => {
    const before = await progress();
    expect((await get('full')).body.data.shields[0]).toMatchObject({ status: 'claimable', content: null, imageUrl: null });
    const answers = await Promise.all([1, 2, 3, 4].map(() => claim('full', 1)));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(answers.filter((r) => r.body.data.newlyUnlocked)).toHaveLength(1);
    expect(answers[0].body.data).toMatchObject({ shield: { status: 'unlocked', content: '<p>Secret power</p>', imageUrl: 'memory://blob11' }, summary: { shields: { unlocked: 1, total: 2 } } });
    // As Rails: unlocked, not activated (no XP boost).
    expect(await q(`SELECT shield_id::int AS s, active, activated_at, active_until, unlocked_at IS NOT NULL AS at FROM account_shields WHERE account_id = ${ids.full}`)).toEqual([
      { s: 1, active: false, activated_at: null, active_until: null, at: true },
    ]);
    expect(await progress()).toBe(before);
    // Already claimed in the old app: the row stays as it was.
    expect((await claim('owner', 1)).body.data).toMatchObject({ newlyUnlocked: false, shield: { status: 'unlocked' } });
    expect(await q(`SELECT active, activated_at IS NOT NULL AS at FROM account_shields WHERE account_id = ${ids.owner}`)).toEqual([{ active: true, at: true }]);
  });

  it('follows the order Shadows are earned in, up to the claim', async () => {
    const rewards = app.get(ShadowRewardService);
    for (const slot of [1, 2, 3]) {
      const won = await prisma.$transaction((tx) => rewards.unlockNext(tx, BigInt(ids.new), { type: 'Test', id: 0 }));
      const focus = (await get('new')).body.data.shields[0];
      expect(shadowsOf(focus).map((s: any) => s.unlocked)).toEqual([1, 2, 3].map((n) => n <= slot));
      expect(shadowsOf(focus)[slot - 1].name).toBe(won.shadow!.name);
      expect(focus.status).toBe(slot === 3 ? 'claimable' : 'locked');
    }
    expect((await claim('new', 1)).body.data.newlyUnlocked).toBe(true);
  });

  it('moves to the next Shield once all Shadows are earned, whatever is claimed or activated', async () => {
    const rewards = app.get(ShadowRewardService);
    const state = async () => {
      const d = (await get('mover')).body.data;
      return [d.currentShieldId, d.shields[0].status, d.shields[0].boost.status, d.shields[1].status];
    };
    const earn = () => prisma.$transaction((tx) => rewards.unlockNext(tx, BigInt(ids.mover), { type: 'Test', id: 0 }));
    // Team (Shield 2) gets two Shadows for this test.
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (20, 2, 'Together', 1, ${now}, ${now})`);
    await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (20, 20, 'Echo', 'e', 'e', '2026-01-01', ${now}), (21, 20, 'Wolf', 'w', 'w', '2026-01-02', ${now})`);
    try {
      expect(await state()).toEqual([1, 'locked', 'locked', 'locked']);
      await earn(); await earn();
      expect(await state()).toEqual([1, 'locked', 'locked', 'locked']);
      await earn();
      expect(await state()).toEqual([2, 'claimable', 'locked', 'locked']);
      // The next Shadow is one of the current Shield, while Shield 1 still waits for its claim.
      expect((await earn()).shadow!.name).toBe('Echo');
      expect(await state()).toEqual([2, 'claimable', 'locked', 'locked']);
      expect((await claim('mover', 1)).body.data.newlyUnlocked).toBe(true);
      expect(await state()).toEqual([2, 'unlocked', 'available', 'locked']);
      expect((await activate('mover', 1)).body.data.newlyActivated).toBe(true);
      expect(await state()).toEqual([2, 'unlocked', 'active', 'locked']);
      await earn();
      expect(await state()).toEqual([null, 'unlocked', 'active', 'claimable']); // every Shadow earned
    } finally {
      await x(`DELETE FROM account_shadows WHERE shadow_id IN (20, 21)`);
      await x(`DELETE FROM shadows WHERE id IN (20, 21)`);
      await x(`DELETE FROM shadow_categories WHERE id = 20`);
    }
  });

  // ------------------------------------------------------------------ activation and the XP boost

  const EVENTS = 'bx_block_educational_gamification_accounts_event_points';
  const total = async (who: string) => (await q(`SELECT total_xp AS n FROM accounts WHERE id = ${ids[who]}`))[0].n;
  const award = (who: string, key: string, meta: object = {}) => prisma.$transaction((tx) => app.get(XpService).award(tx, BigInt(ids[who]), key, { ...meta }, null));
  const shieldRow = async (who: string, shield: number) =>
    (await q(`SELECT active, xp_multiplier AS m, activated_at, active_until, EXTRACT(EPOCH FROM active_until - activated_at)::int AS seconds FROM account_shields WHERE account_id = ${ids[who]} AND shield_id = ${shield}`))[0];
  /** Moves the student's running boost into the past. */
  const endBoost = (who: string) => x(`UPDATE account_shields SET active_until = ${now} - interval '1 second' WHERE account_id = ${ids[who]} AND active = true`);

  it('refuses an activation that is not allowed, and writes nothing', async () => {
    // Three claimed Shields for "full": 1 (2x, 1 day), 4 (3x, 2 weeks), 5 (2x, 1 month); 3 is inactive.
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES
      (4, 'Triple', 'c', 3, 2, 'weeks', true, '2026-01-04', ${now}), (5, 'Month', 'c', 2, 1, 'months', true, '2026-01-05', ${now})`);
    await x(`INSERT INTO account_shields (account_id, shield_id, unlocked_at, active, created_at, updated_at) SELECT ${ids.full}, s, ${now}, false, ${now}, ${now} FROM unnest(ARRAY[3, 4, 5]) s`);
    const rows = () => q(`SELECT * FROM account_shields ORDER BY id`);
    const before = await rows();
    const part = await activate('part', 1, { accountId: ids.full, multiplier: 99 });
    expect([part.status, part.body.code]).toEqual([409, 'SHIELD_NOT_CLAIMED']);
    expect((await activate('full', 3)).status).toBe(404); // claimed, but switched off in the admin
    expect((await activate('full', 999)).status).toBe(404);
    expect((await activate('full', 'abc')).body.code).toBe('VALIDATION_FAILED');
    // Used in the old app: never again.
    const owner = await activate('owner', 1);
    expect([owner.status, owner.body.code, owner.body.errors]).toEqual([409, 'SHIELD_ALREADY_USED', { activeUntil: ['2026-02-02T00:00:00.000Z'] }]);
    expect((await get('owner')).body.data).toMatchObject({ activeBoost: null, shields: [{ boost: { status: 'expired', canActivate: false } }, {}, {}, {}] });
    expect(await rows()).toEqual(before);
    expect((await get('full')).body.data.shields.map((s: any) => [s.id, s.boost.status, s.boost.canActivate])).toEqual([
      [1, 'available', true], [2, 'locked', false], [3, 'available', false], [4, 'available', true], [5, 'available', true],
    ]);
  });

  it('activates one Shield, whatever the taps: the same Shield on two devices, or two Shields at once', async () => {
    const before = await total('full');
    const same = await Promise.all([1, 2, 3].map(() => activate('new', 1)));
    expect(same.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(same.filter((r) => r.body.data.newlyActivated)).toHaveLength(1);
    expect(new Set(same.map((r) => r.body.data.activeBoost.activeUntil)).size).toBe(1);

    const two = await Promise.all([activate('full', 1), activate('full', 4), activate('full', 5)]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const won = two.find((r) => r.status === 200)!.body.data;
    for (const r of two.filter((t) => t.status === 409)) {
      expect([r.body.code, r.body.errors]).toEqual(['SHIELD_BOOST_RUNNING', { shieldId: [String(won.shield.id)], activeUntil: [won.activeBoost.activeUntil] }]);
    }
    expect(await q(`SELECT count(*)::int AS n FROM account_shields WHERE account_id = ${ids.full} AND activated_at IS NOT NULL`)).toEqual([{ n: 1 }]);
    expect(await total('full')).toBe(before); // activating gives no XP
    // Start again from a clean state for the next tests.
    await x(`UPDATE account_shields SET active = false, activated_at = NULL, active_until = NULL, xp_multiplier = NULL WHERE account_id = ${ids.full}`);
  });

  it('keeps the record of the activation: Shield, multiplier, start, end, status', async () => {
    const r = await activate('full', 4);
    expect(r.body.data).toMatchObject({
      newlyActivated: true,
      activeBoost: { shieldId: 4, name: 'Triple', multiplier: 3 },
      shield: { id: 4, boost: { status: 'active', canActivate: false, multiplier: 3, durationValue: 2, durationUnit: 'weeks' } },
    });
    expect(r.body.data.activeBoost.remainingSeconds).toBeGreaterThan(14 * 86400 - 60);
    expect(await shieldRow('full', 4)).toMatchObject({ active: true, m: 3, seconds: 14 * 86400 });
    const data = (await get('full')).body.data;
    expect(data.activeBoost).toMatchObject({ shieldId: 4, activatedAt: r.body.data.activeBoost.activatedAt, activeUntil: r.body.data.activeBoost.activeUntil });
    expect(data.shields.filter((s: any) => s.boost.canActivate)).toEqual([]);
    // The Shield changes (the old admin can): the running boost does not.
    await x(`UPDATE shields SET xp_multiplier = 2, duration_value = 1 WHERE id = 4`);
    expect((await get('full')).body.data.activeBoost).toMatchObject({ multiplier: 3, activeUntil: r.body.data.activeBoost.activeUntil });
    await x(`UPDATE shields SET xp_multiplier = 3, duration_value = 2 WHERE id = 4`);
  });

  it('multiplies every XP of learning and competing, once; the history and the total agree', async () => {
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      ${Object.values(XP_KEYS).map((k) => `(0, '${k}', '${k}', 10, ${now}, ${now})`).join(', ')}, (4, 'some_other_reward', 'Other', 10, ${now}, ${now}), (4, 'a_penalty', 'Penalty', -20, ${now}, ${now})`);
    const before = await total('full');
    for (const key of Object.values(XP_KEYS)) expect(await award('full', key, { source: 'test' })).toMatchObject({ baseXp: 10, creditedXp: 30 });
    const boosted = Object.values(XP_KEYS).length * 30;
    expect(await total('full')).toBe(before + boosted);
    const [history] = await q(`SELECT SUM(xp)::int AS xp, SUM((metadata->>'base_xp')::int)::int AS base, MIN(metadata->>'xp_multiplier') AS m, MIN(metadata->>'shield_id') AS s, MIN(metadata->>'boost') AS b FROM ${EVENTS} WHERE account_id = ${ids.full}`);
    expect(history).toEqual({ xp: boosted, base: boosted / 3, m: '3', s: '4', b: 'shield' });
    // Not boosted: another kind of reward, a penalty, the 50 XP instead of a Shadow, and another student.
    expect(await award('full', 'some_other_reward')).toMatchObject({ creditedXp: 10 });
    expect(await award('full', 'a_penalty')).toMatchObject({ creditedXp: -20 });
    const fallback = await prisma.$transaction((tx) => app.get(ShadowRewardService).unlockNext(tx, BigInt(ids.full), { type: 'Test', id: 1 }));
    expect(fallback).toMatchObject({ reward: 'xp', xpAwarded: 50 });
    expect(await total('full')).toBe(before + boosted + 10 - 20 + 50);
    // The 50 XP have their history row, not multiplied though the Shield (x3) is running.
    const [fb] = await q(`SELECT ap.xp, ap.accounts_booster_id AS booster, ap.metadata FROM ${EVENTS} ap JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE ap.account_id = ${ids.full} AND e.key = 'shadow_fallback_xp'`);
    expect(fb).toEqual({ xp: 50, booster: null, metadata: { source: 'app_v2', source_type: 'Test', source_id: 1, base_xp: 50 } });
    expect(await award('part', XP_KEYS.correctFirstAttempt)).toMatchObject({ baseXp: 10, creditedXp: 10 });
  });

  it('the Shield is the only multiplier: an old Rails booster row changes nothing', async () => {
    const booster = (who: string) => x(`INSERT INTO bx_block_educational_gamification_accounts_boosters (account_id, start_time, end_time, created_at, updated_at) VALUES (${ids[who]}, ${now} - interval '1 hour', ${now} + interval '1 hour', ${now}, ${now})`);
    const last = async (who: string) => (await q(`SELECT xp, accounts_booster_id IS NOT NULL AS booster, metadata->>'boost' AS boost FROM ${EVENTS} WHERE account_id = ${ids[who]} ORDER BY id DESC LIMIT 1`))[0];
    for (const who of ['full', 'new', 'part']) await booster(who);
    await award('full', XP_KEYS.correctFirstAttempt); // 3x Shield
    expect(await last('full')).toEqual({ xp: 30, booster: false, boost: 'shield' });
    await award('new', XP_KEYS.correctFirstAttempt); // 2x Shield
    expect(await last('new')).toEqual({ xp: 20, booster: false, boost: 'shield' });
    await award('part', XP_KEYS.correctFirstAttempt); // no Shield: the event's XP, whatever the booster row says
    expect(await last('part')).toEqual({ xp: 10, booster: false, boost: null });
    await x(`DELETE FROM bx_block_educational_gamification_accounts_boosters`);
  });

  it('ends by itself: no more boost from the end time, even before the row is tidied; earned XP stays; then another Shield can start', async () => {
    await endBoost('full');
    const before = await total('full');
    expect(await award('full', XP_KEYS.correctFirstAttempt)).toMatchObject({ creditedXp: 10 });
    expect(await total('full')).toBe(before + 10);
    expect((await shieldRow('full', 4)).active).toBe(true); // the flag is still set, and does not matter
    const data = (await get('full')).body.data;
    expect(data.activeBoost).toBeNull();
    expect(data.shields.find((s: any) => s.id === 4).boost).toMatchObject({ status: 'expired', canActivate: false, multiplier: 3, remainingSeconds: 0 });
    expect((await activate('full', 4)).body.code).toBe('SHIELD_ALREADY_USED');

    expect((await activate('full', 1)).body.data).toMatchObject({ newlyActivated: true, activeBoost: { shieldId: 1, multiplier: 2 } });
    expect(await app.get(CollectionService).expireBoosts()).toBeGreaterThan(0);
    expect(await shieldRow('full', 4)).toMatchObject({ active: false, m: 3 }); // the record stays
    expect(await shieldRow('full', 1)).toMatchObject({ active: true, m: 2, seconds: 86400 });
    expect(await award('full', XP_KEYS.competitionCorrectFirstAttempt)).toMatchObject({ creditedXp: 20 });
  });

  it('a boost started by Rails (no saved multiplier) uses the Shield\'s own; a month is a calendar month', async () => {
    await endBoost('full');
    expect((await activate('full', 5)).body.data.newlyActivated).toBe(true);
    const [month] = await q(`SELECT active_until AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata' = (activated_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') + interval '1 month' AS ok FROM account_shields WHERE account_id = ${ids.full} AND shield_id = 5`);
    expect(month.ok).toBe(true);
    await x(`UPDATE account_shields SET xp_multiplier = NULL WHERE account_id = ${ids.full} AND shield_id = 5`);
    expect((await get('full')).body.data.activeBoost).toMatchObject({ shieldId: 5, multiplier: 2 });
    expect(await award('full', XP_KEYS.correctAfterRetry)).toMatchObject({ creditedXp: 20 });
  });

  it('an admin editing names, texts and images changes what students read, and nothing of their progress', async () => {
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (90, 'Admin', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('boss@tedix.test', '${HASH}', 90, ${now}, ${now})`);
    const token = (await http().post('/admin/api/auth/login').send({ email: 'boss@tedix.test', password: 'secret123' })).body.data.token;
    const put = (url: string) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${token}`);
    const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000fa0000003208020000004f4f5d5c0000000049454e44ae426082', 'hex');

    // "editor": Shield 1 earned, claimed and running (3 Shadows); one Shadow of Shield 2, which is now the current one.
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (30, 2, 'Together', 1, ${now}, ${now})`);
    await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (30, 30, 'Echo', 'Echo!', 'e', '2026-01-01', ${now}), (31, 30, 'Wolf', 'Howl', 'w', '2026-01-02', ${now}), (32, 30, 'Grab', 'Mine', 'g', '2026-01-03', ${now})`);
    await x(`SELECT setval(pg_get_serial_sequence('active_storage_blobs', 'id'), 100)`); // the files of this suite have fixed ids
    await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) VALUES ('image', 'BxBlockEducationalGamification::Shadow', 31, 4, ${now})`); // an image is required
    await own('editor', 1, 2, 3, 30);
    expect((await claim('editor', 1)).status).toBe(200);
    expect((await activate('editor', 1)).status).toBe(200);

    const rows = async () =>
      JSON.stringify(await q(`SELECT (SELECT json_agg(s ORDER BY id) FROM account_shadows s) AS shadows, (SELECT json_agg(s ORDER BY id) FROM account_shields s) AS shields,
        (SELECT json_agg(json_build_array(id, total_xp, learning_premium) ORDER BY id) FROM accounts) AS accounts,
        (SELECT json_agg(json_build_array(id, xp_multiplier, duration_value, duration_unit, active, created_at) ORDER BY id) FROM shields) AS catalogue,
        (SELECT json_agg(json_build_array(id, shield_id, position) ORDER BY id) FROM shadow_categories) AS categories, (SELECT json_agg(json_build_array(id, shadow_category_id, created_at) ORDER BY id) FROM shadows) AS sequence`));
    /** The answer without what an admin may edit, and the running countdown. */
    const shape = (d: any) =>
      JSON.stringify(d, (k, v) => (['name', 'tagline', 'content', 'imageUrl', 'remainingSeconds'].includes(k) ? undefined : v));
    const beforeRows = await rows();
    const before = (await get('editor')).body.data;
    expect([before.currentShieldId, before.shields[0].status, before.shields[0].boost.status]).toEqual([2, 'unlocked', 'active']);

    const edits = [
      await put('/shields/1').field('name', 'Focused').field('content', '<p>New power</p>').attach('image', PNG, { filename: 'new.png', contentType: 'image/png' }),
      await put('/shields/2').send({ name: 'Teamwork' }),
      await put('/shadow_categories/2').send({ name: 'Earliest' }),
      await put('/shadows/1').field('name', 'Mr. Doubt').field('tagline', 'Really sure?').field('content', '<p>New text</p>').attach('image', PNG, { filename: 'new.png', contentType: 'image/png' }),
      await put('/shadows/31').send({ name: 'Lone Wolf' }), // the next one to earn
    ];
    expect(edits.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);

    expect(await rows()).toBe(beforeRows);
    const after = (await get('editor')).body.data;
    expect(shape(after)).toBe(shape(before));
    expect(after.shields[0]).toMatchObject({ name: 'Focused', content: '<p>New power</p>', categories: [{ name: 'Earliest' }, {}, {}] });
    expect(after.activeBoost).toMatchObject({ name: 'Focused', activeUntil: before.activeBoost.activeUntil });
    expect(shadowsOf(after.shields[0])[0]).toMatchObject({ name: 'Mr. Doubt', tagline: 'Really sure?', content: '<p>New text</p>' });
    expect([after.shields[0].imageUrl === before.shields[0].imageUrl, shadowsOf(after.shields[0])[0].imageUrl === shadowsOf(before.shields[0])[0].imageUrl]).toEqual([false, false]);
    // Locked Shadows stay secret after a rename, and the next one earned is still the next in sequence.
    expect(JSON.stringify(after)).not.toMatch(/Lone Wolf/);
    const next = await prisma.$transaction((tx) => app.get(ShadowRewardService).unlockNext(tx, BigInt(ids.editor), { type: 'Test', id: 0 }));
    expect([Number(next.shadow!.id), next.shadow!.name]).toEqual([31, 'Lone Wolf']);
  });
});
