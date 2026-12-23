/**
 * End-to-end tests of Banana Rewards against a real Postgres: the admin's accessories, the banana after a completed Lesson, the
 * claim, and the avatar. Needs TEST_DATABASE_URL pointing at a throwaway database: its tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { bananaRandom } from '../src/app-api/banana-rewards/banana-draw';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { setupApp } from '../src/setup-app';

/** The India time zone, as on a server set to it: no time may shift. */
const DB = process.env.TEST_DATABASE_URL && `${process.env.TEST_DATABASE_URL}${process.env.TEST_DATABASE_URL.includes('?') ? '&' : '?'}options=-c%20TimeZone%3DAsia%2FKolkata`;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
/** bcrypt of "secret123". */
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

jest.setTimeout(60_000);

/** A readable PNG without transparency; `n` makes the file another one. */
const png = (n: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452000000fa0000003208020000004f4f5d5c0000000049454e44ae426082', 'hex'), Buffer.from(String(n))]);
/** The same with an alpha channel. */
const clear = (n: number) => {
  const b = png(n);
  b[25] = 6;
  return b;
};
const svg = (n: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="${n}"/></svg>`);
const PNG_TYPE = 'image/png';
const SVG_TYPE = 'image/svg+xml';

describeDb('Banana Rewards (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const acc: Record<string, number> = {};
  const x = (sql: string, ...v: unknown[]) => prisma.$executeRawUnsafe(sql, ...v);
  const q = <T = any>(sql: string, ...v: unknown[]) => prisma.$queryRawUnsafe<T[]>(sql, ...v);
  const now = "(now() AT TIME ZONE 'UTC')";
  const http = () => request(app.getHttpServer());
  /** `@name` is an admin, anything else a student. */
  const send = (who: string, method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
    const r = http()[method](`${who.startsWith('@') ? '/admin/api' : '/api/v1'}${url}`).set('Authorization', `Bearer ${tokens[who]}`);
    return body ? r.send(body) : r;
  };
  const claim = (who: string, banana: number | string, accessoryId: unknown) => send(who, 'post', `/banana-rewards/${banana}/claim`, { accessoryId });
  const wear = (who: string, accessoryId: unknown) => send(who, 'put', '/me/avatar/accessory', { accessoryId });
  const list = async (who: string) => (await send(who, 'get', '/accessories').expect(200)).body.data;
  const bananas = (who: string) => q(`SELECT id, claimed_at IS NOT NULL AS claimed, expired_at IS NOT NULL AS expired FROM banana_rewards WHERE account_id = ${ids[who]} ORDER BY id`);
  const code = (r: request.Response) => [r.status, r.body.code];

  /** The dice: every max asked for is noted; `yes` gives a banana. */
  const asked: number[] = [];
  const real = bananaRandom.pick;
  const dice = (yes: boolean) => {
    asked.length = 0;
    bananaRandom.pick = (max) => (asked.push(max), yes || max === 1 ? 0 : max - 1);
  };

  async function start(who: string, lesson = 1, body: object = {}) {
    const r = await send(who, 'post', `/lessons/${lesson}/sessions`, body);
    expect([r.status < 300, r.body.code]).toEqual([true, undefined]);
    return r.body.data;
  }
  /** Answers the one exercise of the lesson: completed. */
  async function finish(who: string, view: any, requestId = randomUUID()) {
    const item = view.microLessons[0].exercises[0];
    const optionKeys = [item.content.options.find((o: any) => o.text === 'Yes').key];
    const r = await send(who, 'post', `/lesson-sessions/${view.session.sessionId}/exercises/${item.exerciseId}/answer`, { requestId, answer: { optionKeys } });
    expect([r.status, r.body.data?.session?.status]).toEqual([200, 'completed']);
    return r.body.data;
  }
  const lesson = async (who: string, id = 1) => finish(who, await start(who, id));

  /** POST or PUT of an accessory as a form, as the admin panel sends it. */
  const save = (who: string, id: number | null, fields: Record<string, string>, image?: [Buffer, string] | null, overlayImage?: [Buffer, string] | null) => {
    let r = http()[id ? 'put' : 'post'](`/admin/api/avatar_accessories${id ? `/${id}` : ''}`).set('Authorization', `Bearer ${tokens[who]}`);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    if (image) r = r.attach('image', image[0], { filename: 'a.png', contentType: image[1] });
    if (overlayImage) r = r.attach('overlayImage', overlayImage[0], { filename: 'a.svg', contentType: overlayImage[1] });
    return r;
  };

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
    await x('CREATE UNIQUE INDEX IF NOT EXISTS index_accounts_on_email ON accounts (email)');
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'Romanian', 'ROU', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, '9', 1, ${now}, ${now})`);
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Matematica', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Algebra', 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, '1 Multimi', 1, 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, '1 Numere', 1, 1, 1, 1, 1, ${now}, ${now})`);
    // Lessons 1 and 2: one true/false exercise ("Yes" is right). Lesson 3: a micro lesson without exercises.
    for (const l of [1, 2, 3]) {
      await x(`INSERT INTO bx_block_profile_lessons (id, name, position, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
               VALUES (${l}, 'Lesson ${l}', ${l}, 1, 1, 1, 1, 1, 1, now(), now(), ${now}, ${now})`);
      await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
               VALUES (${l}, 'Micro ${l}', ${l}, 1, 1, 1, 1, 1, 1, 1, ${now}, ${now})`);
      if (l === 3) continue;
      const [a] = await q(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
        VALUES ('E${l}', ${l}, ${l}, 2, 1, 1, 1, 1, 1, 1, ${now}, ${now}) RETURNING id`);
      const [qb] = await q(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
        VALUES (${a.id}, 'E${l}?', 'Yes it is', 'Think', 2, 'regular', ${now}, ${now}) RETURNING id`);
      const [g] = await q(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${now}, ${now}) RETURNING id`);
      await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
               VALUES (${g.id}, 'Yes', true, 1, ${now}, ${now}), (${g.id}, 'No', false, 2, ${now}, ${now})`);
    }
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      (0, 'lesson_question_correct_first_attempt', 'Lesson correct', 10, ${now}, ${now}), (0, 'lesson_question_correct_after_retry', 'Lesson after retry', 5, ${now}, ${now})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now}), (3, 'sub_admin', ${now}, ${now}), (4, 'Editor', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('boss@tedix.test', '${HASH}', 1, ${now}, ${now}),
      ('sub@tedix.test', '${HASH}', 3, ${now}, ${now}), ('viewer@tedix.test', '${HASH}', 4, ${now}, ${now})`);
    for (const who of ['early', 'ana', 'odds', 'all', 'theory', 'race', 'noprofile', 'gone', 'broken']) {
      const [a] = await q(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      if (change.startsWith('027')) continue; // the first test runs without it
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    for (const who of Object.keys(ids)) tokens[who] = (await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' }).expect(200)).body.data.accessToken;
    for (const who of ['boss', 'sub', 'viewer']) tokens[`@${who}`] = (await http().post('/admin/api/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' })).body.data.token;
    tokens.guest = (await http().post('/api/v1/guest/start').send({ deviceId: `dev-${randomUUID()}` }).expect(200)).body.data.session.accessToken;
  }, 180_000);

  beforeEach(() => {
    (app.get(RateLimiterService) as unknown as { buckets: Map<string, unknown> }).buckets.clear();
    dice(false);
  });
  afterAll(async () => {
    bananaRandom.pick = real;
    await app?.close();
    await prisma?.$disconnect();
    delete process.env.STORAGE_SERVICE;
  });

  // ------------------------------------------------------------------ before the change, admin

  it('before change 027: lessons and GET /me work as ever, the new endpoints say what is missing', async () => {
    dice(true);
    const done = await lesson('early');
    expect([done.session.bananaReward, asked]).toEqual([null, []]);
    expect((await send('early', 'get', '/me').expect(200)).body.data.avatar.accessory).toBeNull();
    for (const r of [await send('early', 'get', '/accessories'), await claim('early', 1, 1), await wear('early', null)]) expect(code(r)).toEqual([503, 'NEEDS_DB_CHANGE']);
    const up = readFileSync(join(ROOT, 'db', 'changes', '027-banana-rewards', 'up.sql'), 'utf8');
    await prisma.$transaction(statements(up).map((s) => prisma.$executeRawUnsafe(s)));
    expect(await list('early')).toEqual({ summary: { claimed: 0, total: 0 }, baseAvatar: expect.any(Object), accessories: [] });
  });

  it('the base avatar: one public file for every student, admin and accessory; another site may show it', async () => {
    const { baseAvatar } = await list('ana');
    expect(baseAvatar).toEqual({
      url: expect.stringMatching(/^\/api\/v1\/avatar\/base\.svg\?v=[\da-f]{8}$/),
      width: 80,
      height: 80,
      colors: { body: { variable: '--avatar-body', default: '#5BB8E8' }, light: { variable: '--avatar-light', default: '#A8D8F0' }, accent: { variable: '--avatar-accent', default: '#2d7ab0' } },
    });
    for (const who of ['ana', 'guest']) expect((await send(who, 'get', '/me')).body.data.avatar.base).toEqual(baseAvatar);
    const file = await http().get(baseAvatar.url).buffer().parse((res, done) => {
      let text = '';
      res.on('data', (c) => (text += c)).on('end', () => done(null, text));
    });
    expect([file.status, file.headers['content-type'], file.headers['cross-origin-resource-policy']]).toEqual([200, 'image/svg+xml; charset=utf-8', 'cross-origin']);
    expect(file.body).toBe(readFileSync(join(__dirname, '..', 'src', 'app-api', 'banana-rewards', 'assets', 'base-avatar.svg'), 'utf8'));
  });

  it('no accessories yet: no banana, the dice are not even rolled', async () => {
    dice(true);
    expect((await lesson('early')).session.bananaReward).toBeNull();
    expect(asked).toEqual([]);
  });

  it('admin: creates accessories with both images; what is wrong or missing is refused with the field', async () => {
    const errors = async (r: request.Test) => {
      const res = await r;
      expect(res.status).toBe(422);
      return res.body.errors as Record<string, string[]>;
    };
    const ok = { name: 'Boss Glasses', label: 'Cool' };
    expect(Object.keys(await errors(save('@boss', null, { label: 'x' }))).sort()).toEqual(['image', 'name', 'overlayImage']);
    expect(Object.keys(await errors(save('@boss', null, ok, [png(1), PNG_TYPE])))).toEqual(['overlayImage']);
    expect(Object.keys(await errors(save('@boss', null, ok, null, [svg(1), SVG_TYPE])))).toEqual(['image']);
    // An overlay without transparency would cover the avatar.
    const solid = await errors(save('@boss', null, ok, [png(1), PNG_TYPE], [png(2), PNG_TYPE]));
    expect([Object.keys(solid), JSON.stringify(solid)]).toEqual([['overlayImage'], expect.stringMatching(/transparent background/)]);
    expect(Object.keys(await errors(save('@boss', null, ok, [png(1), PNG_TYPE], [png(2), 'image/jpeg'])))).toEqual(['overlayImage']);
    // Where the overlay goes: numbers within the limits.
    const off = { ...ok, overlayX: '151', overlayY: '-51', overlayWidth: '4', overlayRotation: 'x' };
    expect(Object.keys(await errors(save('@boss', null, off, [png(1), PNG_TYPE], [svg(1), SVG_TYPE]))).sort()).toEqual(['overlayRotation', 'overlayWidth', 'overlayX', 'overlayY']);
    expect(Object.keys(await errors(save('@boss', null, { ...ok, overlayWidth: '' }, [png(1), PNG_TYPE], [svg(1), SVG_TYPE])))).toEqual(['overlayWidth']);
    // The listing image swapped for an SVG, an unreadable picture, a picture sent as SVG, an unsafe SVG.
    expect(Object.keys(await errors(save('@boss', null, ok, [svg(1), SVG_TYPE], [png(1), PNG_TYPE]))).sort()).toEqual(['image', 'overlayImage']);
    const unreadable = await errors(save('@boss', null, ok, [Buffer.from('nope'), PNG_TYPE], [png(1), SVG_TYPE]));
    expect([JSON.stringify(unreadable.image), JSON.stringify(unreadable.overlayImage)]).toEqual([expect.stringMatching(/valid image/), expect.stringMatching(/valid SVG/)]);
    const script = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script>1</script></svg>');
    const unsafe = await errors(save('@boss', null, ok, [png(1), PNG_TYPE], [script, SVG_TYPE]));
    expect([Object.keys(unsafe), JSON.stringify(unsafe)]).toEqual([['overlayImage'], expect.stringMatching(/<script> is not allowed/)]);
    expect(Object.keys(await errors(save('@boss', null, { name: 'x', label: 'y'.repeat(31) }, [png(1), PNG_TYPE], [svg(1), SVG_TYPE]))).sort()).toEqual(['label', 'name']);
    expect(await q('SELECT COUNT(*)::int AS n FROM avatar_accessories')).toEqual([{ n: 0 }]);
    expect(await q(`SELECT current_setting('TimeZone') AS tz`)).toEqual([{ tz: 'Asia/Kolkata' }]);

    const three = [['glasses', 'Boss Glasses', 'Cool'], ['hammer', 'Thunder Hammer', 'Legendary'], ['viking', 'Viking Helmet', '']];
    for (const [i, [key, name, label]] of three.entries()) {
      const r = await save('@boss', null, { name, label, active: 'true' }, [png(i + 1), PNG_TYPE], [svg(i + 1), SVG_TYPE]);
      expect([r.status, r.body.errors, r.body.data?.position, r.body.data?.timesClaimed]).toEqual([201, undefined, i + 1, 0]);
      acc[key] = r.body.data.id;
    }
    // The same name in another case and spacing; the picture of another accessory.
    expect(Object.keys(await errors(save('@boss', null, { name: ' boss  GLASSES ' }, [png(9), PNG_TYPE], [svg(9), SVG_TYPE])))).toEqual(['name']);
    const copy = await errors(save('@boss', null, { name: 'Copy' }, [png(1), PNG_TYPE], [svg(2), SVG_TYPE]));
    expect([JSON.stringify(copy.image), JSON.stringify(copy.overlayImage)]).toEqual([expect.stringMatching(/Boss Glasses/), expect.stringMatching(/Thunder Hammer/)]);
  });

  it('admin: only Admin changes accessories; an edit keeps the images, a new image keeps the old one', async () => {
    expect((await send('@sub', 'get', '/avatar_accessories')).status).toBe(403);
    expect((await send('@viewer', 'get', '/avatar_accessories')).status).toBe(200);
    for (const who of ['@sub', '@viewer']) {
      expect((await save(who, null, { name: 'Mine' }, [png(8), PNG_TYPE], [svg(8), SVG_TYPE])).status).toBe(403);
      expect((await save(who, acc.glasses, { name: 'Mine' })).status).toBe(403);
      expect((await send(who, 'delete', `/avatar_accessories/${acc.glasses}`)).status).toBe(403);
    }
    expect((await http().get('/admin/api/avatar_accessories')).status).toBe(401);
    const renamed = (await save('@boss', acc.glasses, { name: 'Boss Shades' }).expect(200)).body.data;
    expect([renamed.name, !!renamed.image, !!renamed.overlayImage]).toEqual(['Boss Shades', true, true]);
    const changed = (await save('@boss', acc.glasses, { name: 'Boss Glasses' }, null, [svg(4), SVG_TYPE]).expect(200)).body.data;
    expect([changed.previousOverlayImages?.length, changed.previousImages?.length ?? 0]).toEqual([1, 0]);
    // The position: moved without sending the images again; the app gets it.
    expect((await save('@boss', acc.glasses, { name: 'Boss Glasses', overlayX: '50.5', overlayY: '32.25', overlayWidth: '48', overlayRotation: '-3' })).status).toBe(200);
    const [shown] = (await list('ana')).accessories;
    expect(shown.overlay).toEqual({ imageUrl: expect.any(String), x: 50.5, y: 32.25, width: 48, rotation: -3 });
    // The same file again is not "used by another accessory".
    expect((await save('@boss', acc.glasses, { name: 'Boss Glasses' }, null, [svg(4), SVG_TYPE])).status).toBe(200);
    // Order.
    expect((await send('@boss', 'put', `/avatar_accessories/${acc.viking}/position`, { position: 1 })).status).toBe(200);
    expect((await list('ana')).accessories.map((a: any) => a.name)).toEqual(['Viking Helmet', 'Boss Glasses', 'Thunder Hammer']);
    expect((await send('@boss', 'put', `/avatar_accessories/${acc.viking}/position`, { position: 3 })).status).toBe(200);
  });

  // ------------------------------------------------------------------ the app

  it('a completed lesson gives a banana; it claims one accessory, once; the accessory goes on the avatar', async () => {
    dice(true);
    const view = await start('ana');
    expect(view.session.bananaReward).toBeNull();
    const requestId = randomUUID();
    const banana = (await finish('ana', view, requestId)).session.bananaReward;
    expect(banana).toEqual({ id: expect.any(Number) });
    // The last answer sent again (its response was lost): the session is closed; reading it gives the same
    // banana, without a second draw.
    const item = view.microLessons[0].exercises[0];
    const repeated = await send('ana', 'post', `/lesson-sessions/${view.session.sessionId}/exercises/${item.exerciseId}/answer`, { requestId, answer: { optionKeys: [item.content.options[0].key] } });
    expect(repeated.status).toBe(409);
    expect((await send('ana', 'get', `/lesson-sessions/${view.session.sessionId}`)).body.data.session.bananaReward).toEqual(banana);
    expect((await send('ana', 'get', '/lesson-sessions/current')).body.data.session.bananaReward).toEqual(banana);
    expect([asked, (await bananas('ana')).length]).toEqual([[5], 1]);

    const before = await list('ana');
    expect(before.summary).toEqual({ claimed: 0, total: 3 });
    expect(before.accessories[0]).toEqual({
      id: acc.glasses, name: 'Boss Glasses', label: 'Cool', imageUrl: expect.any(String),
      overlay: { imageUrl: expect.any(String), x: 50.5, y: 32.25, width: 48, rotation: -3 }, claimed: false, claimedAt: null, worn: false,
    });
    expect(before.accessories[1].overlay).toMatchObject({ x: 50, y: 50, width: 100, rotation: 0 }); // the defaults
    expect(before.accessories[2].label).toBeNull();

    const xp = async () => (await q(`SELECT total_xp FROM accounts WHERE id = ${ids.ana}`))[0].total_xp;
    const xpBefore = await xp();
    // Not somebody else's banana, not a wrong body, not an unknown accessory.
    expect(code(await claim('odds', banana.id, acc.glasses))).toEqual([404, 'NOT_FOUND']);
    expect(code(await claim('ana', 999999, acc.glasses))).toEqual([404, 'NOT_FOUND']);
    expect(code(await claim('ana', banana.id, 999999))).toEqual([404, 'NOT_FOUND']);
    for (const bad of [null, '1', 0, 1.5, undefined]) expect([bad, (await claim('ana', banana.id, bad)).body.code]).toEqual([bad, 'VALIDATION_FAILED']);
    expect((await claim('ana', 'abc', acc.glasses)).body.code).toBe('VALIDATION_FAILED');
    expect((await bananas('ana'))[0].claimed).toBe(false);

    const got = await claim('ana', banana.id, acc.glasses);
    expect([got.status, got.body.data]).toMatchObject([
      200,
      { newlyClaimed: true, summary: { claimed: 1, total: 3 }, accessory: { id: acc.glasses, claimed: true, claimedAt: expect.any(String), worn: false } },
    ]);
    expect(Math.abs(Date.now() - Date.parse(got.body.data.accessory.claimedAt))).toBeLessThan(60_000);
    const again = await claim('ana', banana.id, acc.glasses);
    expect([again.status, again.body.data.newlyClaimed]).toEqual([200, false]);
    expect(code(await claim('ana', banana.id, acc.hammer))).toEqual([409, 'BANANA_ALREADY_USED']);
    expect((await send('ana', 'get', `/lesson-sessions/${view.session.sessionId}`)).body.data.session.bananaReward).toBeNull();
    expect(await xp()).toEqual(xpBefore);

    // Profile: wear, change, take off.
    const worn = async () => (await send('ana', 'get', '/me').expect(200)).body.data.avatar.accessory;
    expect(await worn()).toBeNull();
    expect(code(await wear('ana', acc.hammer))).toEqual([409, 'ACCESSORY_NOT_CLAIMED']);
    expect((await wear('ana', undefined)).body.code).toBe('VALIDATION_FAILED');
    for (let i = 0; i < 2; i++) expect((await wear('ana', acc.glasses)).body.data.accessory).toMatchObject({ id: acc.glasses, worn: true });
    expect(await worn()).toMatchObject({ id: acc.glasses, overlay: { imageUrl: expect.any(String), x: 50.5, width: 48 } });
    // A second banana from the SAME lesson played again: every completed attempt counts.
    const second = (await lesson('ana')).session.bananaReward;
    expect(code(await claim('ana', second.id, acc.glasses))).toEqual([409, 'ACCESSORY_ALREADY_CLAIMED']);
    expect((await claim('ana', second.id, acc.hammer)).status).toBe(200);
    expect((await wear('ana', acc.hammer)).body.data.accessory.id).toBe(acc.hammer);
    expect((await list('ana')).accessories.map((a: any) => [a.claimed, a.worn])).toEqual([[true, false], [true, true], [false, false]]);
    expect((await wear('ana', null)).body.data).toEqual({ accessory: null });
    expect(await worn()).toBeNull();
  });

  it('the chance grows 1/5, 1/4, 1/3, 1/2, 1, the same lesson or not; only completed attempts count', async () => {
    const all: number[] = [];
    const roll = async (l: number) => {
      const r = (await lesson('odds', l)).session.bananaReward;
      all.push(...asked.splice(0));
      return r;
    };
    expect(await roll(1)).toBeNull();
    expect(await roll(1)).toBeNull();
    // Exited and restarted attempts, and one still open: no draw.
    const exited = await start('odds', 2);
    expect((await send('odds', 'post', `/lesson-sessions/${exited.session.sessionId}/exit`)).status).toBe(200);
    await start('odds', 2);
    await start('odds', 2, { restart: true });
    expect(asked).toEqual([]);
    expect(await roll(2)).toBeNull();
    expect(await roll(1)).toBeNull();
    expect(await roll(2)).toEqual({ id: expect.any(Number) });
    expect(await roll(1)).toBeNull(); // a new count after the banana
    expect(all).toEqual([5, 4, 3, 2, 1, 5]);
  });

  it('an ignored banana is gone with the next completed lesson, whatever the dice say', async () => {
    const [last] = await bananas('odds');
    expect([last.claimed, last.expired]).toEqual([false, true]); // the lesson after it gave none
    expect(code(await claim('odds', Number(last.id), acc.glasses))).toEqual([409, 'BANANA_EXPIRED']);
    dice(true);
    const one = (await lesson('odds')).session.bananaReward;
    // Starting (not completing) the next one leaves it.
    const next = await start('odds');
    expect((await bananas('odds')).filter((b) => !b.claimed && !b.expired)).toHaveLength(1);
    const two = (await finish('odds', next)).session.bananaReward;
    expect(code(await claim('odds', one.id, acc.glasses))).toEqual([409, 'BANANA_EXPIRED']);
    expect((await claim('odds', two.id, acc.glasses)).status).toBe(200);
  });

  it('a lesson without exercises gives one too, when its last micro lesson is opened', async () => {
    dice(true);
    const view = await start('theory', 3);
    const opened = await send('theory', 'post', `/lesson-sessions/${view.session.sessionId}/micro-lessons/3/opened`);
    expect(opened.body.data).toMatchObject({ firstTime: true, bananaReward: { id: expect.any(Number) } });
    expect((await bananas('theory')).length).toBe(1);
  });

  it('guests: no banana, no accessories; nor an account without a profile', async () => {
    dice(true);
    expect((await lesson('guest')).session.bananaReward).toBeNull();
    for (const r of [await send('guest', 'get', '/accessories'), await claim('guest', 1, acc.glasses), await wear('guest', null)]) expect(code(r)).toEqual([403, 'ACCOUNT_REQUIRED']);
    expect((await http().get('/api/v1/accessories')).status).toBe(401);
    const view = await start('noprofile');
    await x(`DELETE FROM bx_block_profile_profiles WHERE account_id = ${ids.noprofile}`);
    expect((await finish('noprofile', view)).session.bananaReward).toBeNull();
    expect(asked).toEqual([]);
  });

  it('two lessons completed at once, and many claims at once: one open banana, one accessory', async () => {
    dice(true);
    const [a, b] = [await start('race', 1), await start('race', 2)];
    const done = await Promise.all([finish('race', a), finish('race', b)]);
    expect(done.map((d) => typeof d.session.bananaReward?.id)).toEqual(['number', 'number']);
    const open = (await bananas('race')).filter((r) => !r.claimed && !r.expired);
    expect(open).toHaveLength(1);
    const claims = await Promise.all([acc.glasses, acc.hammer, acc.viking, acc.glasses, acc.hammer].map((i) => claim('race', Number(open[0].id), i)));
    expect(claims.filter((r) => r.body.data?.newlyClaimed)).toHaveLength(1);
    expect(claims.every((r) => r.status === 200 || r.body.code === 'BANANA_ALREADY_USED')).toBe(true);
    expect((await list('race')).summary.claimed).toBe(1);
    const mine = (await list('race')).accessories.find((i: any) => i.claimed).id;
    expect((await Promise.all([mine, null, mine, mine, null].map((i) => wear('race', i)))).map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
  });

  it('switched off or incomplete: not offered, kept by its owners; claimed: cannot be deleted', async () => {
    dice(true);
    const open = (await lesson('gone')).session.bananaReward;
    await wear('ana', acc.glasses);
    const active = async (key: string, name: string, on: boolean) => expect((await save('@boss', acc[key], { name, active: String(on) })).status).toBe(200);
    await active('glasses', 'Boss Glasses', false);
    expect(code(await claim('gone', open.id, acc.glasses))).toEqual([404, 'NOT_FOUND']);
    expect((await list('gone')).accessories.map((a: any) => a.id)).toEqual([acc.hammer, acc.viking]);
    expect((await list('ana')).accessories.map((a: any) => a.id)).toEqual([acc.glasses, acc.hammer, acc.viking]);
    expect((await send('ana', 'get', '/me')).body.data.avatar.accessory.id).toBe(acc.glasses);
    expect([(await wear('ana', null)).status, (await wear('ana', acc.glasses)).status]).toEqual([200, 200]);
    const refused = await send('@boss', 'delete', `/avatar_accessories/${acc.glasses}`);
    expect([refused.status >= 400 && refused.status < 500, JSON.stringify(refused.body)]).toEqual([true, expect.stringMatching(/claims by students/)]);
    expect((await send('@boss', 'get', `/avatar_accessories/${acc.glasses}`)).body.data.timesClaimed).toBeGreaterThanOrEqual(2);

    // An image lost (a failed upload): as if switched off.
    const image = (from: string, to: string) => x(`UPDATE active_storage_attachments SET name = '${to}' WHERE record_type = 'AvatarAccessory' AND record_id = ${acc.viking} AND name = '${from}'`);
    await image('overlay_image', 'lost');
    expect((await list('gone')).accessories.map((a: any) => a.id)).toEqual([acc.hammer]);
    expect(code(await claim('gone', open.id, acc.viking))).toEqual([404, 'NOT_FOUND']);
    // Nothing left to claim: the banana leaves the result screen, and comes back with an accessory.
    await active('hammer', 'Thunder Hammer', false);
    expect((await send('gone', 'get', '/lesson-sessions/current')).body.data.session.bananaReward).toBeNull();
    await active('hammer', 'Thunder Hammer', true);
    expect((await send('gone', 'get', '/lesson-sessions/current')).body.data.session.bananaReward).toEqual(open);
    await image('lost', 'overlay_image');
    await active('glasses', 'Boss Glasses', true);

    // Never claimed: deleted with its images.
    const extra = (await save('@boss', null, { name: 'Extra' }, [png(20), PNG_TYPE], [clear(20), PNG_TYPE]).expect(201)).body.data.id;
    expect((await send('@boss', 'delete', `/avatar_accessories/${extra}`)).status).toBeLessThan(300);
    expect(await q(`SELECT id FROM active_storage_attachments WHERE record_type = 'AvatarAccessory' AND record_id = ${extra}`)).toEqual([]);
  });

  it('everything claimed: no banana, until the admin adds an accessory', async () => {
    dice(true);
    for (const key of ['viking', 'glasses', 'hammer']) {
      const b = (await lesson('all')).session.bananaReward;
      expect((await claim('all', b.id, acc[key])).status).toBe(200);
    }
    expect((await list('all')).summary).toEqual({ claimed: 3, total: 3 });
    asked.length = 0;
    expect((await lesson('all')).session.bananaReward).toBeNull();
    expect(asked).toEqual([]);
    acc.pumpkin = (await save('@boss', null, { name: 'Pumpkin' }, [png(5), PNG_TYPE], [svg(5), SVG_TYPE]).expect(201)).body.data.id;
    expect((await lesson('all')).session.bananaReward).toEqual({ id: expect.any(Number) });
  });

  it('a failing draw never fails the lesson: XP and completion stay, no banana', async () => {
    dice(true);
    const xp = async () => (await q(`SELECT total_xp FROM accounts WHERE id = ${ids.broken}`))[0].total_xp;
    const before = await xp();
    await x(`ALTER TABLE banana_rewards ADD CONSTRAINT test_broken CHECK (account_id <> ${ids.broken})`);
    try {
      const done = await lesson('broken');
      expect([done.session.bananaReward, asked, (await xp()) - before]).toEqual([null, [5], 10]);
    } finally {
      await x('ALTER TABLE banana_rewards DROP CONSTRAINT test_broken');
    }
    expect((await lesson('broken')).session.bananaReward).toEqual({ id: expect.any(Number) });
  });

  it('the database keeps the rules by itself; the undo refuses once something is claimed', async () => {
    const bad = (sql: string, reason: RegExp) => expect(x(sql)).rejects.toThrow(reason);
    const row = 'INSERT INTO banana_rewards (account_id, accessory_id, claimed_at, expired_at, worn) VALUES';
    await bad(`${row} (${ids.all}, ${acc.viking}, ${now}, NULL, false)`, /already exists/); // twice the same accessory
    await bad(`${row} (${ids.all}, NULL, NULL, NULL, false)`, /already exists/); // a second open banana
    await bad(`${row} (${ids.early}, NULL, ${now}, NULL, false)`, /banana_rewards_claim/); // claimed for nothing
    await bad(`${row} (${ids.early}, ${acc.viking}, ${now}, ${now}, false)`, /claimed_or_expired/);
    await bad(`${row} (${ids.early}, NULL, NULL, ${now}, true)`, /worn_is_claimed/);
    await bad(`UPDATE banana_rewards SET worn = true WHERE account_id = ${ids.all} AND accessory_id IS NOT NULL`, /already exists/); // two worn
    await bad(`DELETE FROM avatar_accessories WHERE id = ${acc.viking}`, /foreign key/);
    await bad(`INSERT INTO avatar_accessories (name) VALUES ('PUMPKIN')`, /already exists/);
    await bad(`UPDATE avatar_accessories SET overlay_width = 0 WHERE id = ${acc.viking}`, /avatar_accessories_overlay/);
    // A deleted lesson session leaves the banana.
    const [c] = await q(`SELECT id, lesson_session_id AS s FROM banana_rewards WHERE account_id = ${ids.theory}`);
    await x(`DELETE FROM lesson_sessions WHERE id = ${c.s}`);
    expect(await q(`SELECT lesson_session_id FROM banana_rewards WHERE id = ${c.id}`)).toEqual([{ lesson_session_id: null }]);
    const down = statements(readFileSync(join(ROOT, 'db', 'changes', '027-banana-rewards', 'down.sql'), 'utf8'));
    await expect(prisma.$transaction(down.map((s) => prisma.$executeRawUnsafe(s)))).rejects.toThrow(/already claimed/);
    expect((await list('all')).summary.claimed).toBe(3);
  });
});
