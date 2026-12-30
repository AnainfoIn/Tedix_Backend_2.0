/**
 * End-to-end tests of the info pages (/api/v1/pages/about-us, /pages/authors-and-contributors, /pages/terms) and Contact Us (/api/v1/contact, and the
 * admin's read-only Contact Messages) against a real Postgres. Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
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

describeDb('Info pages and Contact Us (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let rate: RateLimiterService;
  let adminToken = '';
  const ids: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const forgetLimits = () => (rate as unknown as { buckets: Map<string, unknown> }).buckets.clear();
  const page = (path: string, languageId?: number) => http().get(`/api/v1/pages/${path}${languageId ? `?languageId=${languageId}` : ''}`);
  /** A translation as the admin saves it: source_hash = md5 of the Romanian original it was written for. */
  const translate = (type: string, id: number, field: string, lang: number, value: string, status: string, original: string) =>
    x(`INSERT INTO admin_content_translations (item_type, item_id, field, language_id, value, status, source_hash, created_at, updated_at)
       VALUES ('${type}', ${id}, '${field}', ${lang}, '${value}', '${status}', md5('${original}'), now(), now())
       ON CONFLICT (item_type, item_id, field, language_id) DO UPDATE SET value = EXCLUDED.value, status = EXCLUDED.status, source_hash = EXCLUDED.source_hash`);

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
    await x('CREATE UNIQUE INDEX index_accounts_on_email ON accounts (email)');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'changes', '006-app-auth-tokens', 'up.sql'), 'utf8'))) await x(s);

    const one = async (sql: string) => Number((await q<{ id: bigint }>(sql))[0].id);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', now(), now()), (2, 'Student', now(), now())`);
    for (const [key, name, code] of [['hu', 'Hungarian', 'HUN'], ['ro', 'Romanian', 'ROU'], ['de', 'German', 'DEU'], ['en', 'English', 'GBR']]) {
      ids[key] = await one(`INSERT INTO bx_block_language_options_languages (name, language_code, emoji_flag, created_at, updated_at) VALUES ('${name}', '${code}', 'x', now(), now()) RETURNING id`);
    }
    ids.RO = await one(`INSERT INTO account_block_countries (name, alpha2, alpha3, country_code, created_at, updated_at) VALUES ('Romania', 'RO', 'ROU', '40', now(), now()) RETURNING id`);
    ids.g9 = await one(`INSERT INTO categories (name, country_id, created_at, updated_at) VALUES ('9', ${ids.RO}, now(), now()) RETURNING id`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, now(), now())`);
    for (const [key, first] of [['ana', 'Ana'], ['ben', null]] as const) {
      ids[key] = await one(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, created_at, updated_at)
        VALUES ('${key}@tedix.test', '${HASH}', true, 'EmailAccount', 2, ${ids.ro}, 0, now(), now()) RETURNING id`);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, display_name, first_name, last_name, country_id, category_id, created_at, updated_at)
        VALUES (${ids[key]}, '${key}.user', '${key}.user', ${first ? `'${first}'` : 'NULL'}, ${first ? `'Pop'` : 'NULL'}, ${ids.RO}, ${ids.g9}, now(), now())`);
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    rate = app.get(RateLimiterService);
    adminToken = (await http().post('/admin/api/auth/login').send({ email: 'admin@tedix.test', password: 'secret123' })).body.data.token;
    // The admin creates its translation tables when it starts; wait for them.
    for (let i = 0; i < 50 && !(await q(`SELECT to_regclass('admin_content_translations') IS NOT NULL AS ok`))[0].ok; i++) await new Promise((r) => setTimeout(r, 100));
  }, 120_000);

  beforeEach(() => forgetLimits());

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('About Us: 404 before it is written; Romanian original, translations, old per-language pages and fallback', async () => {
    expect((await page('about-us').expect(404)).body.code).toBe('NOT_FOUND');
    const ro = '<p>Despre <a href="https://tedix.eu">Tedix</a></p><script>alert(1)</script>';
    const roId = await (async () => Number((await q(`INSERT INTO about_uses (title, content, language_id, created_at, updated_at) VALUES ('Despre noi', '${ro}', ${ids.ro}, now(), now()) RETURNING id`))[0].id))();
    // An old page of German saved in the old admin; Hungarian has none.
    await x(`INSERT INTO about_uses (title, content, language_id, created_at, updated_at) VALUES ('Über uns', '<p>Über Tedix</p>', ${ids.de}, now(), now())`);

    const base = (await page('about-us').expect(200)).body.data;
    expect(base).toMatchObject({ page: 'about_us', language: { id: ids.ro, code: 'ROU' }, requestedLanguageId: ids.ro, fallback: false });
    expect(base.content).toBe('<p>Despre <a href="https://tedix.eu" target="_blank" rel="noopener noreferrer">Tedix</a></p>');

    expect((await page('about-us', ids.de).expect(200)).body.data).toMatchObject({ language: { id: ids.de }, fallback: false, content: '<p>Über Tedix</p>' });
    expect((await page('about-us', ids.hu).expect(200)).body.data).toMatchObject({ language: { id: ids.ro }, requestedLanguageId: ids.hu, fallback: true });

    // A translation (even a machine one) is shown while it matches the current original; an outdated one is not.
    await translate('about_us', roId, 'content', ids.en, '<p>About Tedix</p>', 'auto', ro);
    expect((await page('about-us', ids.en).expect(200)).body.data).toMatchObject({ language: { id: ids.en }, fallback: false, content: '<p>About Tedix</p>' });
    await translate('about_us', roId, 'content', ids.de, '<p>Über Tedix (neu)</p>', 'edited', ro);
    expect((await page('about-us', ids.de).expect(200)).body.data.content).toBe('<p>Über Tedix (neu)</p>'); // the translation wins over the old page
    await x(`UPDATE about_uses SET content = '<p>Despre Tedix, nou</p>' WHERE id = ${roId}`);
    expect((await page('about-us', ids.en).expect(200)).body.data).toMatchObject({ language: { id: ids.ro }, fallback: true, content: '<p>Despre Tedix, nou</p>' });

    expect((await page('about-us', 999).expect(422)).body.errors.languageId).toBeDefined();
    expect((await http().get('/api/v1/pages/about-us?languageId=abc').expect(422)).body.code).toBe('VALIDATION_FAILED');
  });

  it('Terms: only the published text; legal translations only when written or checked by an admin; version changes on publish', async () => {
    expect((await page('terms').expect(404)).body.code).toBe('NOT_FOUND');
    const live = '<p>Termeni</p>';
    const id = Number((await q(`INSERT INTO bx_block_terms_and_conditions_terms_and_conditions (description, start_date, created_at, updated_at) VALUES ('${live}', now(), now(), now()) RETURNING id`))[0].id);
    const first = (await page('terms').expect(200)).body.data;
    expect(first).toMatchObject({ page: 'terms', content: live, fallback: false });
    expect(first.publishedAt).toBeTruthy();

    await translate('terms', id, 'description', ids.en, '<p>Terms</p>', 'auto', live);
    const machine = (await page('terms', ids.en).expect(200)).body.data;
    expect(machine).toMatchObject({ language: { id: ids.ro }, fallback: true }); // machine translation: not shown
    expect(machine.version).toBe(first.version); // nor counted in the version
    await translate('terms', id, 'description', ids.en, '<p>Terms</p>', 'reviewed', live);
    const en = (await page('terms', ids.en).expect(200)).body.data;
    expect(en).toMatchObject({ language: { id: ids.en }, fallback: false, content: '<p>Terms</p>' });
    expect(en.version).not.toBe(first.version);

    // An unpublished draft is never shown.
    await translate('terms_draft', id, 'description', ids.ro, '<p>Ciornă</p>', 'edited', live);
    await translate('terms_draft', id, 'description', ids.en, '<p>Draft</p>', 'reviewed', live);
    expect((await page('terms').expect(200)).body.data.content).toBe(live);
    expect((await page('terms', ids.en).expect(200)).body.data.content).toBe('<p>Terms</p>');
    // Published new Romanian text: the English one is outdated until re-translated.
    await x(`UPDATE bx_block_terms_and_conditions_terms_and_conditions SET description = '<p>Termeni noi</p>' WHERE id = ${id}`);
    expect((await page('terms', ids.en).expect(200)).body.data).toMatchObject({ fallback: true, content: '<p>Termeni noi</p>' });
  });

  it('About Us: an old page that is a copy of the Romanian text is no translation, for students and in Admin; the translation saved in Admin is shown', async () => {
    const admin = (method: 'get' | 'put', path: string) => http()[method](`/admin/api/workspace/pages/about_us${path}`).set('Authorization', `Bearer ${adminToken}`);
    await x(`DELETE FROM admin_content_translations WHERE item_type = 'about_us'`);
    await x(`UPDATE about_uses SET content = '<p>Voi fi <strong>direct</strong></p><ul><li>Unu<br></li></ul>' WHERE language_id = ${ids.ro}`);
    await x(`UPDATE about_uses SET content = '<p>Voi fi&nbsp;<strong>direct</strong></p><ul><li>Unu</li><li><br></li></ul>' WHERE language_id = ${ids.de}`); // the same words, other formatting
    expect((await page('about-us', ids.de).expect(200)).body.data).toMatchObject({ language: { id: ids.ro }, requestedLanguageId: ids.de, fallback: true });
    const inAdmin = async () => (await admin('get', '').expect(200)).body.data.translations.map((t: any) => t.languageId);
    expect(await inAdmin()).toEqual([]); // missing, so "Translate missing" includes it

    await admin('put', '/translations').send({ languageId: ids.de, content: '<p>Ich bin ganz direkt</p>' }).expect(200);
    expect((await page('about-us', ids.de).expect(200)).body.data).toMatchObject({ language: { id: ids.de }, fallback: false, content: '<p>Ich bin ganz direkt</p>' });
    expect(await inAdmin()).toEqual([ids.de]);

    // A real old page still counts as the translation.
    await x(`DELETE FROM admin_content_translations WHERE item_type = 'about_us'`);
    await x(`UPDATE about_uses SET content = '<p>Über Tedix</p>' WHERE language_id = ${ids.de}`);
    expect((await page('about-us', ids.de).expect(200)).body.data).toMatchObject({ language: { id: ids.de }, fallback: false });
    expect(await inAdmin()).toEqual([ids.de]);
  });

  it('Authors & Contributors: 404 before it is written; translations, fallback when missing or outdated', async () => {
    expect((await page('authors-and-contributors').expect(404)).body.code).toBe('NOT_FOUND');
    const ro = '<p>Autori</p><script>alert(1)</script>';
    const id = Number((await q(`INSERT INTO authors_and_contributors (content, created_at, updated_at) VALUES ('${ro}', now(), now()) RETURNING id`))[0].id);
    expect((await page('authors-and-contributors').expect(200)).body.data).toMatchObject({ page: 'authors', language: { id: ids.ro }, fallback: false, content: '<p>Autori</p>' });
    expect((await page('authors-and-contributors', ids.de).expect(200)).body.data).toMatchObject({ language: { id: ids.ro }, requestedLanguageId: ids.de, fallback: true });
    await translate('authors', id, 'content', ids.de, '<p>Autoren</p>', 'auto', ro);
    expect((await page('authors-and-contributors', ids.de).expect(200)).body.data).toMatchObject({ language: { id: ids.de }, fallback: false, content: '<p>Autoren</p>' });
    await x(`UPDATE authors_and_contributors SET content = '<p>Autori noi</p>' WHERE id = ${id}`);
    expect((await page('authors-and-contributors', ids.de).expect(200)).body.data).toMatchObject({ language: { id: ids.ro }, fallback: true, content: '<p>Autori noi</p>' });
    expect((await page('authors-and-contributors', 999).expect(422)).body.errors.languageId).toBeDefined();
  });

  it('without languageId, every page is in the app language of the signed-in account; public without a valid token', async () => {
    const [about] = await q(`SELECT id, content FROM about_uses WHERE language_id = ${ids.ro}`);
    const [authors] = await q('SELECT id, content FROM authors_and_contributors');
    const [terms] = await q('SELECT id, description FROM bx_block_terms_and_conditions_terms_and_conditions');
    for (const [lang, word] of [[ids.de, 'Deutsch'], [ids.en, 'English']] as const) {
      await translate('about_us', Number(about.id), 'content', lang, `<p>${word}</p>`, 'edited', about.content);
      await translate('authors', Number(authors.id), 'content', lang, `<p>${word}</p>`, 'edited', authors.content);
      await translate('terms', Number(terms.id), 'description', lang, `<p>${word}</p>`, 'reviewed', terms.description);
    }
    const token = (await http().post('/api/v1/auth/login').send({ email: 'ana@tedix.test', password: 'secret123' })).body.data.accessToken;
    const as = (path: string, bearer: string, languageId?: number) => page(path, languageId).set('Authorization', `Bearer ${bearer}`).expect(200);
    const language = (id: number) => http().patch('/api/v1/me').set('Authorization', `Bearer ${token}`).send({ appLanguageId: id }).expect(200);

    for (const path of ['about-us', 'authors-and-contributors', 'terms']) {
      await language(ids.de);
      const de = await as(path, token);
      expect(de.body.data).toMatchObject({ content: '<p>Deutsch</p>', language: { id: ids.de }, requestedLanguageId: ids.de, fallback: false });
      expect(de.headers['cache-control']).toBe('private, no-cache');
      expect(de.headers.vary).toContain('Authorization');
      await language(ids.en); // changed in Settings: shown at once
      expect((await as(path, token)).body.data).toMatchObject({ content: '<p>English</p>', requestedLanguageId: ids.en });
      const chosen = await as(path, token, ids.de); // a languageId that is sent wins
      expect(chosen.body.data.language.id).toBe(ids.de);
      expect(chosen.headers['cache-control']).toBe('public, max-age=300');
      await language(ids.hu); // no Hungarian text
      expect((await as(path, token)).body.data).toMatchObject({ language: { id: ids.ro }, requestedLanguageId: ids.hu, fallback: true });

      expect((await as(path, 'not-a-token')).body.data).toMatchObject({ requestedLanguageId: ids.ro, fallback: false });
      const anonymous = await page(path).expect(200);
      expect(anonymous.body.data).toMatchObject({ requestedLanguageId: ids.ro, fallback: false });
      expect(anonymous.headers['cache-control']).toBe('public, max-age=300');
    }
    // A machine translation of the Terms is not shown to the account either.
    await language(ids.de);
    await x(`UPDATE admin_content_translations SET status = 'auto' WHERE item_type = 'terms'`);
    expect((await as('terms', token)).body.data).toMatchObject({ language: { id: ids.ro }, requestedLanguageId: ids.de, fallback: true });
    // A session that ended no longer counts.
    await x(`UPDATE app_auth_tokens SET revoked_at = now() WHERE account_id = ${ids.ana}`);
    expect((await as('about-us', token)).body.data).toMatchObject({ requestedLanguageId: ids.ro });
  });

  it('Contact Us: signed in only; the reply goes to the account email; validation, duplicates and limits', async () => {
    expect((await http().post('/api/v1/contact').send({ message: 'Hello there, help' })).status).toBe(401);
    const ana = (await http().post('/api/v1/auth/login').send({ email: 'ana@tedix.test', password: 'secret123' })).body.data.accessToken;
    const send = (body: object) => http().post('/api/v1/contact').set('Authorization', `Bearer ${ana}`).send(body);

    const bad = await send({ message: 'short', name: '<b>x</b>' }).expect(422);
    expect(Object.keys(bad.body.errors).sort()).toEqual(['message', 'name']);
    const bad2 = await send({ message: '!!!!!!!!!!!!', name: '<b>x</b>' }).expect(422);
    expect(Object.keys(bad2.body.errors).sort()).toEqual(['message', 'name']);
    expect((await send({ message: 'x'.repeat(2001) }).expect(422)).body.errors.message[0]).toMatch(/too long/);

    const ok = (await send({ message: '  I finished the lesson\r\n\r\n\r\nbut got no XP.  ', email: 'someone.else@evil.test', phone: '+40712345678' }).expect(201)).body.data;
    expect(ok).toMatchObject({ replyTo: 'ana@tedix.test' });
    const [row] = await q(`SELECT account_id, name, email, phone_number, description FROM contacts WHERE id = ${ok.id}`);
    expect(row).toEqual({ account_id: BigInt(ids.ana), name: 'Ana Pop', email: 'ana@tedix.test', phone_number: null, description: 'I finished the lesson\n\nbut got no XP.' });

    const tooSoon = await send({ message: 'Another question about lessons' }).expect(429); // one a minute
    expect(tooSoon.body.retryAfterSeconds).toBeGreaterThan(50);
    expect((await send({ message: 'I finished the lesson\n\nbut got no XP.' }).expect(409)).body.code).toBe('DUPLICATE_MESSAGE');
    // Two at the same moment: the account lock lets only one through.
    await olderMessages(ids.ana, '2 minutes');
    const both = await Promise.all([send({ message: 'Parallel message number one' }), send({ message: 'Parallel message number two' })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 429]);
    for (let i = 0; i < 3; i++) {
      await olderMessages(ids.ana, '2 minutes');
      await send({ message: `Question number ${i} about my account` }).expect(201);
    }
    await olderMessages(ids.ana, '2 minutes');
    const fifth = await send({ message: 'One more question about my account' }).expect(429); // five per 24 hours
    expect(fifth.body.retryAfterSeconds).toBeGreaterThan(23 * 3600);
    // Kept in the database: clearing the server's memory counters changes nothing.
    forgetLimits();
    expect((await send({ message: 'One more question about my account' })).status).toBe(429);

    // Without a first or last name, the user name is used.
    const ben = (await http().post('/api/v1/auth/login').send({ email: 'ben@tedix.test', password: 'secret123' })).body.data.accessToken;
    const b = (await http().post('/api/v1/contact').set('Authorization', `Bearer ${ben}`).send({ message: 'Hello, I need help please' }).expect(201)).body.data;
    expect((await q(`SELECT name FROM contacts WHERE id = ${b.id}`))[0].name).toBe('ben.user');

    // Admins read them (newest first); students have no route to list, edit or delete messages.
    const list = await http().get('/admin/api/contact_messages').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(list.body.data[0]).toMatchObject({ id: b.id, email: 'ben@tedix.test' });
    expect((await http().get('/api/v1/contact').set('Authorization', `Bearer ${ana}`)).status).toBe(404);
    expect((await http().post('/admin/api/contact_messages').set('Authorization', `Bearer ${adminToken}`).send({ name: 'x' })).status).not.toBe(201);
  });

  /** Moves an account's messages back in time (instead of waiting for the one-minute limit). */
  async function olderMessages(accountId: number, by: string) {
    await x(`UPDATE contacts SET created_at = created_at - interval '${by}' WHERE account_id = ${accountId}`);
  }
});
