/**
 * End-to-end tests of the Home search (GET /curriculum/search) against a real Postgres: matching, order, country, path, pages,
 * guests, and agreement with GET /curriculum. Needs TEST_DATABASE_URL pointing at a throwaway database: the Rails tables are
 * recreated from db/rails-full-schema.sql and every db/changes/<nnn>/up.sql is applied.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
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

describeDb('Curriculum search (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const now = "(now() AT TIME ZONE 'UTC')";
  const get = (who: string, url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
  /** The answer's data; `text` is encoded, `more` is the rest of the query string. */
  const search = async (who: string, text: string, more = '') => (await get(who, `/curriculum/search?q=${encodeURIComponent(text)}${more}`).expect(200)).body.data;
  const names = (data: any) => Object.fromEntries(data.groups.map((g: any) => [g.type, g.items.map((i: any) => i.name)]));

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

    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now}), (2, 'Hungary', 'HU', 'HUN', '36', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'Romanian', 'ROU', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, position, created_at, updated_at) VALUES (1, '9', 1, 1, ${now}, ${now}), (2, '10', 1, 2, ${now}, ${now}), (3, '9', 2, 1, ${now}, ${now})`);
    // Matematică is taught in both Romanian grades; "Matrice veche" in none, so the curriculum does not show it.
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Matematică', 1, ${now}, ${now}), (2, 'Matrice veche', 1, ${now}, ${now}), (3, 'Matematika', 2, ${now}, ${now})`);
    await x('INSERT INTO categories_sub_categories (category_id, sub_category_id) VALUES (1, 1), (2, 1), (3, 3)');
    const parents = { 1: [1, 1, 1], 2: [2, 1, 1], 3: [3, 3, 2] } as Record<number, number[]>; // course: grade, subject, country
    for (const [id, name] of [[1, 'Algebră'], [2, 'Algebră'], [3, 'Algebra']] as const) {
      const [g, s, c] = parents[id];
      await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, position, created_at, updated_at) VALUES (${id}, '${name}', ${g}, ${s}, ${c}, 1, ${now}, ${now})`);
    }
    const main = async (id: number, course: number, name: string, position: number) => {
      const [g, s, c] = parents[course];
      await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, position, created_at, updated_at) VALUES (${id}, '${name}', ${course}, ${g}, ${s}, ${c}, ${position}, ${now}, ${now})`);
      await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, position, created_at, updated_at)
               VALUES (${id}, '${{ 1: '1 Mulțimea numerelor reale', 2: '1 Operații cu matrice', 3: '1 Matrix' }[id]}', ${id}, ${course}, ${g}, ${s}, ${c}, 1, ${now}, ${now})`);
    };
    await main(1, 1, '1 Mulțimi', 1);
    await main(2, 2, '1 Matrice', 1);
    await main(3, 3, '1 Matrix', 1);
    // Unit 1 (grade 9): positions are not in id order. Unit 2 (grade 10): eight lessons. Unit 3: Hungary.
    const lessons: Array<[number, number, string, number]> = [
      [1, 1, '1.2 Numere și matrice', 2], [2, 1, '1.1 Mulțimea numerelor', 1], [3, 1, '100% real_test', 3], [4, 1, 'Automate', 4],
      ...[1, 2, 3, 4, 5, 6].map((n): [number, number, string, number] => [10 + n, 2, `1.${n} Lecția ${n} de matrice`, n]),
      [17, 2, 'Matrice', 7], [18, 2, 'Matrice inversabile', 8], [30, 3, 'Matrice în Ungaria', 1],
    ];
    for (const [id, unit, name, position] of lessons) {
      const [g, s, c] = parents[unit];
      await x(`INSERT INTO bx_block_profile_lessons (id, name, position, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
               VALUES (${id}, '${name}', ${position}, ${unit}, ${unit}, ${g}, ${s}, ${unit}, ${c}, now(), now(), ${now}, ${now})`);
    }
    // Lesson 17 has an exercise; the others have none.
    await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at) VALUES (1, 'Micro zebra', 17, 2, 2, 1, 2, 2, 1, 1, ${now}, ${now})`);
    const [a] = await q(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at) VALUES ('E', 17, 1, 0, 2, 1, 2, 2, 2, 1, ${now}, ${now}) RETURNING id`);
    await x(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at) VALUES (${a.id}, '?', 's', 'h', 2, 'regular', ${now}, ${now})`);

    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    // ana: grade 9, no unit. ben: grade 9, studies unit 2 of grade 10. eva: Hungary.
    for (const [who, grade, country, unit] of [['ana', 1, 1, null], ['ben', 1, 1, 2], ['eva', 3, 2, null]] as const) {
      const [acc] = await q(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, unitid, created_at, updated_at) VALUES (${acc.id}, '${who}', ${grade}, ${country}, ${unit ? `'${unit}'` : 'NULL'}, ${now}, ${now})`);
    }
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    for (const who of ['ana', 'ben', 'eva']) {
      const r = await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!r.body.data?.accessToken) throw new Error(`login failed for ${who}: ${r.status} ${JSON.stringify(r.body)}`);
      tokens[who] = r.body.data.accessToken;
    }
    // Signing in may give a default unit: back to what the tests need.
    await x(`UPDATE bx_block_profile_profiles SET unitid = NULL WHERE user_name IN ('ana', 'eva')`);
    tokens.guest = (await http().post('/api/v1/guest/start').send({ deviceId: `dev-${randomUUID()}` })).body.data?.session.accessToken;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    delete process.env.STORAGE_SERVICE;
  });

  it('answers the levels from grade to lesson, 3 of each with the total, each with its parents', async () => {
    const data = await search('ana', 'mat');
    expect(data.query).toBe('mat');
    expect(data.groups.map((g: any) => [g.type, g.total, g.items.length, g.hasMore])).toEqual([
      ['subject', 2, 2, false], ['main', 1, 1, false], ['unit', 1, 1, false], ['lesson', 10, 3, true],
    ]);
    expect(data.total).toBe(14);
    const ten = { id: 2, name: '10' };
    const math = { id: 1, name: 'Matematică' };
    // One result per grade that teaches the subject, the student's grade first; the unused subject is not found.
    expect(data.groups[0].items).toEqual([
      { id: 1, name: 'Matematică', path: { grade: { id: 1, name: '9' }, subject: null, master: null, main: null, unit: null } },
      { id: 1, name: 'Matematică', path: { grade: ten, subject: null, master: null, main: null, unit: null } },
    ]);
    expect(data.groups[3].items[0]).toEqual({
      id: 17, name: 'Matrice', playable: true,
      path: { grade: ten, subject: math, master: { id: 2, name: 'Algebră' }, main: { id: 2, name: '1 Matrice' }, unit: { id: 2, name: '1 Operații cu matrice' } },
    });
  });

  it('orders by how well the name matches, then the grade the student is on, then the curriculum', async () => {
    const lessons = async (who: string) => (await search(who, 'matrice', '&type=lesson&perPage=50')).groups[0].items.map((i: any) => i.id);
    // The exact name, the name that starts with it, then a word of the name: grade 9 first for ana, grade 10 for ben (his unit).
    expect(await lessons('ana')).toEqual([17, 18, 1, 11, 12, 13, 14, 15, 16]);
    expect(await lessons('ben')).toEqual([17, 18, 11, 12, 13, 14, 15, 16, 1]);
    // "mat" inside a word comes last.
    expect((await search('ana', 'mat', '&type=lesson&perPage=50')).groups[0].items.at(-1)).toMatchObject({ id: 4, name: 'Automate', playable: false });
  });

  it('ignores capital letters, accents and the order of the words; every word must be there', async () => {
    for (const text of ['multimea', 'MULȚIMEA', 'mulţimea', 'numerelor  multimea', 'Mult\u0326imea']) {
      expect(names(await search('ana', text))).toEqual({ unit: ['1 Mulțimea numerelor reale'], lesson: ['1.1 Mulțimea numerelor'] });
    }
    expect(names(await search('ana', 'multimea reale'))).toEqual({ unit: ['1 Mulțimea numerelor reale'] });
    expect(names(await search('ana', 'multimea matrice'))).toEqual({});
  });

  it('takes % _ \\ and quotes as plain characters', async () => {
    expect(names(await search('ana', '0%'))).toEqual({ lesson: ['100% real_test'] });
    expect(names(await search('ana', 'l_t'))).toEqual({ lesson: ['100% real_test'] });
    for (const text of ['\\', '%%%', "' OR 1=1 --", 'a\u0000b\u0000']) expect((await get('ana', `/curriculum/search?q=${encodeURIComponent(text)}`)).status).toBe(200);
    expect((await search('ana', '\\')).groups).toEqual([]);
  });

  it('one character finds a grade; nothing found is an empty answer', async () => {
    const nine = await search('ana', '9');
    expect(nine.groups[0]).toMatchObject({ type: 'grade', total: 1, items: [{ id: 1, name: '9', path: { grade: null, unit: null } }] });
    expect(await search('ana', 'xyzt')).toEqual({ query: 'xyzt', total: 0, groups: [] });
    expect((await search('ana', 'zebra')).total).toBe(0); // micro lessons are not searched
  });

  it('pages one level, and keeps the total past the last page', async () => {
    const page = async (n: number) => (await search('ana', 'matrice', `&type=lesson&perPage=4&page=${n}`)).groups[0];
    const [one, two, three, four] = [await page(1), await page(2), await page(3), await page(4)];
    expect([one, two, three, four].map((g) => [g.items.length, g.total, g.hasMore])).toEqual([[4, 9, true], [4, 9, true], [1, 9, false], [0, 9, false]]);
    expect(new Set([...one.items, ...two.items, ...three.items].map((i: any) => i.id)).size).toBe(9);
    expect((await search('ana', 'mat', '&type=unit')).total).toBe(1);
  });

  it('only the student\'s own country, whatever the request says', async () => {
    expect(names(await search('eva', 'mat', '&countryId=1'))).toEqual({ subject: ['Matematika'], main: ['1 Matrix'], unit: ['1 Matrix'], lesson: ['Matrice în Ungaria'] });
    expect(JSON.stringify(await search('ana', 'ungaria'))).not.toContain('Ungaria');
  });

  it('agrees with GET /curriculum: the same lessons, in the same order, under the same parents', async () => {
    const tree = (await get('ana', '/curriculum?gradeId=1').expect(200)).body.data;
    const unit = tree.subjects[0].masters[0].mains[0].units[0];
    const found = (await search('ana', 'e', '&type=lesson&perPage=50')).groups[0].items.filter((i: any) => i.path.grade.id === 1);
    expect(found.map((i: any) => [i.id, i.playable])).toEqual(unit.lessons.map((l: any) => [l.id, l.playable]));
    expect(found[0].path.unit).toEqual({ id: unit.id, name: unit.name });
  });

  it('changes nothing: no default unit is assigned by searching', async () => {
    await x(`UPDATE bx_block_profile_profiles SET unitid = NULL WHERE user_name = 'ana'`);
    await search('ana', 'mat');
    expect(await q(`SELECT unitid FROM bx_block_profile_profiles WHERE user_name = 'ana'`)).toEqual([{ unitid: null }]);
  });

  it('guests can search; without a token 401; a wrong query 422', async () => {
    expect((await search('guest', 'mat')).total).toBe(14);
    await http().get('/api/v1/curriculum/search?q=mat').expect(401);
    expect((await get('ana', '/curriculum/search').expect(422)).body.errors).toEqual({ q: ['Enter what to search for'] });
    expect((await get('ana', '/curriculum/search?q=a&type=micro_lesson').expect(422)).body.errors.type).toBeDefined();
  });
});
