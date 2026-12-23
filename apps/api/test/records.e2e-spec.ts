/**
 * End-to-end tests for the generic admin resources (the old ActiveAdmin pages that are plain
 * tables: cities, schools, languages, ...). Loads every Rails table from
 * db/rails-full-schema.sql into TEST_DATABASE_URL, which must be a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { ExerciseWriter } from '../src/generate-question/exercise-writer';
import { AppModule } from '../src/app.module';
import { MemoryObjectStore } from '../src/storage/object-store';
import { StorageService } from '../src/storage/storage.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;

/** Runs every db/changes/<nnn>/up.sql in order, one statement at a time (Prisma runs one per call). */
async function applyDbChanges(prisma: PrismaClient) {
  const dir = join(__dirname, '..', '..', '..', 'db', 'changes');
  for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
    const statements = splitSql(readFileSync(join(dir, change, 'up.sql'), 'utf8')).filter((st) => !/^(BEGIN|COMMIT|SET LOCAL\b)/i.test(st));
    await prisma.$transaction(statements.map((st) => prisma.$executeRawUnsafe(st)));
  }
}

/** Splits a SQL script on top-level semicolons, skipping -- comments, quotes and $tag$ bodies. */
function splitSql(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < sql.length; ) {
    const rest = sql.slice(i);
    const dollar = /^\$[A-Za-z_]*\$/.exec(rest);
    if (rest.startsWith('--')) {
      i = sql.indexOf('\n', i) === -1 ? sql.length : sql.indexOf('\n', i);
    } else if (dollar) {
      const close = sql.indexOf(dollar[0], i + dollar[0].length) + dollar[0].length;
      cur += sql.slice(i, close);
      i = close;
    } else if (sql[i] === "'") {
      const close = sql.indexOf("'", i + 1) + 1;
      cur += sql.slice(i, close);
      i = close;
    } else if (sql[i] === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      i++;
    } else {
      cur += sql[i++];
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const describeDb = DB ? describe : describe.skip;
const DEVISE_HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO'; // "secret123"

describeDb('generic admin resources (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.STORAGE_SERVICE = 'memory';
    prisma = new PrismaClient({ datasourceUrl: DB });
    await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE');
    await prisma.$executeRawUnsafe('CREATE SCHEMA public');
    const ddl = readFileSync(join(__dirname, '..', '..', '..', 'db', 'rails-full-schema.sql'), 'utf8');
    for (const statement of ddl.replace(/^--.*$/gm, '').split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
      await prisma.$executeRawUnsafe(statement);
    }
    // TEST_DB_CHANGES=1 also applies db/changes/*/up.sql, to check the app on the changed schema.
    if (process.env.TEST_DB_CHANGES) await applyDbChanges(prisma);
    await prisma.$executeRawUnsafe(
      `INSERT INTO roles (name, created_at, updated_at) VALUES ('Admin', now(), now()), ('sub_admin', now(), now()), ('Editor', now(), now())`,
    );
    for (const [email, role] of [['admin@tedix.test', 'Admin'], ['sub@tedix.test', 'sub_admin'], ['viewer@tedix.test', 'Editor']]) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at)
         SELECT '${email}', '${DEVISE_HASH}', id, now(), now() FROM roles WHERE name = '${role}'`,
      );
    }
    // Pasted questions are read by Claude in production; here a fake answers like Claude would.
    const writer = {
      read: async (type: number, text: string) => {
        if (text.includes('fail')) return { exercises: [], skipped: [{ text, reason: 'not a question' }] };
        return {
          exercises: [
            { question: '\\text{Cat face 7 · 8?}', hint: '\\text{Tabla inmultirii}', solution: '7 · 8 = 56', options: ['54', '56', '58'], correct: 1 },
            { question: '\\text{Capitala Frantei?}', hint: '', solution: 'Paris', options: ['Paris', 'Lyon'], correct: 0 },
          ],
          skipped: [{ text: 'Salut', reason: 'Not a question' }],
          type,
        };
      },
    };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(ExerciseWriter).useValue(writer).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    for (const who of ['admin', 'sub', 'viewer']) {
      const res = await request(app.getHttpServer()).post('/admin/api/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!res.body.data?.token) throw new Error(`login failed for ${who}: ${res.status} ${JSON.stringify(res.body)}`);
      tokens[who] = res.body.data.token;
    }
  });

  afterAll(async () => {
    await app?.close();
    // Leave an empty schema: the other suites create only the tables they need.
    await prisma?.$executeRawUnsafe('DROP SCHEMA public CASCADE').catch(() => undefined);
    await prisma?.$executeRawUnsafe('CREATE SCHEMA public').catch(() => undefined);
    await prisma?.$disconnect();
    delete process.env.STORAGE_SERVICE;
  });

  const api = (who = 'admin') => {
    const server = app.getHttpServer();
    const auth = { Authorization: `Bearer ${tokens[who]}` };
    return {
      get: (url: string) => request(server).get(`/admin/api${url}`).set(auth),
      post: (url: string, body: object) => request(server).post(`/admin/api${url}`).set(auth).send(body),
      put: (url: string, body: object) => request(server).put(`/admin/api${url}`).set(auth).send(body),
      patch: (url: string, body: object) => request(server).patch(`/admin/api${url}`).set(auth).send(body),
      del: (url: string) => request(server).delete(`/admin/api${url}`).set(auth),
    };
  };

  let countryId: number;

  it('creates cities with the Rails rules and refuses deleting one that has schools', async () => {
    const country = await api().post('/countries', { name: 'Romania', alpha2: 'RO', alpha3: 'ROU', countryCode: '40' });
    expect(country.status).toBe(201);
    countryId = country.body.data.id;

    const blank = await api().post('/cities', { name: ' ', countryId });
    expect(blank.status).toBe(422);
    expect(blank.body.errors.name).toEqual(["Name can't be blank"]);
    expect((await api().post('/cities', { name: 'Cluj' })).body.errors.countryId).toEqual(['Country must exist']);

    const city = await api().post('/cities', { name: '  Cluj   Napoca ', countryId });
    expect(city.status).toBe(201);
    expect(city.body.data).toMatchObject({ name: 'Cluj Napoca', countryId, countryIdLabel: 'Romania' });
    const dup = await api().post('/cities', { name: 'cluj napoca', countryId });
    expect(dup.body.errors.name).toEqual(['Name has already been taken']);

    const school = await api().post('/schools', { name: 'Colegiul National', cityId: city.body.data.id });
    expect(school.status).toBe(201);
    const blocked = await api().del(`/cities/${city.body.data.id}`);
    expect(blocked.status).toBe(422);
    expect(blocked.body.message).toBe('Cannot delete record because dependent schools exist');

    expect((await api().del(`/schools/${school.body.data.id}`)).status).toBe(200);
    expect((await api().del(`/cities/${city.body.data.id}`)).status).toBe(200);
  });

  it('lists with search, filters, sorting and paging', async () => {
    for (const name of ['Arad', 'Brasov', 'Constanta']) await api().post('/cities', { name, countryId });
    const page = await api().get('/cities?sort=name&order=DESC&perPage=2&page=1');
    expect(page.body.total).toBe(3);
    expect(page.body.data.map((c: { name: string }) => c.name)).toEqual(['Constanta', 'Brasov']);
    expect((await api().get('/cities?q=ras')).body.data.map((c: { name: string }) => c.name)).toEqual(['Brasov']);
    expect((await api().get(`/cities?countryId=${countryId}&name=an`)).body.total).toBe(1);
    const ids = (await api().get('/cities')).body.data.map((c: { id: number }) => c.id);
    expect((await api().get(`/cities?ids=${ids.slice(0, 2).join(',')}`)).body.data).toHaveLength(2);
    expect((await api().get('/cities?sort=nope')).status).toBe(200);
  });

  it('normalises and validates languages', async () => {
    const bad = await api().post('/languages', { name: 'R0', languageCode: 'ro', emojiFlag: 'x' });
    expect(bad.status).toBe(422);
    expect(bad.body.errors).toMatchObject({
      name: ['Name can only contain letters and spaces'],
      languageCode: ['Code must contain exactly 3 uppercase letters'],
      emojiFlag: ['Emoji flag must contain exactly one valid country flag emoji'],
    });
    const ok = await api().post('/languages', { name: 'Romanian', languageCode: 'ron', emojiFlag: '🇷🇴' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.languageCode).toBe('RON');
  });

  it('has no Boosters page (the app uses Shields only; Rails booster rows are left as they are)', async () => {
    expect((await api().get('/boosters')).status).toBe(404);
  });

  it('Event Points: the XP of the reward events (db change 023) can not be changed; other events keep their editable XP', async () => {
    for (const [key, xp] of [['shadow_fallback_xp', 50], ['campaign_reward_xp', 0], ['lesson_question_correct_first_attempt', 10]] as const) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at)
         SELECT 0, '${key}', '${key}', ${xp}, now(), now() WHERE NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points WHERE key = '${key}')`,
      );
    }
    const idOf = async (key: string) => Number((await prisma.$queryRawUnsafe<{ id: bigint }[]>(`SELECT id FROM bx_block_educational_gamification_event_points WHERE key = '${key}'`))[0].id);
    const fallback = await idOf('shadow_fallback_xp');
    for (const xp of [0, -5, 60]) {
      const r = await api().put(`/event_points/${fallback}`, { xp });
      expect([xp, r.status, r.body.errors?.xp?.[0]]).toEqual([xp, 422, expect.stringMatching(/fixed at 50/)]);
    }
    // Saving it unchanged (another field edited) works; the XP stays 50.
    expect((await api().put(`/event_points/${fallback}`, { xp: 50, description: 'XP instead of a Shadow' })).body.data).toMatchObject({ xp: 50, description: 'XP instead of a Shadow' });
    const prize = await idOf('campaign_reward_xp');
    expect((await api().put(`/event_points/${prize}`, { xp: 40 })).body.errors.xp[0]).toMatch(/must stay 0/);
    expect((await api().put(`/event_points/${await idOf('lesson_question_correct_first_attempt')}`, { xp: 15 })).body.data).toMatchObject({ xp: 15 });
    expect(await prisma.$queryRawUnsafe(`SELECT key, xp FROM bx_block_educational_gamification_event_points WHERE key IN ('shadow_fallback_xp', 'campaign_reward_xp') ORDER BY key`))
      .toEqual([{ key: 'campaign_reward_xp', xp: 0 }, { key: 'shadow_fallback_xp', xp: 50 }]);
  });

  it('allows only one Terms and Conditions record', async () => {
    expect((await api().post('/terms_and_conditions', { description: '<p>Terms</p>' })).status).toBe(201);
    const second = await api().post('/terms_and_conditions', { description: '<p>More</p>' });
    expect(second.status).toBe(422);
    expect(second.body.message).toMatch(/can not create more than one record/);
  });

  it('shows app users with their profile, and filters by country', async () => {
    const grade = await api().post('/grades', { name: 'Grade 5', countryId });
    await prisma.$executeRawUnsafe(
      `INSERT INTO accounts (email, password_digest, app_language_id, role_id, status, activated, total_xp, created_at, updated_at) VALUES ('kid@tedix.test', 'x', 1, 1, 0, true, 120, now(), now()), ('other@tedix.test', 'x', 1, 1, 1, false, 5, now(), now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO bx_block_profile_profiles (account_id, user_name, app_country_id, country_id, category_id, created_at, updated_at)
       SELECT id, 'kiddo', ${countryId}, ${countryId}, ${grade.body.data.id}, now(), now() FROM accounts WHERE email = 'kid@tedix.test'`,
    );
    const list = await api().get(`/app_users?countryId=${countryId}`);
    expect(list.body.total).toBe(1);
    expect(list.body.data[0]).toMatchObject({ email: 'kid@tedix.test', userName: 'kiddo', countryIdLabel: 'Romania', gradeIdLabel: 'Grade 5', status: 0, totalXp: 120 });
    const id = list.body.data[0].id;
    expect(list.body.data[0].state).toBe('active');
    expect((await api().get('/app_users?state=suspended')).body.data.map((r: { email: string }) => r.email)).toEqual(['other@tedix.test']);
    // Editing is the App Users API (admin/app-users, app-users.e2e-spec.ts): the status is changed by its actions only.
    const edit = await api().put(`/app_users/${id}`, { status: 1, email: 'changed@tedix.test', isBlacklisted: true });
    expect(edit.body.data).toMatchObject({ status: 0, state: 'active', email: 'changed@tedix.test', changed: ['email'] });
    expect((await api().get('/app_users?q=kidd')).body.total).toBe(1);
  });

  const PNG = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000fa0000003208020000004f4f5d5c0000000049454e44ae426082',
    'hex',
  ); // 250×50 header only: enough for the size check and the upload

  it('requires images', async () => {
    const auth = { Authorization: `Bearer ${tokens.admin}` };
    const noImage = await api().post('/reward_gifts', { name: 'Mug', description: 'A mug' });
    expect(noImage.body.errors.image).toEqual(['Display image must be attached']);
    const gift = await request(app.getHttpServer()).post('/admin/api/reward_gifts').set(auth)
      .field('name', 'Mug').field('description', 'A mug').attach('image', PNG, { filename: 'mug.png', contentType: 'image/png' });
    expect(gift.status).toBe(201);
    expect(gift.body.data.image).toMatchObject({ filename: 'mug.png' });
  });

  describe('Shields, Shadow Categories and Shadows: a final catalogue', () => {
    const at = "'2026-01-01'";
    const x = (sql: string) => prisma.$executeRawUnsafe(sql);
    const rows = () => prisma.$queryRawUnsafe(`SELECT (SELECT json_agg(s ORDER BY id) FROM shields s) AS a, (SELECT json_agg(c ORDER BY id) FROM shadow_categories c) AS b, (SELECT json_agg(h ORDER BY id) FROM shadows h) AS c,
      (SELECT json_agg(t ORDER BY id) FROM active_storage_attachments t) AS d`);
    const image = (url: string, name: string, extra: Record<string, string> = {}) => {
      const r = request(app.getHttpServer()).put(`/admin/api${url}`).set({ Authorization: `Bearer ${tokens.admin}` });
      for (const [k, v] of Object.entries(extra)) r.field(k, v);
      return r.attach('image', PNG, { filename: name, contentType: 'image/png' });
    };

    beforeAll(async () => {
      await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (901, 'Iron', 'c', 2, 1, 'weeks', true, ${at}, ${at}), (902, 'Gold', 'c', 2, 1, 'weeks', true, ${at}, ${at})`);
      await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (901, 901, 'Forest', 2, ${at}, ${at}), (902, 901, 'Sea', 1, ${at}, ${at}), (903, 901, 'Empty', 3, ${at}, ${at})`);
      await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (901, 901, 'Wisp', 'Boo', 'c', ${at}, ${at}), (902, 902, 'Shade', 'Hey', 'c', ${at}, ${at})`);
      await x(`INSERT INTO active_storage_blobs (id, key, filename, byte_size, checksum, service_name, created_at) VALUES (901, 'first-shadow', 'first.png', 1, 'x', 'minio', ${at}), (902, 'first-shield', 'iron.png', 1, 'x', 'minio', ${at})`);
      await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) VALUES ('image', 'BxBlockEducationalGamification::Shadow', 901, 901, ${at}), ('image', 'BxBlockEducationalGamification::Shield', 901, 902, ${at})`);
    });

    it('is never added to, deleted from or reordered, not even by a full Admin', async () => {
      const before = await rows();
      const bodies = {
        shields: { name: 'Steel', content: '<p>x</p>', xpMultiplier: 3, durationUnit: 'days', durationValue: 3, active: false },
        shadow_categories: { shieldId: 901, name: 'Sky' },
        shadows: { shadowCategoryId: 902, name: 'New', tagline: 'Hey', content: '<p>x</p>' },
      };
      for (const [key, body] of Object.entries(bodies)) {
        const id = key === 'shadow_categories' ? 903 : 902;
        const answers = [await api().post(`/${key}`, body), await api().del(`/${key}/${id}`)];
        expect([key, answers.map((r) => r.status)]).toEqual([key, [405, 405]]);
      }
      expect((await api().put('/shadow_categories/901/position', { position: 1 })).status).toBe(405);
      for (const key of ['shields', 'shadows']) expect((await api().put(`/${key}/901/position`, { position: 1 })).status).toBe(404);
      expect(await rows()).toEqual(before);
      const list = await api().get('/shadow_categories?shieldId=901&sort=position&order=ASC');
      expect(list.body.data.map((c: { name: string }) => c.name)).toEqual(['Sea', 'Forest', 'Empty']);
    });

    it.each([
      ['/shields/901', { id: 5 }, 'id'], ['/shields/901', { xpMultiplier: 3 }, 'xpMultiplier'], ['/shields/901', { durationValue: 9 }, 'durationValue'],
      ['/shields/901', { durationUnit: 'months' }, 'durationUnit'], ['/shields/901', { active: false }, 'active'], ['/shields/901', { createdAt: '2020-01-01T00:00:00Z' }, 'createdAt'],
      ['/shadow_categories/901', { shieldId: 902 }, 'shieldId'], ['/shadow_categories/901', { position: 1 }, 'position'], ['/shadow_categories/901', { id: 5 }, 'id'],
      ['/shadows/901', { shadowCategoryId: 902 }, 'shadowCategoryId'], ['/shadows/901', { createdAt: '2020-01-01T00:00:00Z' }, 'createdAt'], ['/shadows/901', { id: 902 }, 'id'],
      ['/shields/901', { removeImage: true }, 'image'], ['/shadows/901', { removeImage: true }, 'image'],
    ])('PUT %s refuses %j, and saves nothing of the request', async (url, locked, field) => {
      const before = await rows();
      const r = await api().put(url, { name: 'Sneaky', ...locked });
      expect([r.status, Object.keys(r.body.errors)]).toEqual([422, [field]]);
      expect(await rows()).toEqual(before);
    });

    it('refuses a locked field sent with a file (multipart) too', async () => {
      const before = await rows();
      const r = await image('/shields/901', 'x.png', { xpMultiplier: '3' });
      expect([r.status, r.body.errors]).toEqual([422, { xpMultiplier: ['XP multiplier cannot be changed'] }]);
      expect(await rows()).toEqual(before);
    });

    it('edits names, tagline and content; a whole record sent back unchanged is fine; names stay unique', async () => {
      const whole = (await api().get('/shields/901')).body.data;
      expect((await api().put('/shields/901', { ...whole, name: 'Iron Will', content: '<p>Strong</p>' })).body.data).toMatchObject({ id: 901, name: 'Iron Will', content: '<p>Strong</p>', xpMultiplier: 2, durationValue: 1, durationUnit: 'weeks', active: true, createdAt: whole.createdAt });
      expect((await api().put('/shadow_categories/901', { name: 'Woods' })).body.data).toMatchObject({ id: 901, name: 'Woods', shieldId: 901, position: 2 });
      expect((await api().put('/shadows/901', { name: 'Will o Wisp', tagline: 'Follow me', content: '<p>Light</p>' })).body.data).toMatchObject({ id: 901, name: 'Will o Wisp', tagline: 'Follow me', content: '<p>Light</p>', shadowCategoryId: 901 });
      expect((await api().put('/shields/901', { name: 'gold' })).body.errors).toHaveProperty('name');
      expect((await api().put('/shadow_categories/901', { name: 'Sea' })).body.errors).toHaveProperty('name');
      expect((await api().put('/shadows/901', { name: 'Shade' })).body.errors).toHaveProperty('name');
      expect((await api('viewer').put('/shadows/901', { name: 'Nope' })).status).toBe(403);
    });

    it('keeps every replaced image, also when two admins replace it at once', async () => {
      const files = (app.get(StorageService).store as MemoryObjectStore).files;
      files.set('first-shadow', PNG);
      const one = (await image('/shadows/901', 'second.png')).body.data;
      expect([one.image.filename, one.previousImages.map((f: any) => f.filename)]).toEqual(['second.png', ['first.png']]);
      expect(one.previousImages[0]).toMatchObject({ url: 'memory://first-shadow', addedAt: '2026-01-01T00:00:00.000Z', replacedAt: expect.any(String) });
      const both = await Promise.all([image('/shadows/901', 'third.png'), image('/shadows/901', 'fourth.png')]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      const now = (await api().get('/shadows/901')).body.data;
      expect([now.image.filename, ...now.previousImages.map((f: any) => f.filename)].sort()).toEqual(['first.png', 'fourth.png', 'second.png', 'third.png']);
      expect(now.previousImages.at(-1).filename).toBe('first.png');
      for (const f of [now.image, ...now.previousImages]) expect(files.has(f.url.replace('memory://', ''))).toBe(true);
      expect(await prisma.$queryRawUnsafe(`SELECT name, COUNT(*)::int AS n FROM active_storage_attachments WHERE record_type = 'BxBlockEducationalGamification::Shadow' AND record_id = 901 GROUP BY name ORDER BY name`))
        .toEqual([{ name: 'image', n: 1 }, { name: 'previous_image', n: 3 }]);
      expect((await image('/shields/901', 'iron2.png')).body.data).toMatchObject({ image: { filename: 'iron2.png' }, previousImages: [{ filename: 'iron.png' }] });
      // A text edit leaves the images alone; other resources still replace for good.
      expect((await api().put('/shadows/901', { tagline: 'Again' })).body.data.previousImages).toHaveLength(3);
      expect((await api().get('/reward_gifts')).body.data[0]).not.toHaveProperty('previousImages');
    });
  });

  it('asks for the gift or the XP depending on the prize type', async () => {
    const xp = await api().post('/monthly_reward_configs', { metricType: 0, prizeType: 1, winnerCount: 3 });
    expect(xp.body.errors).toEqual({ xpAmount: ["XP amount can't be blank"] });
    expect((await api().post('/monthly_reward_configs', { metricType: 0, prizeType: 1, xpAmount: 50, winnerCount: 3 })).status).toBe(201);
    const dup = await api().post('/monthly_reward_configs', { metricType: 0, prizeType: 0, winnerCount: 1 });
    expect(dup.body.errors).toEqual({ metricType: ['Metric is already configured'], rewardGiftId: ['Prize gift must exist'] });
  });

  it('keeps sponsors and campaigns linked, and freezes a live campaign (force-close only)', async () => {
    const sponsor = await api().post('/sponsors', { name: 'Acme', contactName: 'Ana', typeOfSponsor: 'SMB', countryId, fromDateOfContract: '2026-01-01', toDateOfContract: '2025-01-01' });
    expect(sponsor.body.errors.toDateOfContract).toEqual(['Contract end date must be after start date']);
    const promo = await api().post('/sponsors', { name: 'Acme', contactName: 'Ana', typeOfSponsor: 'SMB', countryId, fromDateOfContract: '2026-01-01', toDateOfContract: '2027-01-01', puzzleMix: true });
    expect(promo.body.errors.bannerImage).toEqual(['Banner image must be attached when promo options are enabled']);
    const ok = await api().post('/sponsors', { name: 'Acme', contactName: 'Ana', typeOfSponsor: 'SMB', countryId, fromDateOfContract: '2026-01-01', toDateOfContract: '2027-01-01' });
    expect(ok.status).toBe(201);
    const future = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
    const campaign = {
      arenaType: 'periodic', name: 'Spring Cup', fromDate: future(1), toDate: future(10), status: 0, sponsorIds: [ok.body.data.id],
      audience: ['Students'], countryIds: [countryId], gradeIds: [1], subjectIds: [1], lessonIds: [1], lessonSelectionMode: 'auto',
    };
    const missing = await api().post('/campaigns', { ...campaign, lessonIds: [] , gradeIds: [999] });
    expect(missing.body.errors).toMatchObject({ lessonIds: ['Selected lessons must exist'], gradeIds: ['Grades must exist'] });
    const grade = (await api().get('/grades')).body.data[0];
    await prisma.$executeRawUnsafe(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Math', ${countryId}, now(), now())`);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_lessons (id, name, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at) VALUES (1, 'L1', 1, 1, 1, 1, 1, 1, now(), now(), now(), now())`);
    // A lesson without Challenge exercises cannot make the campaign's 20 questions (Periodic / Special Arena): refused.
    const empty = await api().post('/campaigns', { ...campaign, gradeIds: [grade.id] });
    expect(empty.body.errors.lessonIds[0]).toMatch(/“L1” has no Challenge exercise, so it is not eligible/);
    // 20 Challenge exercises (true / false, "Yes" right) make it valid.
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
      VALUES (901, 'Cup ML', 1, 1, 1, 1, 1, 1, 1, 1, now(), now())`);
    for (let i = 1; i <= 20; i++) {
      const [{ id: exId }] = await prisma.$queryRawUnsafe<{ id: bigint }[]>(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
        VALUES ('Cup ${i}', 1, 901, 1, 1, 1, 1, 1, 1, 1, now(), now()) RETURNING id`);
      const [qb] = await prisma.$queryRawUnsafe<{ id: bigint }[]>(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
        VALUES (${exId}, 'Cup question ${i}?', 'Yes', 'Think', 2, 'regular', now(), now()) RETURNING id`);
      const [g] = await prisma.$queryRawUnsafe<{ id: bigint }[]>(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, now(), now()) RETURNING id`);
      await prisma.$executeRawUnsafe(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
        VALUES (${g.id}, 'Yes', true, 1, now(), now()), (${g.id}, 'No', false, 2, now(), now())`);
    }
    const created = await api().post('/campaigns', { ...campaign, gradeIds: [grade.id] });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ sponsorIds: [ok.body.data.id], sponsorIdsLabels: ['Acme'], countryIds: [countryId], audience: ['Students'] });
    expect((await api().get(`/sponsors/${ok.body.data.id}`)).body.data.campaignIds).toEqual([created.body.data.id]);
    const id = created.body.data.id;
    const publish = await api().put(`/campaigns/${id}`, { status: 1 });
    expect(publish.body.errors.base).toHaveLength(4);
    for (const rewardType of [0, 1, 2, 3]) {
      expect((await api().post('/campaign_rewards', { campaignId: id, rewardType, prizeType: 1, xpAmount: 10, winnerCount: 1 })).status).toBe(201);
    }
    expect((await api().post('/campaign_rewards', { campaignId: id, rewardType: 0, prizeType: 1, xpAmount: 10, winnerCount: 1 })).body.errors.rewardType)
      .toEqual(['Reward type is already configured for this campaign']);
    expect((await api().put(`/campaigns/${id}`, { status: 1 })).status).toBe(200);
    await prisma.$executeRawUnsafe(`UPDATE campaigns SET from_date = now() - interval '1 day' WHERE id = ${id}`);
    const locked = await api().put(`/campaigns/${id}`, { name: 'Renamed', toDate: future(5) });
    expect(locked.body.errors).toMatchObject({
      name: ['Name cannot be changed once the campaign is live or has activity'],
      toDate: ['To date cannot be changed once the campaign is live: close it to end it now'],
    });
    // Live: frozen, no extension either, and its rewards are fixed; it can only be force-closed.
    expect((await api().put(`/campaigns/${id}`, { toDate: future(60) })).body.errors.toDate[0]).toMatch(/close it to end it now/);
    expect((await api().post('/campaign_rewards', { campaignId: id, rewardType: 1, prizeType: 1, xpAmount: 10, winnerCount: 2 })).status).toBe(422);
    expect((await api().del(`/campaigns/${id}`)).body.message).toBe('Cannot delete record because dependent campaign rewards, sponsor campaigns exist');
  });

  it('lists claimed rewards only and enforces the claim status rules', async () => {
    const [{ id: campaignId }] = await prisma.$queryRawUnsafe<{ id: bigint }[]>('SELECT id FROM campaigns LIMIT 1');
    const [{ id: rewardId }] = await prisma.$queryRawUnsafe<{ id: bigint }[]>(`SELECT id FROM campaign_rewards WHERE campaign_id = ${campaignId} LIMIT 1`);
    const [{ id: accountId }] = await prisma.$queryRawUnsafe<{ id: bigint }[]>('SELECT id FROM accounts LIMIT 1');
    await prisma.$executeRawUnsafe(
      `INSERT INTO campaign_reward_allocations (campaign_id, campaign_reward_id, account_id, reward_type, prize_type, status, reward_gift_name, full_name, phone, created_at, updated_at) VALUES
       (${campaignId}, ${rewardId}, ${accountId}, 0, 0, 0, 'Bike', NULL, NULL, now(), now()),
       (${campaignId}, ${rewardId}, ${accountId}, 0, 0, 1, 'Bike', 'Ana Pop', '+40712345678', now(), now())`,
    );
    const list = await api().get('/campaign_reward_claims');
    expect(list.body.total).toBe(1);
    const claim = list.body.data[0];
    expect(claim).toMatchObject({ status: 1, rewardGiftName: 'Bike', campaignIdLabel: 'Spring Cup' });
    expect((await api().get(`/campaign_reward_claims?accountEmail=${encodeURIComponent(claim.accountIdLabel.slice(0, 4))}`)).body.total).toBe(1);
    const pendingId = Number(claim.id) - 1;
    expect((await api().get(`/campaign_reward_claims/${pendingId}`)).status).toBe(404);
    // The campaign is not closed yet, so the claim cannot change (campaign_must_be_closed).
    expect((await api().put(`/campaign_reward_claims/${claim.id}`, { status: 2 })).body.errors.base).toEqual(['Rewards can only be allocated once the campaign is closed']);
    await prisma.$executeRawUnsafe(`UPDATE campaigns SET status = 2 WHERE id = ${campaignId}`);
    const shipped = await api().put(`/campaign_reward_claims/${claim.id}`, { status: 2, trackingNumber: 'TRK1', fullName: 'Hacked' });
    expect(shipped.body.data).toMatchObject({ status: 2, trackingNumber: 'TRK1', fullName: 'Ana Pop' });
    expect((await api().put(`/campaign_reward_claims/${claim.id}`, { status: 3 })).body.errors.base).toEqual(['Reward has already been finalized and cannot be edited']);
    expect((await api().post('/campaign_reward_claims', { status: 1 })).status).toBe(405);
    expect((await api().del(`/campaign_reward_claims/${claim.id}`)).status).toBe(405);

    await prisma.$executeRawUnsafe(
      `INSERT INTO monthly_reward_allocations (month, year, metric_type, prize_type, account_id, status, created_at, updated_at) VALUES (1, 2026, 3, 0, ${accountId}, 0, now(), now())`,
    );
    expect((await api().get('/monthly_reward_claims')).body.total).toBe(0);
    await prisma.$executeRawUnsafe('UPDATE monthly_reward_allocations SET status = 1');
    const monthly = (await api().get('/monthly_reward_claims?metricType=3')).body.data[0];
    expect((await api().put(`/monthly_reward_claims/${monthly.id}`, { status: 2 })).body.data.status).toBe(2);
    expect((await api('sub').get('/monthly_reward_claims')).status).toBe(403);
    expect((await api('viewer').put(`/monthly_reward_claims/${monthly.id}`, { status: 1 })).status).toBe(403);
  });

  it('creates subscription plans with Stripe references and lists user subscriptions', async () => {
    const bad = await api().post('/subscription_plans', { name: ' x ', interval: 0, intervalCount: 0, priceCents: -1 });
    expect(bad.body.errors).toMatchObject({
      name: ['Name is too short (minimum is 2 characters)'],
      intervalCount: ['Interval count must be greater than 0'],
      priceCents: ['Price (€) must be greater than or equal to 0'],
      description: ["Description can't be blank"],
    });
    const plan = await api().post('/subscription_plans', { name: 'Premium  Monthly', interval: 0, intervalCount: 1, priceCents: 5, description: 'All lessons' });
    expect(plan.status).toBe(201);
    expect(plan.body.data).toMatchObject({ name: 'Premium Monthly', active: true });
    expect(plan.body.data.stripePriceId).toMatch(/^test_price_/);
    expect((await api().post('/subscription_plans', { name: 'premium monthly', interval: 1, intervalCount: 1, priceCents: 50, description: 'x' })).body.errors.name)
      .toEqual(['Name has already been taken']);
    const edited = await api().put(`/subscription_plans/${plan.body.data.id}`, { name: 'Renamed', priceCents: 99, description: 'Everything', active: false });
    expect(edited.body.data).toMatchObject({ name: 'Premium Monthly', priceCents: 5, description: 'Everything', active: false });
    expect((await api().del(`/subscription_plans/${plan.body.data.id}`)).status).toBe(405);

    const [{ id: accountId }] = await prisma.$queryRawUnsafe<{ id: bigint }[]>(`SELECT account_id AS id FROM bx_block_profile_profiles WHERE user_name = 'kiddo'`);
    await prisma.$executeRawUnsafe(
      `INSERT INTO bx_block_stripe_integration_subscriptions (plan_id, account_id, status, auto_renewal, start_date, end_date, created_at, updated_at) VALUES (${plan.body.data.id}, ${accountId}, 'active', true, now(), now() + interval '1 month', now(), now())`,
    );
    const subs = await api().get('/user_subscriptions?userName=kidd&status=active');
    expect(subs.body.total).toBe(1);
    expect(subs.body.data[0]).toMatchObject({ userName: 'kiddo', planIdLabel: 'Premium Monthly', status: 'active' });
    expect((await api().put(`/user_subscriptions/${subs.body.data[0].id}`, { status: 'canceled' })).status).toBe(405);
  });

  it('builds micro lessons with exercises, question banks, options and images', async () => {
    const [lesson] = await prisma.$queryRawUnsafe<Record<string, bigint>[]>('SELECT id, country_id, category_id, sub_category_id, course_id, main_id, unit_id FROM bx_block_profile_lessons WHERE id = 1');
    const c = lesson.country_id, g = lesson.category_id, s = lesson.sub_category_id;
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_courses (id, course_name, country_id, category_id, sub_category_id, created_at, updated_at) VALUES (${lesson.course_id}, 'Algebra', ${c}, ${g}, ${s}, now(), now())`);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_mains (id, name, course_id, country_id, category_id, sub_category_id, created_at, updated_at) VALUES (${lesson.main_id}, 'Basics', ${lesson.course_id}, ${c}, ${g}, ${s}, now(), now())`);
    await prisma.$executeRawUnsafe(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, country_id, category_id, sub_category_id, created_at, updated_at) VALUES (${lesson.unit_id}, 'Unit 1', ${lesson.main_id}, ${lesson.course_id}, ${c}, ${g}, ${s}, now(), now())`);
    const tree = {
      countryId: Number(c), categoryId: Number(g), subCategoryId: Number(s), courseId: Number(lesson.course_id),
      mainId: Number(lesson.main_id), unitId: Number(lesson.unit_id), lessonId: 1,
    };
    const text = await api().post('/micro_lessons', { ...tree, name: 'Fractions', microLessonType: 1 });
    expect(text.body.errors).toEqual({ description: ["Content (Text) can't be blank"] });
    const video = await api().post('/micro_lessons', { ...tree, name: 'Fractions', microLessonType: 0 });
    expect(video.body.errors).toEqual({ summaryVideo: ['Video must be attached'] });
    const ml = await api().post('/micro_lessons', { ...tree, name: '  <b>Fractions</b>  ', microLessonType: 1, description: '<p onclick="x()">Hi <script>alert(1)</script><a href="y">there</a></p>' });
    expect(ml.status).toBe(201);
    expect(ml.body.data).toMatchObject({ name: '<b>Fractions</b>', description: '<p>Hi there</p>', position: 1, path: 'Romania/Grade 5/Math/Algebra/Basics/Unit 1/L1' });
    expect((await api().post('/micro_lessons', { ...tree, name: '<b>fractions</b>', microLessonType: 1, description: 'x' })).body.errors.name).toEqual(['Name has already been taken for this lesson']);
    const mlId = ml.body.data.id;

    const exercise = await api().post('/exercises', { microLessonId: mlId, name: 'Practice', categoryType: 0 });
    expect(exercise.status).toBe(201);
    const [copied] = await prisma.$queryRawUnsafe<{ unit_id: bigint; lesson_id: bigint }[]>(`SELECT unit_id, lesson_id FROM bx_block_assessmenttest_assessments WHERE id = ${exercise.body.data.id}`);
    expect(copied).toEqual({ unit_id: lesson.unit_id, lesson_id: 1n });
    const qb = await api().post('/question_banks', { assessmentId: exercise.body.data.id, questionbankType: 'regular', questionType: 11, question: 'Next?', hint: 'h', solution: 's' });
    expect(qb.status).toBe(201);
    expect((await api().post('/option_groups', { questionbankId: qb.body.data.id })).body.errors.shapeType).toEqual(['Shape must exist']);
    const group = await api().post('/option_groups', { questionbankId: qb.body.data.id, shapeType: 'triangle' });
    expect((await api().post('/answer_options', { answerOptionGroupId: group.body.data.id, option: '<p>3</p>', sequenceNumber: 1, isCorrect: true })).status).toBe(201);
    expect((await api().get(`/option_groups/${group.body.data.id}`)).body.data.optionsText).toBe('3 ✓');
    expect((await api().post('/variables', { questionbankId: qb.body.data.id, name: 'a', valueType: 'integer' })).status).toBe(201);
    expect((await api().post('/variables', { questionbankId: qb.body.data.id, name: 'A', valueType: 'integer' })).body.errors.name).toEqual(['Variable Name has already been taken']);

    const image = await request(app.getHttpServer()).post('/admin/api/content_images').set({ Authorization: `Bearer ${tokens.admin}` })
      .field('contentableType', 'BxBlockProfile::MicroSummary').field('summaryOfMicroLessonId', String(mlId)).field('keyName', 'pie')
      .attach('image', PNG, { filename: 'pie.png', contentType: 'image/png' });
    expect(image.status).toBe(201);
    expect(image.body.data).toMatchObject({ contentableType: 'BxBlockProfile::MicroSummary', summaryOfMicroLessonId: mlId, parentPath: `micro_lessons/${mlId}`, attrName: 'Description' });
    expect((await api().get(`/content_images?contentableType=BxBlockProfile::MicroSummary&summaryOfMicroLessonId=${mlId}`)).body.total).toBe(1);
    expect((await api().post('/content_images', { keyName: 'orphan' })).body.errors.base).toEqual(['Add content images from a micro lesson or question bank page']);

    // The exercise editor: one exercise with its question, groups and options, saved and deleted in one go.
    const second = await api().post('/exercises', { microLessonId: mlId, name: 'Second', categoryType: 0 });
    const editorBody = (questionId: number | null, groups: object[]) => ({
      name: 'Second edited', isAha: true,
      question: { id: questionId, questionType: 0, question: 'Pick one', questionBody: null, hint: 'h', solution: 's', groups },
    });
    const sid = second.body.data.id;
    expect((await api().put(`/workspace/exercises/${sid}`, editorBody(null, [{ options: [{ option: 'A', isCorrect: true, sequenceNumber: null }, { option: 'B', isCorrect: false, sequenceNumber: null }] }]))).status).toBe(200);
    const [saved] = await prisma.$queryRawUnsafe<Record<string, any>[]>(
      `SELECT a.name, a.is_aha, q.id AS qid, q.hint FROM bx_block_assessmenttest_assessments a JOIN bx_block_assessmenttest_questionbanks q ON q.assessment_id = a.id WHERE a.id = ${sid}`,
    );
    expect(saved).toMatchObject({ name: 'Second edited', is_aha: true, hint: 'h' });
    const opts = await prisma.$queryRawUnsafe<Record<string, any>[]>(
      `SELECT o.id, o.option FROM bx_block_assessmenttest_answer_options o JOIN answer_option_groups g ON g.id = o.answer_option_group_id WHERE g.questionbank_id = ${saved.qid} ORDER BY o.id`,
    );
    expect(opts.map((o) => o.option)).toEqual(['A', 'B']);
    const [grp] = await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT id FROM answer_option_groups WHERE questionbank_id = ${saved.qid}`);
    const resave = await api().put(`/workspace/exercises/${sid}`, editorBody(Number(saved.qid), [{ id: Number(grp.id), options: [{ id: Number(opts[1].id), option: 'B!', isCorrect: true, sequenceNumber: null }] }]));
    expect(resave.status).toBe(200);
    expect((await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT count(*)::int AS n FROM bx_block_assessmenttest_questionbanks WHERE assessment_id = ${sid}`))[0].n).toBe(1);
    expect((await api().put(`/workspace/exercises/${exercise.body.data.id}`, editorBody(Number(saved.qid), []))).status).toBe(400);
    // Translations of the exercise, its question and an option (own tables after DB change 002).
    await prisma.$executeRawUnsafe(
      `INSERT INTO bx_block_language_options_languages (name, language_code, emoji_flag, created_at, updated_at)
       VALUES ('Romanian', 'RO', 'ro', now(), now()), ('English', 'EN', 'en', now(), now())`,
    );
    const [en] = await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT id FROM bx_block_language_options_languages WHERE language_code = 'EN'`);
    const tr = (itemType: string, itemId: number, field: string, value: string, status?: string) =>
      api().put('/workspace/translations', { itemType, itemId, field, languageId: Number(en.id), value, status });
    expect((await tr('exercise', sid, 'name', 'Second (EN)')).status).toBe(200);
    expect((await tr('question', Number(saved.qid), 'hint', 'Hint EN', 'reviewed')).status).toBe(200);
    expect((await tr('question', Number(saved.qid), 'question', 'Pick one EN')).status).toBe(200);
    expect((await tr('option', Number(opts[1].id), 'option', 'B EN')).status).toBe(200);
    expect((await tr('question', Number(saved.qid), 'question', '')).status).toBe(200);
    const ws = (await api().get(`/workspace/micro_lessons/${mlId}`)).body.data;
    const mine = ws.translations
      .filter((t: any) => t.languageId === Number(en.id))
      .map((t: any) => `${t.itemType}:${t.field}=${t.value}:${t.status}:${t.outdated}`)
      .sort();
    expect(mine).toEqual(['exercise:name=Second (EN):edited:false', 'option:option=B EN:edited:false', 'question:hint=Hint EN:reviewed:false']);
    if (process.env.TEST_DB_CHANGES) {
      const rows = await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT name, question, hint, status FROM exercise_translations WHERE exercise_id = ${sid}`);
      expect(rows).toEqual([{ name: 'Second (EN)', question: null, hint: 'Hint EN', status: { name: 'edited', hint: 'reviewed' } }]);
    }

    if (process.env.TEST_DB_CHANGES) {
      const [row] = await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT name, question FROM exercises WHERE id = ${sid}`);
      expect(row).toEqual({ name: 'Second edited', question: 'Pick one' });
    }
    // Exercise list order (DB change 003): drag to reorder; refused before the change.
    const order = await api().put('/workspace/exercises/order', { microLessonId: mlId, ids: [sid, exercise.body.data.id] });
    if (process.env.TEST_DB_CHANGES) {
      expect(order.status).toBe(200);
      const list = (await api().get(`/workspace/micro_lessons/${mlId}`)).body.data;
      expect(list.canReorder).toBe(true);
      expect(list.exercises.map((x: any) => [x.id, x.position])).toEqual([[sid, 1], [exercise.body.data.id, 2]]);
      expect((await api().put('/workspace/exercises/order', { microLessonId: mlId, ids: [sid] })).status).toBe(400);
      await prisma.$executeRawUnsafe(`UPDATE exercises SET needs_review = true, review_note = 'x' WHERE id = ${sid}`);
      expect((await api().get(`/workspace/micro_lessons/${mlId}`)).body.data.exercises[0]).toMatchObject({ needsReview: true, reviewNote: 'x' });
      await api().put(`/workspace/exercises/${sid}`, editorBody(Number(saved.qid), [{ id: Number(grp.id), options: [{ id: Number(opts[1].id), option: 'B!', isCorrect: true, sequenceNumber: null }] }]));
      expect((await api().get(`/workspace/micro_lessons/${mlId}`)).body.data.exercises[0]).toMatchObject({ needsReview: false, reviewNote: null });
    } else {
      expect(order.status).toBe(400);
      expect((await api().get(`/workspace/micro_lessons/${mlId}`)).body.data.canReorder).toBe(false);
    }
    // Exercise / Challenge ticks are category_type (0 exercise, 1 challenge, 2 both); not sent keeps it.
    const category = async () =>
      (await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT category_type FROM bx_block_assessmenttest_assessments WHERE id = ${sid}`))[0].category_type;
    expect(await category()).toBe(0);
    const withCategory = (categoryType: unknown) => ({ ...editorBody(Number(saved.qid), []), isAha: false, categoryType });
    expect((await api().put(`/workspace/exercises/${sid}`, withCategory(2))).status).toBe(200);
    expect(await category()).toBe(2);
    expect((await api().put(`/workspace/exercises/${sid}`, withCategory(null))).status).toBe(200);
    expect(await category()).toBe(2);
    expect((await api().put(`/workspace/exercises/${sid}`, withCategory(1))).status).toBe(200);
    expect(await category()).toBe(1);
    const badCategory = await api().put(`/workspace/exercises/${sid}`, withCategory(3));
    expect(badCategory.status).toBe(400);
    expect(badCategory.body.problems).toContain('Invalid Exercise / Challenge value');
    expect((await api().put(`/workspace/exercises/${sid}`, withCategory(0))).status).toBe(200);
    expect(await category()).toBe(0);
    // AHA is a tick of its own (is_aha): it no longer clears the Exercise / Challenge ticks.
    expect((await api().put(`/workspace/exercises/${sid}`, { ...withCategory(2), isAha: true })).status).toBe(200);
    expect(await category()).toBe(2);
    expect((await api().put(`/workspace/exercises/${sid}`, withCategory(2))).status).toBe(200);
    expect(await category()).toBe(2);
    // "Add exercise" dialog: creates the exercise (hierarchy from the micro lesson, last in the list), no question yet.
    expect((await api().post('/workspace/exercises', { microLessonId: mlId, name: 'x' })).status).toBe(400);
    expect((await api().post('/workspace/exercises', { microLessonId: mlId, name: 'second EDITED' })).body.message).toBe('Name has already been taken for this micro lesson');
    expect((await api().post('/workspace/exercises', { microLessonId: 999999, name: 'Third' })).status).toBe(404);
    const added = await api().post('/workspace/exercises', { microLessonId: mlId, name: '  Third   one ', isAha: true });
    expect(added.status).toBe(201);
    const aid = added.body.data.id;
    const [addedRow] = await prisma.$queryRawUnsafe<Record<string, any>[]>(
      `SELECT a.name, a.is_aha, a.category_type, a.lesson_id = m.lesson_id AND a.unit_id = m.unit_id AS same_place
       FROM bx_block_assessmenttest_assessments a JOIN bx_block_profile_micro_lessons m ON m.id = a.micro_lesson_id WHERE a.id = ${aid}`,
    );
    expect(addedRow).toEqual({ name: 'Third one', is_aha: true, category_type: 0, same_place: true });
    const challenge = await api().post('/workspace/exercises', { microLessonId: mlId, name: 'Challenge one', categoryType: 1 });
    expect(challenge.status).toBe(201);
    expect((await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT category_type FROM bx_block_assessmenttest_assessments WHERE id = ${challenge.body.data.id}`))[0].category_type).toBe(1);
    expect((await api().post('/workspace/exercises', { microLessonId: mlId, name: 'Bad category', categoryType: 'x' })).status).toBe(400);
    const aha = await api().post('/workspace/exercises', { microLessonId: mlId, name: 'Aha one', isAha: true, categoryType: 2 });
    expect((await prisma.$queryRawUnsafe<Record<string, any>[]>(`SELECT category_type, is_aha FROM bx_block_assessmenttest_assessments WHERE id = ${aha.body.data.id}`))[0]).toEqual({ category_type: 2, is_aha: true });
    expect((await api().del(`/workspace/exercises/${aha.body.data.id}`)).status).toBe(200);
    expect((await api().del(`/workspace/exercises/${challenge.body.data.id}`)).status).toBe(200);
    const wsAdded = (await api().get(`/workspace/micro_lessons/${mlId}`)).body.data;
    expect(wsAdded.exercises.find((x: any) => x.id === aid)).toMatchObject({ name: 'Third one', questions: [] });
    if (process.env.TEST_DB_CHANGES) expect(wsAdded.exercises.map((x: any) => x.id)).toEqual([sid, exercise.body.data.id, aid]);
    expect((await api().put(`/workspace/exercises/${aid}`, { ...editorBody(null, [{ options: [{ option: 'A', isCorrect: true, sequenceNumber: null }] }]), name: 'Third one' })).status).toBe(200);
    expect((await api().del(`/workspace/exercises/${aid}`)).status).toBe(200);

    // generateQuestion. Part A: examples become template exercises in the existing tables ({{a}} text + variables).
    const preview = await api().post('/workspace/question-templates/preview', { examples: ['2+3=5', '12 : 3 = 4', '2+3=6'], count: 3, seed: 1 });
    expect(preview.status).toBe(201);
    expect(preview.body.data.templates.map((t: any) => t.pattern)).toEqual(['{{a}} + {{b}} = {{c}}', '{{a}} : {{b}} = {{c}}']);
    expect(preview.body.data.templates[0].questions[0]).toMatchObject({ questionBody: '2 + 3 = [Blank]', answer: '5' });
    expect(preview.body.data.skipped.map((x: any) => x.example)).toEqual(['2+3=6']);
    expect((await api().post('/workspace/question-templates/preview', { examples: ['hello'] })).status).toBe(400);
    expect((await api().post('/workspace/question-templates/generate', { examples: ['2+3=5'], count: 15 })).body.data.templates[0].questions).toHaveLength(15);
    expect((await api('viewer').post('/workspace/question-templates', { examples: ['2+3=5'], microLessonId: mlId })).status).toBe(403);
    const tpl = await api().post('/workspace/question-templates', { examples: ['2+3=5', '7 - 4 = 3'], microLessonId: mlId });
    expect(tpl.status).toBe(201);
    const [add, sub] = tpl.body.data.saved;
    expect(add).toMatchObject({ name: 'Fill in the Blank: {{a}} + {{b}} = {{c}}', sample: { questionBody: '2 + 3 = [Blank]', answer: '5' } });
    const [q] = await prisma.$queryRawUnsafe<Record<string, any>[]>(
      `SELECT id, questionbank_type, question_type, question_body FROM bx_block_assessmenttest_questionbanks WHERE assessment_id = ${add.exerciseId}`,
    );
    expect(q).toMatchObject({ questionbank_type: 'template', question_type: 3, question_body: '{{a}} + {{b}} = [Blank]' });
    expect(await prisma.$queryRawUnsafe(`SELECT name, value_type, min_val, max_val, formula FROM bx_block_assessmenttest_variables WHERE questionbank_id = ${q.id} ORDER BY id`)).toEqual([
      { name: 'a', value_type: 'integer', min_val: 1, max_val: 9, formula: null },
      { name: 'b', value_type: 'integer', min_val: 1, max_val: 9, formula: null },
      { name: 'c', value_type: 'integer', min_val: 1, max_val: null, formula: 'a + b' },
    ]);
    expect(
      await prisma.$queryRawUnsafe(
        `SELECT o.option, o.is_correct, o.sequence_number FROM bx_block_assessmenttest_answer_options o JOIN answer_option_groups g ON g.id = o.answer_option_group_id WHERE g.questionbank_id = ${q.id} ORDER BY o.id`,
      ),
    ).toEqual([
      { option: '{{c}}', is_correct: true, sequence_number: 1 },
      { option: '{{c + 1}}', is_correct: false, sequence_number: null },
      { option: '{{c - 1}}', is_correct: false, sequence_number: null },
    ]);
    // Part B: each call gives new numbers, with the answer.
    const served = await api().get(`/workspace/exercises/${add.exerciseId}/questions?count=15&seed=3`);
    expect(served.status).toBe(200);
    expect(served.body.data.generated).toBe(true);
    expect(served.body.data.questions).toHaveLength(15);
    expect(new Set(served.body.data.questions.map((x: any) => x.questionBody)).size).toBe(15);
    for (const x of served.body.data.questions) {
      expect(Number(x.answer)).toBe(x.values.a + x.values.b);
      expect(x.questionBody).toBe(`${x.values.a} + ${x.values.b} = [Blank]`);
    }
    expect((await api('viewer').get(`/workspace/exercises/${add.exerciseId}/questions?count=2`)).status).toBe(200);
    expect((await api().get(`/workspace/exercises/${add.exerciseId}/questions?count=0`)).status).toBe(400);
    // An exercise without variables comes back as it is.
    const fixed = (await api().get(`/workspace/exercises/${sid}/questions`)).body.data;
    expect(fixed).toMatchObject({ generated: false });
    expect(fixed.questions).toHaveLength(1);
    // The quiz of the micro lesson: one question per exercise, the template ones filled in.
    const quizRes = await api().get(`/workspace/micro_lessons/${mlId}/quiz?seed=1`);
    expect(quizRes.status).toBe(200);
    const quiz = quizRes.body.data;
    const quizAdd = quiz.exercises.find((x: any) => x.exerciseId === add.exerciseId);
    expect(quizAdd.generated).toBe(true);
    expect(quizAdd.question.questionBody).not.toContain('{{');
    expect(quiz.exercises.find((x: any) => x.exerciseId === sid).generated).toBe(false);
    // Into an existing exercise: it keeps its name, its question and variables are replaced.
    const into = await api().post('/workspace/question-templates', { examples: ['2, 4, 6, ?'], exerciseId: sub.exerciseId });
    expect(into.body.data.saved[0]).toMatchObject({ exerciseId: sub.exerciseId, name: sub.name, type: 'Number Pattern' });
    const tplRead = (await api().get(`/workspace/exercises/${sub.exerciseId}/template`)).body.data;
    expect(tplRead.template.questionType).toBe(10);
    expect(tplRead.template.variables.map((v: any) => v.name)).toEqual(['s', 'd']);
    expect(tplRead.problems).toEqual([]);
    expect((await api().post('/workspace/question-templates', { examples: ['2+3=5', '2,4,6,?'], exerciseId: sub.exerciseId })).status).toBe(400);
    const again = await api().post('/workspace/question-templates', { examples: ['2+3=5'], microLessonId: mlId });
    expect(again.body.data.saved[0].name).toBe('Fill in the Blank: {{a}} + {{b}} = {{c}} (2)');
    // Part B links (change 005): one template feeds the quizzes of other micro lessons too.
    const other = (await api().post('/micro_lessons', { ...tree, name: 'Adding practice', microLessonType: 1, description: 'Sums' })).body.data.id;
    const linkUrl = `/workspace/micro_lessons/${other}/template-links`;
    if (process.env.TEST_DB_CHANGES) {
      expect((await api('viewer').post(linkUrl, { exerciseId: add.exerciseId })).status).toBe(403);
      const link = await api().post(linkUrl, { exerciseId: add.exerciseId, questionCount: 3 });
      expect(link.status).toBe(201);
      expect(link.body.data).toMatchObject({ exerciseId: add.exerciseId, microLessonId: other, templateMicroLessonId: mlId, position: 1, questionCount: 3 });
      expect((await api().post(linkUrl, { exerciseId: add.exerciseId })).body.message).toMatch(/already linked/);
      expect((await api().post(linkUrl, { exerciseId: sid })).body.message).toMatch(/not a template/);
      expect((await api().post(`/workspace/micro_lessons/${mlId}/template-links`, { exerciseId: add.exerciseId })).body.message).toMatch(/already in the micro lesson/);
      expect((await api().post(linkUrl, { exerciseId: add.exerciseId, questionCount: 99 })).status).toBe(400);
      // Saving with linkTo links the new template right away.
      const linked = (await api().post('/workspace/question-templates', { examples: ['6 × 7 = 42'], microLessonId: mlId, linkTo: [other] })).body.data.saved[0];
      expect(linked.links).toMatchObject([{ microLessonId: other, position: 2, questionCount: 1 }]);
      expect((await api().get(linkUrl)).body.data.map((x: any) => x.exerciseId)).toEqual([add.exerciseId, linked.exerciseId]);
      expect((await api().get(`/workspace/exercises/${add.exerciseId}/template-links`)).body.data.map((x: any) => x.microLessonId)).toEqual([other]);
      // The other quiz: 3 new questions from the first template, 1 from the second.
      const otherQuiz = (await api().get(`/workspace/micro_lessons/${other}/quiz`)).body.data.exercises;
      expect(otherQuiz.map((x: any) => [x.exerciseId, x.source])).toEqual([
        [add.exerciseId, 'linked'], [add.exerciseId, 'linked'], [add.exerciseId, 'linked'], [linked.exerciseId, 'linked'],
      ]);
      expect(new Set(otherQuiz.slice(0, 3).map((x: any) => x.question.questionBody)).size).toBe(3);
      expect(otherQuiz.every((x: any) => x.generated && !x.question.questionBody.includes('{{'))).toBe(true);
      const upd = await api().patch(`${linkUrl}/${link.body.data.id}`, { questionCount: 2, position: 5 });
      expect(upd.body.data).toMatchObject({ questionCount: 2, position: 5 });
      expect((await api().get(linkUrl)).body.data.map((x: any) => x.exerciseId)).toEqual([linked.exerciseId, add.exerciseId]);
      expect((await api().del(`${linkUrl}/${link.body.data.id}`)).status).toBe(200);
      expect((await api().del(`${linkUrl}/${link.body.data.id}`)).status).toBe(404);
      // Deleting the template exercise removes its links.
      expect((await api().del(`/workspace/exercises/${linked.exerciseId}`)).status).toBe(200);
      expect((await api().get(linkUrl)).body.data).toEqual([]);
    } else {
      expect((await api().post(linkUrl, { exerciseId: add.exerciseId })).body.message).toMatch(/needs database change 005/);
      expect((await api().get(`/workspace/micro_lessons/${other}/quiz`)).body.data.exercises).toEqual([]);
    }
    expect((await api().del(`/micro_lessons/${other}`)).status).toBe(200);
    // Paste questions in "Add an exercise": arithmetic lines become templates (Part A), the rest is read by Claude.
    const imp = '/workspace/question-templates/import';
    expect((await api('viewer').post(`${imp}/preview`, { type: 2, text: '2+3=5' })).status).toBe(403);
    expect((await api().post(`${imp}/preview`, { type: 9, text: '2+3=5' })).status).toBe(400);
    expect((await api().post(`${imp}/preview`, { type: 2, text: '  ' })).status).toBe(400);
    const arith = (await api().post(`${imp}/preview`, { type: 7, text: '2+3=5\n7+1=8\n9-4=5' })).body.data;
    expect(arith.source).toBe('template');
    expect(arith.items.map((x: any) => x.pattern)).toEqual(['{{a}} + {{b}} = {{c}}', '{{a}} - {{b}} = {{c}}']);
    const read = (await api().post(`${imp}/preview`, { type: 2, text: 'Cat face 7 x 8? 56\nCapitala Frantei? Paris\nSalut' })).body.data;
    expect(read.source).toBe('claude');
    expect(read.skipped).toEqual([{ text: 'Salut', reason: 'Not a question' }]);
    expect(read.items[0]).toMatchObject({ kind: 'exercise', problems: [], question: { questionType: 2, groups: [{ options: [{ option: '<p>54</p>' }, { option: '<p>56</p>', isCorrect: true }, { option: '<p>58</p>' }] }] } });
    expect(read.items[1].problems).toEqual(['Hint is missing']);
    // Same lines with generate: false go to Claude too.
    expect((await api().post(`${imp}/preview`, { type: 7, text: '2+3=5', generate: false })).body.data.source).toBe('claude');
    expect((await api().post(`${imp}/preview`, { type: 2, text: 'fail' })).status).toBe(400);
    // Save: the template, the good question; the one without a hint is refused by the editor's checks.
    const savedImp = (await api().post(imp, { microLessonId: mlId, items: [
      { ...arith.items[0], name: 'Imported 1' },
      { ...read.items[0], name: 'Imported 2' },
      { ...read.items[1], name: 'Imported 3' },
    ] })).body.data;
    expect(savedImp.created.map((x: any) => [x.name, x.kind])).toEqual([['Imported 1', 'template'], ['Imported 2', 'exercise']]);
    expect(savedImp.failed).toMatchObject([{ index: 2, name: 'Imported 3' }]);
    expect(await prisma.$queryRawUnsafe(`SELECT name FROM bx_block_assessmenttest_assessments WHERE name LIKE 'Imported%' ORDER BY id`)).toEqual([{ name: 'Imported 1' }, { name: 'Imported 2' }]);
    const opened = (await api().get(`/workspace/exercises/${savedImp.created[1].exerciseId}/questions`)).body.data;
    expect(opened.questions[0]).toMatchObject({ answer: '<p>56</p>' });
    expect((await api().get(`/workspace/exercises/${savedImp.created[0].exerciseId}/questions?count=3`)).body.data.generated).toBe(true);
    for (const x of savedImp.created) expect((await api().del(`/workspace/exercises/${x.exerciseId}`)).status).toBe(200);
    for (const id of [add.exerciseId, sub.exerciseId, again.body.data.saved[0].exerciseId]) expect((await api().del(`/workspace/exercises/${id}`)).status).toBe(200);

    expect((await api().del(`/workspace/exercises/${sid}`)).status).toBe(200);
    expect(await prisma.$queryRawUnsafe(`SELECT id FROM bx_block_assessmenttest_assessments WHERE id = ${sid}`)).toEqual([]);

    expect((await api().del(`/exercises/${exercise.body.data.id}`)).body.message).toBe('Cannot delete record because dependent questionbanks exist');
    expect((await api().del(`/micro_lessons/${mlId}`)).body.message).toBe('Cannot delete record because dependent assessments exist');
    await prisma.$executeRawUnsafe('DELETE FROM bx_block_assessmenttest_assessments');
    expect((await api().del(`/micro_lessons/${mlId}`)).body.message).toBe('Cannot delete record because dependent micro summaries exist');
    expect((await api().del(`/content_images/${image.body.data.id}`)).status).toBe(200);
    expect((await api().del(`/micro_lessons/${mlId}`)).status).toBe(200);
    expect(await prisma.$queryRawUnsafe('SELECT id FROM bx_block_profile_micro_summaries')).toEqual([]);
    expect((await api('sub').get('/exercises')).status).toBe(200);
    expect((await api('sub').post('/exercises', { name: 'x' })).status).toBe(403);
  });

  it('creates notifications with their channels, schedule and targeting', async () => {
    const empty = await api().post('/notifications', {});
    expect(empty.body.errors).toEqual({ base: ['At least one notification type must be selected'], targetCountry: ["Targeting settings can't be blank"] });
    const missing = await api().post('/notifications', { inapp: true, sms: true, smsSponsorMessage: true, targetCountry: ['Romania'] });
    expect(missing.body.errors).toMatchObject({
      inappSubject: ["Admin inapp notification subject can't be blank"],
      smsName: ["Admin sms notification name can't be blank"],
      smsSponsorBody: ["Admin sms notification sponsor body can't be blank"],
    });
    const created = await api().post('/notifications', {
      inapp: true, inappSubject: 'Hello', inappContent: 'Line 1\nLine <2>', inappIsButton: true,
      push: true, pushSubject: 'Ping', pushContent: 'Open the app',
      scheduleType: 'weekly', scheduleTime: '2026-12-01T09:30:00Z', recurrenceWeekday: [1, 3],
      targetCountry: ['Romania'], targetCity: ['Nowhere'], targetAccountType: ['student'],
    });
    expect(created.status).toBe(201);
    const n = created.body.data;
    expect(n).toMatchObject({
      types: 'In-App, Push', status: 'draft', scheduleText: 'Weekly on Monday, Wednesday at 09:30', recurrenceWeekday: [1, 3],
      targetingSummary: 'Countries: Romania | Cities: Nowhere | Account Types: student',
      inappSubject: 'Hello', inappContent: 'Line 1\nLine <2>', inappIsButton: true, pushSubject: 'Ping', pushContent: 'Open the app',
    });
    expect(n.targetedAccountsCount).toBeGreaterThanOrEqual(0);
    const [{ body }] = await prisma.$queryRawUnsafe<{ body: string }[]>(`SELECT body FROM action_text_rich_texts WHERE record_type = 'BxBlockNotifications::AdminInappNotification'`);
    expect(body).toBe('<div>Line 1<br>Line &lt;2&gt;</div>');

    const [{ id: kid }] = await prisma.$queryRawUnsafe<{ id: bigint }[]>(`SELECT account_id AS id FROM bx_block_profile_profiles WHERE user_name = 'kiddo'`);
    await prisma.$executeRawUnsafe(`UPDATE bx_block_profile_profiles SET city = 'Iasi', school = 'School 1', grade = '5' WHERE account_id = ${kid}`);
    const options = await api().get('/notifications/targeting-options?type=cities&country=Romania');
    expect(options.body.data).toEqual(['Iasi']);
    const updated = await api().put(`/notifications/${n.id}`, { push: false, targetCity: ['Iasi'], accountIds: [Number(kid)] });
    expect(updated.body.data).toMatchObject({ types: 'In-App', targetedAccountsCount: 1, manualAccountsCount: 1, totalAccountsCount: 1, inappSubject: 'Hello' });
    expect(updated.body.data.pushSubject).toBeUndefined();
    expect(await prisma.$queryRawUnsafe('SELECT id FROM admin_push_notifications')).toEqual([]);
    expect((await api().get('/notifications?inapp=true')).body.total).toBe(1);
    expect((await api('viewer').get(`/notifications/${n.id}`)).status).toBe(200);
    expect((await api('viewer').del(`/notifications/${n.id}`)).status).toBe(403);
    expect((await api().del(`/notifications/${n.id}`)).status).toBe(200);
    expect(await prisma.$queryRawUnsafe('SELECT id FROM action_text_rich_texts')).toEqual([]);
  });

  it('serves the analytics pages', async () => {
    const users = await api().get('/analytics/app-users?country=Romania');
    expect(users.status).toBe(200);
    expect(users.body.data).toMatchObject({ source: 'db', country: 'Romania' });
    expect(users.body.data.sections[0].title).toBe('Overview — Romania');
    expect(users.body.data.sections[0].blocks[0].items[0].label).toBe('All Users');
    const subs = await api('viewer').get('/analytics/subscriptions');
    expect(subs.body.data.sections[0].blocks[0].items.map((k: { label: string }) => k.label))
      .toEqual(['Total Amount Collected', 'Monthly Subscribers', 'Yearly Subscribers']);
    const ga4 = await api().get('/analytics/lessons?preset=last_7_days');
    expect(ga4.body.data).toMatchObject({ source: 'ga4', sections: [], range: { preset: 'last_7_days', days: 7 } });
    expect(ga4.body.data.unavailable.message).toContain('GA4_PROPERTY_ID');
    expect((await api().get('/analytics/nope')).status).toBe(400);
    expect((await api('sub').get('/analytics/app-users')).status).toBe(403);
  });

  it('applies the CanCan roles', async () => {
    expect((await api('viewer').get('/cities')).status).toBe(200);
    expect((await api('viewer').post('/cities', { name: 'Iasi', countryId })).status).toBe(403);
    expect((await api('sub').get('/cities')).status).toBe(403);
    expect((await api('sub').get('/app_users')).status).toBe(200);
    expect((await api('sub').get('/terms_and_conditions')).status).toBe(200);
  });
});
