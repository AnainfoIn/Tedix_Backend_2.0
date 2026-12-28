/**
 * End-to-end tests of the Guest Flow (/api/v1/guest, the guest guard, sign-up and login with `guestToken`, the cleanup)
 * against a real Postgres. Google is replaced by a local RSA key, as in google-login.e2e-spec.ts. Needs TEST_DATABASE_URL
 * pointing at a throwaway database: the Rails tables are recreated from db/rails-full-schema.sql and every
 * db/changes/<nnn>/up.sql is applied (019 included).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { generateKeyPairSync, randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import * as jwt from 'jsonwebtoken';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GoogleKeysService } from '../src/app-api/auth/google-id-token.service';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { GuestAccountsRepository } from '../src/app-api/guest/guest-accounts.repository';
import { GUEST_OWNED_TABLES, GuestCleanupService } from '../src/app-api/guest/guest-cleanup.service';
import { EXERCISE_TYPES } from '../src/app-api/lesson/exercise-content';
import { GuestDefaultsService } from '../src/app-api/guest/guest-defaults.service';
import { MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
/** bcrypt of "secret123". */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';
const CLIENT_ID = '123456789012-tedixtestwebclient.apps.googleusercontent.com';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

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

function googleToken(sub: string, email: string) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    { iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub, email, email_verified: true, given_name: 'Ioana', family_name: 'Marin', iat: now, exp: now + 3600 },
    privateKey,
    { algorithm: 'RS256', keyid: 'test-key' },
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const subOf = (accessToken: string) => BigInt((jwt.decode(accessToken) as { sub: string }).sub);
jest.setTimeout(60_000);

interface Guest {
  id: bigint;
  deviceId: string;
  access: string;
  refresh: string;
  data: any;
}

describeDb('Guest Flow (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mail: MailService;
  let rate: RateLimiterService;
  let cleanup: GuestCleanupService;
  let defaults: GuestDefaultsService;
  let adminToken = '';
  let lateLink = '';
  const ex: Record<number, number[]> = {};
  const accountIds: Record<string, bigint> = {};
  const x = (sql: string, ...v: unknown[]) => prisma.$executeRawUnsafe(sql, ...v);
  const q = <T = any>(sql: string, ...v: unknown[]) => prisma.$queryRawUnsafe<T[]>(sql, ...v);
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  });
  const now = "(now() AT TIME ZONE 'UTC')";
  const profile = { countryId: 1, gradeId: 1 };
  const forgetLimits = () => (rate as unknown as { buckets: Map<string, unknown> }).buckets.clear();
  const newDevice = () => `dev-${randomUUID()}`;

  async function newGuest(deviceId = newDevice()): Promise<Guest> {
    const r = await http().post('/api/v1/guest/start').send({ deviceId });
    expect([r.status, r.body.code, r.body.message]).toEqual([200, undefined, undefined]);
    const d = r.body.data;
    return { id: subOf(d.session.accessToken), deviceId, access: d.session.accessToken, refresh: d.session.refreshToken, data: d };
  }
  const guestRow = async (id: bigint) => (await q('SELECT * FROM app_guest_accounts WHERE account_id = $1', id))[0];
  const accountExists = async (id: bigint) => (await q('SELECT 1 FROM accounts WHERE id = $1', id)).length === 1;
  const totalXp = async (id: bigint) => Number((await q('SELECT total_xp FROM accounts WHERE id = $1', id))[0]?.total_xp ?? 0);
  /** Moves the guest's clock back: its 3 minutes, its deadline and its verification links `seconds` earlier. */
  const shift = async (id: bigint, seconds: number) => {
    await x(
      `UPDATE app_guest_accounts SET window_started_at = window_started_at - make_interval(secs => $2), window_ends_at = window_ends_at - make_interval(secs => $2),
         delete_after = delete_after - make_interval(secs => $2) WHERE account_id = $1`,
      id,
      seconds,
    );
    await x(`UPDATE app_auth_tokens SET expires_at = expires_at - make_interval(secs => $2) WHERE account_id = $1 AND purpose = 'email_verification'`, id, seconds);
  };
  /** Past the deadline and the cleanup margin. */
  const overdue = (id: bigint) => x(`UPDATE app_guest_accounts SET delete_after = now() - interval '200 seconds' WHERE account_id = $1`, id);
  const linkFor = (email: string) => [...mail.sent].reverse().find((m) => m.to === email)!.text.match(/token=([^\s&]+)/)![1];
  async function emailSignup(email: string, userName: string, guestToken?: string) {
    const start = await http().post('/api/v1/signup/start').send({ email, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' });
    expect([start.status, start.body.code]).toEqual([200, undefined]);
    const done = await http()
      .post('/api/v1/signup/complete')
      .send({ signupToken: start.body.data.signupToken, userName, ...profile, ...(guestToken ? { guestToken } : {}) });
    expect([done.status, done.body.code, done.body.message]).toEqual([201, undefined, undefined]);
    return { body: done.body.data, link: linkFor(email) };
  }
  /** Answers the current question of a Puzzle Mix / Training Arena run ("Yes" is right). */
  async function answer(token: string, base: string, view: any) {
    const { sessionId, nextExerciseId, nextPosition } = view.session;
    const item = view.exercises.find((e: any) => e.position === nextPosition) ?? view.exercises.find((e: any) => e.exerciseId === nextExerciseId);
    const key = item.content.options.find((o: any) => o.text === 'Yes').key;
    return as(token).post(`${base}/${sessionId}/exercises/${nextExerciseId}/answer`, { requestId: randomUUID(), answer: { optionKeys: [key] } });
  }
  /**
   * A live weekly challenge of grade 1 with three exercises of lesson 1, written straight to the table: the admin API now
   * makes one-AHA-exercise challenges for the upcoming week only, and the app plays both shapes the same way.
   */
  async function liveChallenge(title: string) {
    const [{ id }] = await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
      VALUES ('${title}', 1, 1, 1, 1, 1, 2, 1, ${now} - interval '1 minute', ${now} + interval '3 days', 1, ARRAY[${ex[1].slice(0, 3).join(', ')}]::bigint[], ${now}, ${now}) RETURNING id`);
    return Number(id);
  }
  /** Every row a guest owns, by table (only tables with rows; tables of db changes not applied yet are skipped). */
  async function rowsOf(id: bigint) {
    const out: Record<string, number> = {};
    for (const t of GUEST_OWNED_TABLES) {
      if (!(await q<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', t.table))[0].ok) continue;
      const [{ n }] = await q<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM ${t.from} WHERE ${t.owner} = ANY($1::bigint[])${t.also ? ` OR (${t.also})` : ''}`,
        [id],
      );
      if (n) out[t.table] = n;
    }
    return out;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    await x('CREATE UNIQUE INDEX IF NOT EXISTS index_accounts_on_email ON accounts (email)');

    // Romania grade "9", Matematica, course Algebra; chapter "1 Multimi": unit 1 "2 Propozitii", unit 2 "1 Multimea numerelor
    // reale" (the guest's unit: first in curriculum order, not first by id). Lessons 1, 2 in unit 2 and 3 in unit 1, each with
    // 10 exercises for lessons and challenges (category both).
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now}), (2, 'Hungary', 'HU', 'HUN', '36', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'Romanian', 'ROU', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, '9', 1, ${now}, ${now}), (2, '9', 2, ${now}, ${now})`);
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Matematica', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Algebra', 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, '1 Multimi', 1, 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at)
             VALUES (1, '2 Propozitii', 1, 1, 1, 1, 1, ${now}, ${now}), (2, '1 Multimea numerelor reale', 1, 1, 1, 1, 1, ${now}, ${now})`);
    for (const [lesson, unit] of [[1, 2], [2, 2], [3, 1]]) {
      await x(`INSERT INTO bx_block_profile_lessons (id, name, position, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
               VALUES (${lesson}, 'Lesson ${lesson}', ${lesson}, ${unit}, 1, 1, 1, 1, 1, now(), now(), ${now}, ${now})`);
      await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
               VALUES (${lesson}, 'Micro ${lesson}', ${lesson}, 1, 1, 1, 1, ${unit}, 1, 1, ${now}, ${now})`);
      ex[lesson] = [];
      for (let i = 1; i <= 10; i++) {
        const [a] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
          VALUES ('L${lesson}E${i}', ${lesson}, ${lesson}, 2, 1, 1, 1, 1, ${unit}, 1, ${now}, ${now}) RETURNING id`);
        ex[lesson].push(Number(a.id));
        const [qb] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
          VALUES (${a.id}, 'L${lesson}E${i}?', 'Yes it is', 'Think', 2, 'regular', ${now}, ${now}) RETURNING id`);
        const [g] = await q<{ id: bigint }>(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${now}, ${now}) RETURNING id`);
        await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
                 VALUES (${g.id}, 'Yes', true, 1, ${now}, ${now}), (${g.id}, 'No', false, 2, ${now}, ${now})`);
      }
    }
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      (0, 'competition_question_correct_first_attempt', 'Correct', 10, ${now}, ${now}), (0, 'competition_question_correct_after_retry', 'Correct after retry', 5, ${now}, ${now})`);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 0, true, ${now}, ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Speed', 1, ${now}, ${now})`);
    await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (1, 1, 'Bolt', 'Quick', 'Bolt never stops', ${now}, ${now})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${now}, ${now})`);
    for (const who of ['ana', 'ben']) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 120, ${now}, ${now}) RETURNING id`);
      accountIds[who] = a.id;
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GoogleKeysService)
      .useValue({ key: async (kid: string) => (kid === 'test-key' ? publicKey : null) })
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    mail = app.get(MailService);
    rate = app.get(RateLimiterService);
    cleanup = app.get(GuestCleanupService);
    defaults = app.get(GuestDefaultsService);
    adminToken = (await http().post('/admin/api/auth/login').send({ email: 'admin@tedix.test', password: 'secret123' })).body.data.token;
  }, 180_000);

  beforeEach(() => forgetLimits());
  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // ------------------------------------------------------------------ the guest, its 3 minutes and its access

  it('starts a guest with the default content (Romania, grade 9, Algebra, first unit in curriculum order)', async () => {
    const g = await newGuest();
    expect(g.data).toMatchObject({
      created: true,
      guest: { state: 'not_started', windowSeconds: 180, remainingSeconds: 180, windowStartedAt: null, graceSecondsLeft: null, totalXp: 0, openActivities: [] },
      content: { country: { id: 1, name: 'Romania' }, grade: { id: 1, name: '9' }, unit: { id: 2, name: '1 Multimea numerelor reale' }, match: 'preferred' },
    });
    const [a] = await q(
      `SELECT a.email, a.activated, a.type, a.password_source, p.user_name, p.country_id::int, p.category_id::int
       FROM accounts a JOIN bx_block_profile_profiles p ON p.account_id = a.id WHERE a.id = $1`,
      g.id,
    );
    expect(a).toMatchObject({ activated: false, type: 'EmailAccount', password_source: 'guest', country_id: 1, category_id: 1 });
    expect(a.email).toMatch(/^guest-[0-9a-f]{32}@guest\.invalid$/);
    expect(a.user_name).toMatch(/^guest[0-9a-f]{8}/);
    // No main-leaderboard row, no email to the .invalid address; 30 minutes to live while the 3 minutes have not started.
    expect(await q('SELECT 1 FROM bx_block_educational_gamification_main_leaderboards WHERE account_id = $1', g.id)).toEqual([]);
    expect(mail.sent.some((m) => m.to.endsWith('@guest.invalid'))).toBe(false);
    const row = await guestRow(g.id);
    expect(Math.round((row.delete_after.getTime() - row.created_at.getTime()) / 60_000)).toBe(30);
    // Sign-up never takes the reserved domain.
    const start = await http().post('/api/v1/signup/start').send({ email: 'x@guest.invalid', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' });
    expect(start.status).toBe(422);
  });

  it('GET /me and /me/unit work for a guest (isGuest, its unit), never start the 3 minutes; changing the unit needs an account', async () => {
    const g = await newGuest();
    const me = await as(g.access).get('/me');
    expect([me.status, me.body.data?.isGuest, me.body.data?.grade?.id]).toEqual([200, true, 1]);
    expect(me.headers['x-guest-remaining-seconds']).toBe('180');
    const unit = await as(g.access).get('/me/unit');
    expect([unit.status, unit.body.data?.unit?.id]).toEqual([200, 2]);
    expect((await guestRow(g.id)).window_started_at).toBeNull();
    expect((await http().put('/api/v1/me/unit').set('Authorization', `Bearer ${g.access}`).send({ unitId: 2 })).body.code).toBe('ACCOUNT_REQUIRED');
  });

  it('the Collection needs an account: reading, claiming and activating', async () => {
    const g = await newGuest();
    for (const r of [await as(g.access).get('/collection'), await as(g.access).post('/shields/1/claim'), await as(g.access).post('/shields/1/activate')]) {
      expect([r.status, r.body.code]).toEqual([403, 'ACCOUNT_REQUIRED']);
    }
    expect((await guestRow(g.id)).window_started_at).toBeNull();
  });

  it('AHA: 50 XP once; the 3 minutes start once, on the server clock; other sections need an account', async () => {
    const g = await newGuest();
    expect((await as(g.access).post('/guest/aha-completed')).body.data).toEqual({ credited: true, alreadyCredited: false, xpAwarded: 50, totalXp: 50 });
    expect((await as(g.access).post('/guest/aha-completed')).body.data).toEqual({ credited: false, alreadyCredited: true, xpAwarded: 0, totalXp: 50 });
    expect(await q(`SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points WHERE account_id = $1`, g.id)).toEqual([{ n: 1 }]);
    // A registered account gets no AHA XP and no guest state.
    const ana = (await http().post('/api/v1/auth/login').send({ email: 'ana@tedix.test', password: 'secret123' })).body.data.accessToken;
    expect((await as(ana).post('/guest/aha-completed')).body.code).toBe('GUEST_ONLY');
    expect((await as(ana).get('/guest/me')).body.code).toBe('GUEST_ONLY');

    const first = (await as(g.access).post('/guest/timer/start')).body.data;
    expect(first.state).toBe('active');
    expect(first.remainingSeconds).toBeGreaterThan(175);
    await sleep(1100);
    const again = (await as(g.access).post('/guest/timer/start')).body.data;
    expect(again.windowEndsAt).toBe(first.windowEndsAt);
    const row = await guestRow(g.id);
    expect(Math.round((row.delete_after.getTime() - row.window_ends_at.getTime()) / 60_000)).toBe(20);

    const blocked = await as(g.access).get('/auth/me');
    expect([blocked.status, blocked.body.code]).toEqual([403, 'ACCOUNT_REQUIRED']);
    const list = await as(g.access).get('/training-arena/units?mainId=1');
    expect(list.status).toBe(200);
    expect(Number(list.headers['x-guest-remaining-seconds'])).toBeGreaterThan(170);
  });

  it('AHA exercise: any of Romania marked AHA, another one each time, graded here, 50 XP once; none: the fallback', async () => {
    const aha = (g: Guest) => as(g.access).post('/guest/aha');
    const g = await newGuest();
    const none = await aha(g);
    expect([none.status, none.body.data]).toEqual([200, { source: 'fallback' }]);

    // Another grade of Romania and another country.
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (30, '5', 1, ${now}, ${now})`);
    const add = async (name: string, o: { grade?: number; lesson?: number; country?: number; type?: number; right?: boolean } = {}) => {
      const [a] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_assessments (name, is_aha, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
        VALUES ('${name}', true, ${o.lesson ?? 1}, ${o.lesson ?? 1}, 0, ${o.grade ?? 1}, 1, 1, 1, 1, ${o.country ?? 1}, ${now}, ${now}) RETURNING id`);
      const [qb] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
        VALUES (${a.id}, '${name}?', 'Yes it is', 'Think of ${name}', ${o.type ?? 2}, 'regular', ${now}, ${now}) RETURNING id`);
      const [grp] = await q<{ id: bigint }>(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${now}, ${now}) RETURNING id`);
      await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
               VALUES (${grp.id}, 'Yes', ${o.right ?? true}, 1, ${now}, ${now}), (${grp.id}, 'No', false, 2, ${now}, ${now})`);
      return Number(a.id);
    };
    const MEMORY = Number(Object.entries(EXERCISE_TYPES).find(([, t]) => t.kind === 'memory')![0]);
    const good = [await add('A1'), await add('A2', { lesson: 3 }), await add('A3', { grade: 30 })];
    const others = [await add('Hungary', { country: 2 }), await add('Memory', { type: MEMORY }), await add('No answer', { right: false })];
    // One of a Weekly Challenge counts too.
    await x(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
             VALUES ('With A1', 1, 1, 1, 1, 1, 2, 1, ${now} + interval '7 days', ${now} + interval '14 days', 1, ARRAY[${good[0]}]::bigint[], ${now}, ${now})`);

    // Each one once, then the round starts again; a new Explore on the same device goes on with it.
    const given: number[] = [];
    let last: any;
    for (let i = 0; i < 3; i++) given.push((last = (await aha(g)).body.data).exercise.exerciseId);
    expect([...given].sort((a, b) => a - b)).toEqual(good);
    expect(last).toMatchObject({ source: 'exercise', mode: 'regular', gradable: true, attemptToken: expect.any(String) });
    expect(JSON.stringify(last)).not.toMatch(/Yes it is|Think of|isCorrect/);
    await as(g.access).post('/guest/discard', { guestToken: g.refresh });
    const h = await newGuest(g.deviceId);
    expect((await aha(h)).body.data.exercise.exerciseId).toBe(given[0]);

    // The hint, wrong (no XP, as often as needed), right: 50 XP once, also with another exercise.
    const solve = async (guest: Guest, text: string, served: any) => {
      const key = served.exercise.options.find((o: any) => o.text === text).key;
      return as(guest.access).post('/guest/aha/answer', { attemptToken: served.attemptToken, answer: { optionKeys: [key] } });
    };
    const one = (await aha(h)).body.data;
    expect((await as(h.access).post('/guest/aha/hint', { attemptToken: one.attemptToken })).body.data).toEqual({ hint: expect.stringMatching(/^Think of A/) });
    for (let i = 0; i < 2; i++) {
      const wrong = (await solve(h, 'No', one)).body.data;
      expect(wrong).toMatchObject({ result: 'wrong', xp: null });
      expect(wrong).not.toHaveProperty('correctAnswer');
    }
    expect(await totalXp(h.id)).toBe(0);
    expect((await solve(h, 'Yes', one)).body.data).toMatchObject({ result: 'correct', correctAnswer: expect.anything(), xp: { credited: true, alreadyCredited: false, xpAwarded: 50, totalXp: 50 } });
    expect((await solve(h, 'Yes', one)).body.data.xp).toMatchObject({ credited: false, alreadyCredited: true, xpAwarded: 0, totalXp: 50 });
    const two = (await aha(h)).body.data;
    const both = await Promise.all([solve(h, 'Yes', two), as(h.access).post('/guest/aha-completed')]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await totalXp(h.id)).toBe(50);
    // The 3 minutes have not started.
    expect((await guestRow(h.id)).window_started_at).toBeNull();

    // Only for this guest, only from here; not for registered students. The old Challenge and AHA calls are gone.
    const k = await newGuest();
    expect((await solve(k, 'Yes', two)).body.code).toBe('ATTEMPT_INVALID');
    const ana = (await http().post('/api/v1/auth/login').send({ email: 'ana@tedix.test', password: 'secret123' })).body.data.accessToken;
    expect((await as(ana).post('/guest/aha')).body.code).toBe('GUEST_ONLY');
    expect((await as(ana).post('/guest/aha/answer', { attemptToken: two.attemptToken, answer: { optionKeys: ['x'] } })).body.code).toBe('GUEST_ONLY');
    expect((await as(ana).get('/aha')).status).toBe(404);
    for (const url of ['/challenges', '/exercise-attempts/answer', '/exercise-attempts/hint', '/exercise-attempts/solution']) expect((await as(ana).post(url, { attemptToken: two.attemptToken })).status).toBe(404);
    expect((await http().post('/api/v1/guest/aha')).status).toBe(401);

    // Without the good ones, nothing else is taken.
    await x(`UPDATE bx_block_assessmenttest_assessments SET is_aha = false WHERE id = ANY($1::bigint[])`, good);
    expect((await aha(k)).body.data).toEqual({ source: 'fallback' });
    await x(`DELETE FROM weekly_challenges WHERE title = 'With A1'`);
    await x(`UPDATE bx_block_assessmenttest_assessments SET is_aha = false, category_type = 0 WHERE id = ANY($1::bigint[])`, others);
    for (const t of [...good, ...others]) {
      await x(`DELETE FROM bx_block_assessmenttest_answer_options WHERE answer_option_group_id IN (SELECT g.id FROM answer_option_groups g JOIN bx_block_assessmenttest_questionbanks b ON b.id = g.questionbank_id WHERE b.assessment_id = ${t})`);
      await x(`DELETE FROM answer_option_groups WHERE questionbank_id IN (SELECT id FROM bx_block_assessmenttest_questionbanks WHERE assessment_id = ${t})`);
      await x(`DELETE FROM bx_block_assessmenttest_questionbanks WHERE assessment_id = ${t}`);
      await x(`DELETE FROM bx_block_assessmenttest_assessments WHERE id = ${t}`);
    }
  });

  it('the first learning action starts the 3 minutes; after them: reads and pause only, 5 s of grace for an answer, never a start', async () => {
    const g = await newGuest();
    const mix = await as(g.access).post('/puzzle-mix/1/sessions');
    expect([mix.status, mix.body.code]).toEqual([201, undefined]);
    expect((await guestRow(g.id)).window_started_at).not.toBeNull();
    let view = mix.body.data;
    view = { ...view, session: (await answer(g.access, '/puzzle-mix-sessions', view)).body.data.session };

    await shift(g.id, 182); // 2 s past the end: an answer on its way is taken
    const late = await answer(g.access, '/puzzle-mix-sessions', view);
    expect([late.status, late.headers['x-guest-remaining-seconds']]).toEqual([200, '0']);
    await shift(g.id, 10);
    const ended = await answer(g.access, '/puzzle-mix-sessions', { ...view, session: late.body.data.session });
    expect([ended.status, ended.body.code]).toEqual([403, 'GUEST_WINDOW_ENDED']);
    expect((await as(g.access).post('/training-arena/2/sessions')).body.code).toBe('GUEST_WINDOW_ENDED');
    expect((await as(g.access).get(`/puzzle-mix-sessions/${view.session.sessionId}`)).status).toBe(200);
    expect((await as(g.access).post(`/puzzle-mix-sessions/${view.session.sessionId}/pause`)).status).toBeLessThan(300);
    const me = (await as(g.access).get('/guest/me')).body.data;
    expect(me).toMatchObject({ state: 'ended', remainingSeconds: 0, openActivities: [{ flow: 'puzzle_mix', sessionId: view.session.sessionId, targetId: 1 }] });
    expect(me.graceSecondsLeft).toBeGreaterThan(1000);
    expect(me.graceSecondsLeft).toBeLessThanOrEqual(1200);
  });

  it('registration by email: the SAME account, XP and activities kept; the open activity resumes after the link', async () => {
    const g = await newGuest();
    await as(g.access).post('/guest/aha-completed');
    const arena = (await as(g.access).post('/training-arena/2/sessions')).body.data;
    expect((await answer(g.access, '/training-arena-sessions', arena)).status).toBe(200);
    const xp = await totalXp(g.id);
    expect(xp).toBeGreaterThan(50);

    const { body, link } = await emailSignup('maria.guest@gmail.com', 'maria.g', g.refresh);
    expect(body.guestProgressKept).toBe(true);
    const [a] = await q('SELECT id, activated FROM accounts WHERE email = $1', 'maria.guest@gmail.com');
    expect([a.id, a.activated]).toEqual([g.id, false]);
    // Waiting for the link: no longer usable as a guest.
    expect((await as(g.access).get('/guest/me')).status).toBe(401);
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: g.refresh })).status).toBe(401);

    const session = (await http().post('/api/v1/signup/verify-email').send({ token: link }).expect(200)).body.data;
    expect(session.user).toMatchObject({ email: 'maria.guest@gmail.com', userName: 'maria.g' });
    expect(await guestRow(g.id)).toMatchObject({ conversion: 'email', delete_after: null, device_id_hash: null });
    expect(await totalXp(g.id)).toBe(xp);
    expect(await q('SELECT 1 FROM bx_block_educational_gamification_main_leaderboards WHERE account_id = $1', g.id)).toHaveLength(1);
    // A real account now: every section, and the arena run continues (same session).
    expect((await as(session.accessToken).get('/auth/me')).status).toBe(200);
    const resumed = await as(session.accessToken).post('/training-arena/2/sessions');
    expect([resumed.body.data.session.sessionId, resumed.body.data.session.resumed]).toEqual([arena.session.sessionId, true]);
    expect(resumed.headers['x-guest-remaining-seconds']).toBeUndefined();
  });

  it('start over: discard deletes the guest now; an expired guest lets go of its device', async () => {
    const g = await newGuest();
    expect((await http().post('/api/v1/guest/discard').send({ guestToken: g.refresh })).body.data).toEqual({ discarded: true, deletedNow: true });
    expect(await accountExists(g.id)).toBe(false);
    expect((await http().post('/api/v1/guest/discard').send({ guestToken: g.refresh })).body.data).toEqual({ discarded: false });

    const old = await newGuest();
    await x(`UPDATE app_guest_accounts SET delete_after = now() - interval '1 second' WHERE account_id = $1`, old.id);
    const fresh = await newGuest(old.deviceId);
    expect([fresh.data.created, fresh.id === old.id]).toEqual([true, false]);
  });

  it('after registering, every open activity resumes with 60 s of the time away at most; the arenas need an account until then', async () => {
    const g = await newGuest();
    // The Periodic and Special Arena are not part of the guest flow.
    for (const url of ['/periodic-arena/campaigns', '/special-arena/campaigns']) {
      const r = await as(g.access).get(url);
      expect([url, r.status, r.body.code]).toEqual([url, 403, 'ACCOUNT_REQUIRED']);
    }
    const lesson = (await as(g.access).post('/lessons/1/sessions')).body.data;
    const mix = (await as(g.access).post('/puzzle-mix/1/sessions')).body.data;
    expect((await answer(g.access, '/puzzle-mix-sessions', mix)).status).toBe(200);
    const arena = (await as(g.access).post('/training-arena/2/sessions')).body.data;
    expect((await answer(g.access, '/training-arena-sessions', arena)).status).toBe(200);
    const wcId = await liveChallenge('Resume week');
    const wc = (await as(g.access).post(`/weekly-challenges/${wcId}/sessions`)).body.data;
    const flows = [
      { name: 'lesson', sessions: 'lesson_sessions', items: 'lesson_session_items', fk: 'lesson_session_id', id: lesson.session.sessionId, start: '/lessons/1/sessions' },
      { name: 'puzzle_mix', sessions: 'puzzle_mix_sessions', items: 'puzzle_mix_session_items', fk: 'puzzle_mix_session_id', id: mix.session.sessionId, start: '/puzzle-mix/1/sessions' },
      { name: 'training_arena', sessions: 'arena_sessions', items: 'arena_session_items', fk: 'arena_session_id', id: arena.session.sessionId, start: '/training-arena/2/sessions' },
      { name: 'weekly_challenge', sessions: 'weekly_challenge_sessions', items: 'weekly_challenge_session_items', fk: 'weekly_challenge_session_id', id: wc.session.sessionId, start: `/weekly-challenges/${wcId}/sessions` },
    ];
    const spent = async (f: (typeof flows)[number]) =>
      Number((await q(`SELECT COALESCE(SUM(time_spent_seconds), 0)::int AS s FROM ${f.items} WHERE ${f.fk} = $1`, f.id))[0].s);
    // Signing up and opening the link took 10 minutes; the app never sent a pause (it was on the sign-up screen).
    const { link } = await emailSignup('resume.one@gmail.com', 'resume.one', g.refresh);
    const before: Record<string, number> = {};
    for (const f of flows) {
      await x(`UPDATE ${f.sessions} SET last_activity_at = last_activity_at - interval '600 seconds' WHERE id = $1`, f.id);
      before[f.name] = await spent(f);
    }
    const session = (await http().post('/api/v1/signup/verify-email').send({ token: link }).expect(200)).body.data;
    for (const f of flows) {
      const r = await as(session.accessToken).post(f.start);
      expect([f.name, r.status, r.body.data.session.sessionId, r.body.data.session.resumed]).toEqual([f.name, 200, f.id, true]);
      const added = (await spent(f)) - before[f.name];
      // Lesson: the 60 s go to the next exercise when one is on screen (theory is not timed); the timed flows always get them.
      if (f.name === 'lesson') expect([f.name, added >= 0 && added <= 60]).toEqual([f.name, true]);
      else expect([f.name, added]).toEqual([f.name, 60]);
    }
    // The arenas work now: not ACCOUNT_REQUIRED.
    expect((await as(session.accessToken).get('/periodic-arena/campaigns')).body.code).not.toBe('ACCOUNT_REQUIRED');
  });

  // ------------------------------------------------------------------ the 19 approved cases

  it('1. login with guestToken: signed in, the guest deleted, the account unchanged', async () => {
    const g = await newGuest();
    await as(g.access).post('/guest/aha-completed');
    const before = await q('SELECT total_xp, email FROM accounts WHERE id = $1', accountIds.ana);
    const r = await http().post('/api/v1/auth/login').send({ email: 'ana@tedix.test', password: 'secret123', guestToken: g.refresh });
    expect(r.status).toBe(200);
    expect(await accountExists(g.id)).toBe(false);
    expect(await q('SELECT total_xp, email FROM accounts WHERE id = $1', accountIds.ana)).toEqual(before);
    expect(await q(`SELECT 1 FROM bx_block_educational_gamification_accounts_event_points WHERE account_id = $1`, accountIds.ana)).toEqual([]);
  });

  it('2. the guest delete fails: the login still succeeds, the guest is retired, then deleted by the cleanup', async () => {
    const g = await newGuest();
    jest.spyOn(cleanup as any, 'deleteBatch').mockRejectedValueOnce(new Error('test: database unavailable'));
    const r = await http().post('/api/v1/auth/login').send({ email: 'ana@tedix.test', password: 'secret123', guestToken: g.refresh });
    expect(r.status).toBe(200);
    expect(await accountExists(g.id)).toBe(true);
    const row = await guestRow(g.id);
    expect([row.delete_after.getTime() <= Date.now() + 1000, row.device_id_hash, row.cleanup_blocked_at]).toEqual([true, null, null]);
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: g.refresh })).status).toBe(401);
    expect((await as(g.access).get('/guest/me')).status).toBe(401);
    await overdue(g.id);
    expect((await cleanup.run()).deleted).toContain(g.id);
    expect(await accountExists(g.id)).toBe(false);
  });

  it('3. invalid, expired and own tokens are ignored by login', async () => {
    const expired = await newGuest();
    await x(`UPDATE app_guest_accounts SET delete_after = now() - interval '1 second' WHERE account_id = $1`, expired.id);
    const ben = (await http().post('/api/v1/auth/login').send({ email: 'ben@tedix.test', password: 'secret123' })).body.data;
    for (const [name, guestToken] of [['bad', 'rt_not-a-token'], ['garbage', 'garbage'], ['expired', expired.refresh], ['own', ben.refreshToken]]) {
      const r = await http().post('/api/v1/auth/login').send({ email: 'ben@tedix.test', password: 'secret123', guestToken });
      expect([name, r.status]).toEqual([name, 200]);
    }
    expect(await accountExists(expired.id)).toBe(true); // left to the cleanup
    expect(await accountExists(accountIds.ben)).toBe(true);
    expect((await as(ben.accessToken).get('/auth/me')).status).toBe(200);
  });

  it('4. Google with an existing account: 409 ACCOUNT_ALREADY_EXISTS (nothing changes), then loginExisting signs in and deletes the guest', async () => {
    const first = (await http().post('/api/v1/auth/google').send({ idToken: googleToken('g-ioana', 'ioana.m@gmail.com') }).expect(200)).body.data;
    const done = await http().post('/api/v1/signup/google/complete').send({ signupToken: first.signupToken, userName: 'ioana.m', ...profile }).expect(201);
    const ioana = subOf(done.body.data.accessToken);

    const g = await newGuest();
    const refused = await http().post('/api/v1/auth/google').send({ idToken: googleToken('g-ioana', 'ioana.m@gmail.com'), guestToken: g.refresh });
    expect([refused.status, refused.body.code]).toEqual([409, 'ACCOUNT_ALREADY_EXISTS']);
    expect((await as(g.access).get('/guest/me')).status).toBe(200);
    const signedIn = await http()
      .post('/api/v1/auth/google')
      .send({ idToken: googleToken('g-ioana', 'ioana.m@gmail.com'), guestToken: g.refresh, loginExisting: true });
    expect([signedIn.status, signedIn.body.data?.status]).toEqual([200, 'signed_in']);
    expect(subOf(signedIn.body.data.session.accessToken)).toBe(ioana);
    expect(await accountExists(g.id)).toBe(false);
  });

  it('5. a link opened 1 s before the deadline while the cleanup runs: verified', async () => {
    const g = await newGuest();
    await as(g.access).post('/guest/timer/start');
    const { link } = await emailSignup('edge.one@gmail.com', 'edge.one', g.refresh);
    await x(`UPDATE app_guest_accounts SET delete_after = now() + interval '1 second' WHERE account_id = $1`, g.id);
    await x(`UPDATE app_auth_tokens SET expires_at = now() + interval '1 second' WHERE account_id = $1 AND purpose = 'email_verification'`, g.id);
    const [verified, run] = await Promise.all([http().post('/api/v1/signup/verify-email').send({ token: link }), cleanup.run()]);
    expect([verified.status, verified.body.code]).toEqual([200, undefined]);
    expect(run.deleted).not.toContain(g.id);
    await sleep(1200);
    expect((await cleanup.run()).deleted).not.toContain(g.id);
    expect(await q('SELECT activated FROM accounts WHERE id = $1', g.id)).toEqual([{ activated: true }]);
    expect((await guestRow(g.id)).conversion).toBe('email');
  });

  it('6. the cleanup skips a guest whose verification holds its lock', async () => {
    const g = await newGuest();
    await emailSignup('locked.one@gmail.com', 'locked.one', g.refresh);
    await overdue(g.id);
    const locker = new PrismaClient({ datasourceUrl: DB });
    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const held = locker.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe('SELECT 1 FROM app_guest_accounts WHERE account_id = $1 FOR UPDATE', g.id);
        locked();
        await new Promise<void>((r) => (release = r));
      },
      { timeout: 30_000 },
    );
    await isLocked;
    const run = await cleanup.run();
    expect([run.deleted.includes(g.id), run.blocked.length]).toEqual([false, 0]);
    expect(await accountExists(g.id)).toBe(true);
    release();
    await held;
    await locker.$disconnect();
    expect((await cleanup.run()).deleted).toContain(g.id);
  });

  it('7. a link opened after the deadline: TOKEN_EXPIRED; the cleanup deletes the guest; the email then signs up fresh', async () => {
    const g = await newGuest();
    await as(g.access).post('/guest/timer/start');
    const { link } = await emailSignup('late.one@gmail.com', 'late.one', g.refresh);
    await shift(g.id, 180 + 20 * 60 + 1);
    const late = await http().post('/api/v1/signup/verify-email').send({ token: link });
    expect([late.status, late.body.code]).toEqual([400, 'TOKEN_EXPIRED']);
    await overdue(g.id);
    expect((await cleanup.run()).deleted).toContain(g.id);
    expect(await q('SELECT 1 FROM accounts WHERE email = $1', 'late.one@gmail.com')).toEqual([]);
    const fresh = await emailSignup('late.one@gmail.com', 'late.one');
    await http().post('/api/v1/signup/verify-email').send({ token: fresh.link }).expect(200);
    const [a] = await q('SELECT id FROM accounts WHERE email = $1', 'late.one@gmail.com');
    expect(a.id).not.toBe(g.id);
    lateLink = link;
  });

  it('8. a link opened after the guest was deleted: TOKEN_INVALID', async () => {
    const r = await http().post('/api/v1/signup/verify-email').send({ token: lateLink });
    expect([r.status, r.body.code]).toEqual([400, 'TOKEN_INVALID']);
    const g = await newGuest();
    const { link } = await emailSignup('gone.one@gmail.com', 'gone.one', g.refresh);
    await overdue(g.id);
    expect((await cleanup.run()).deleted).toContain(g.id);
    const gone = await http().post('/api/v1/signup/verify-email').send({ token: link });
    expect([gone.status, gone.body.code]).toEqual([400, 'TOKEN_INVALID']);
  });

  it("9. another pending sign-up of the same email is retired: only the guest's link works", async () => {
    const pending = await emailSignup('twice@gmail.com', 'twice.a');
    const [p] = await q('SELECT id FROM accounts WHERE email = $1', 'twice@gmail.com');
    const g = await newGuest();
    const viaGuest = await emailSignup('twice@gmail.com', 'twice.b', g.refresh);
    expect(viaGuest.body.guestProgressKept).toBe(true);
    expect(await q('SELECT email, status, activated FROM accounts WHERE id = $1', p.id)).toEqual([{ email: `replaced-${p.id}@deleted.invalid`, status: 2, activated: false }]);
    const old = await http().post('/api/v1/signup/verify-email').send({ token: pending.link });
    expect(old.status).toBe(400);
    await http().post('/api/v1/signup/verify-email').send({ token: viaGuest.link }).expect(200);
    expect(await q('SELECT id FROM accounts WHERE email = $1', 'twice@gmail.com')).toEqual([{ id: g.id }]);
  });

  it('10. registered, Google and converted accounts are never deleted by the cleanup', async () => {
    // A guest row beside a registered account (bad data): never touched, the account is verified.
    await x(`INSERT INTO app_guest_accounts (account_id, delete_after) VALUES ($1, now() - interval '1 hour')`, accountIds.ben);
    try {
      const g = await newGuest();
      const first = (await http().post('/api/v1/auth/google').send({ idToken: googleToken('g-new-guest', 'new.guest@gmail.com'), guestToken: g.refresh }).expect(200)).body.data;
      expect(first.status).toBe('profile_required');
      const done = await http().post('/api/v1/signup/google/complete').send({ signupToken: first.signupToken, userName: 'new.guest', ...profile, guestToken: g.refresh });
      expect([done.status, done.body.code]).toEqual([201, undefined]);
      expect(subOf(done.body.data.accessToken)).toBe(g.id);
      expect(await guestRow(g.id)).toMatchObject({ conversion: 'google', delete_after: null });
      const run = await cleanup.run();
      expect(run.deleted).not.toContain(accountIds.ben);
      expect(run.deleted).not.toContain(g.id);
      expect([await accountExists(accountIds.ben), await accountExists(accountIds.ana), await accountExists(g.id)]).toEqual([true, true, true]);
      expect(await cleanup.deleteGuests([accountIds.ben, accountIds.ana, g.id], 'discard')).toEqual({ deleted: [], blocked: [] });
      expect(await accountExists(accountIds.ben)).toBe(true);
    } finally {
      await x('DELETE FROM app_guest_accounts WHERE account_id = $1', accountIds.ben);
    }
  });

  it('11. a guest with rows in every learning table is deleted completely; the scan finds nothing left', async () => {
    const g = await newGuest();
    await as(g.access).post('/guest/aha-completed');
    const lesson = await as(g.access).post('/lessons/1/sessions');
    expect([lesson.status < 300, lesson.body.code]).toEqual([true, undefined]);
    const mix = (await as(g.access).post('/puzzle-mix/1/sessions')).body.data;
    expect((await answer(g.access, '/puzzle-mix-sessions', mix)).status).toBe(200);
    const arena = (await as(g.access).post('/training-arena/2/sessions')).body.data;
    expect((await answer(g.access, '/training-arena-sessions', arena)).status).toBe(200);
    const wc = await liveChallenge('Guest week');
    const wcStart = await as(g.access).post(`/weekly-challenges/${wc}/sessions`);
    expect([wcStart.status < 300, wcStart.body.code]).toEqual([true, undefined]);
    const wcView = (await as(g.access).get(`/weekly-challenge-sessions/${wcStart.body.data.session.sessionId}`)).body.data;
    const item = wcView.exercises.find((e: any) => e.exerciseId === wcView.session.nextExerciseId);
    const key = item.content.options.find((o: any) => o.text === 'Yes').key;
    const wcAnswer = await as(g.access).post(`/weekly-challenge-sessions/${wcView.session.sessionId}/exercises/${item.exerciseId}/answer`, { requestId: randomUUID(), answer: { optionKeys: [key] } });
    expect(wcAnswer.status).toBe(200);
    // A guest can share too (while its 3 minutes run): the share rows go with the guest.
    const shared = await as(g.access).post('/shares', { requestId: randomUUID(), type: 'EXERCISE_IMAGE', flow: 'weekly_challenge', sessionId: wcView.session.sessionId, exerciseId: item.exerciseId });
    expect([shared.status, shared.body.data?.rewarded]).toEqual([200, true]);
    await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, created_at, updated_at) VALUES ($1, 1, now(), now(), now())`, g.id);
    // Guests win no bananas: a row all the same, so that the cleanup is known to handle the table.
    await x(`INSERT INTO session_shadow_displays (account_id, flow, session_id, shadow_id, pattern, line) VALUES ($1, 'weekly_challenge', $2, 1, 'DISTRACTION', 'Ping!')`, g.id, wcView.session.sessionId);
    await x('INSERT INTO banana_rewards (account_id, lesson_session_id) VALUES ($1, $2)', g.id, lesson.body.data.session.sessionId);
    await x(`INSERT INTO push_notifications (push_notificable_type, push_notificable_id, remarks, created_at, updated_at) VALUES ('AccountBlock::Account', $1, 'hi', now(), now())`, g.id);
    // As on prod: email_notifications has a foreign key to notifications.
    await x('ALTER TABLE email_notifications ADD CONSTRAINT test_email_notifications_fk FOREIGN KEY (notification_id) REFERENCES notifications (id)');
    const [note] = await q(`INSERT INTO notifications (account_id, headings, created_at, updated_at) VALUES ($1, 'hi', now(), now()) RETURNING id`, g.id);
    await x(`INSERT INTO email_notifications (notification_id, send_to_email, created_at, updated_at) VALUES ($1, 'x@guest.invalid', now(), now())`, note.id);

    const before = await rowsOf(g.id);
    for (const t of [
      'lesson_sessions', 'puzzle_mix_sessions', 'puzzle_mix_attempts', 'arena_sessions', 'arena_attempts', 'weekly_challenge_sessions',
      'bx_block_educational_gamification_accounts_event_points', 'account_shadows', 'push_notifications', 'notifications', 'email_notifications', 'share_records', 'banana_rewards', 'session_shadow_displays',
      'app_auth_tokens', 'bx_block_profile_profiles', 'app_guest_accounts',
    ]) {
      expect([t, (before[t] ?? 0) > 0]).toEqual([t, true]);
    }
    await overdue(g.id);
    const run = await cleanup.run();
    expect([run.deleted.includes(g.id), run.blocked]).toEqual([true, []]);
    expect(await rowsOf(g.id)).toEqual({});
    expect(await accountExists(g.id)).toBe(false);
    const db = prisma as unknown as PrismaService;
    expect((await cleanup.referencedBy(db, await cleanup.scanReferences(db), [g.id])).size).toBe(0);
  });

  it('12. rows in a table the cleanup does not know (an account_id column): blocked, nothing deleted', async () => {
    await x('CREATE TABLE test_guest_notes (id bigserial PRIMARY KEY, owner_account_id bigint, note text)');
    try {
      const g = await newGuest();
      await x(`INSERT INTO test_guest_notes (owner_account_id, note) VALUES ($1, 'kept')`, g.id);
      const before = await rowsOf(g.id);
      await overdue(g.id);
      const run = await cleanup.run();
      expect(run.blocked).toEqual([{ accountId: g.id, tables: ['test_guest_notes'] }]);
      expect(await rowsOf(g.id)).toEqual(before);
      expect((await guestRow(g.id)).cleanup_note).toMatch(/test_guest_notes/);
      // Blocked: later runs leave it alone.
      expect((await cleanup.run()).blocked).toEqual([]);
    } finally {
      await x('DROP TABLE test_guest_notes');
    }
  });

  it("13. rows in a table with a foreign key to a guest's session: blocked", async () => {
    const g = await newGuest();
    const mix = (await as(g.access).post('/puzzle-mix/1/sessions')).body.data;
    await x('CREATE TABLE test_mix_reviews (id bigserial PRIMARY KEY, run_ref bigint REFERENCES puzzle_mix_sessions (id))');
    try {
      await x('INSERT INTO test_mix_reviews (run_ref) VALUES ($1)', mix.session.sessionId);
      await overdue(g.id);
      const run = await cleanup.run();
      expect(run.blocked).toEqual([{ accountId: g.id, tables: ['test_mix_reviews'] }]);
      expect(await accountExists(g.id)).toBe(true);
      expect(await q('SELECT 1 FROM puzzle_mix_sessions WHERE id = $1', mix.session.sessionId)).toHaveLength(1);
    } finally {
      await x('DROP TABLE test_mix_reviews');
    }
  });

  it('14. polymorphic rows: a known table is cleaned, an unknown one blocks', async () => {
    const a = await newGuest();
    await x(`INSERT INTO push_notifications (push_notificable_type, push_notificable_id, created_at, updated_at) VALUES ('AccountBlock::EmailAccount', $1, now(), now())`, a.id);
    await overdue(a.id);
    expect((await cleanup.run()).deleted).toContain(a.id);
    expect(await q('SELECT 1 FROM push_notifications WHERE push_notificable_id = $1', a.id)).toEqual([]);

    await x('CREATE TABLE test_likes (id bigserial PRIMARY KEY, liker_type varchar, liker_id bigint)');
    try {
      const b = await newGuest();
      await x(`INSERT INTO test_likes (liker_type, liker_id) VALUES ('AccountBlock::Account', $1)`, b.id);
      await overdue(b.id);
      expect((await cleanup.run()).blocked).toEqual([{ accountId: b.id, tables: ['test_likes'] }]);
      expect(await accountExists(b.id)).toBe(true);
    } finally {
      await x('DROP TABLE test_likes');
    }
  });

  it('15. a failure in the middle of the delete rolls everything back; the next run deletes', async () => {
    const a = await newGuest();
    const b = await newGuest();
    await as(a.access).post('/guest/aha-completed');
    await x(
      `CREATE FUNCTION test_refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.id = ${a.id} THEN RAISE EXCEPTION 'test refuses'; END IF; RETURN OLD; END $$`,
    );
    await x('CREATE TRIGGER test_refuse BEFORE DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION test_refuse_delete()');
    try {
      const before = await rowsOf(a.id);
      await overdue(a.id);
      await overdue(b.id);
      // The batch fails at its last step: rolled back; then each alone: b deleted, a rolled back (not blocked: tried again).
      const run = await cleanup.run();
      expect([run.deleted.includes(b.id), run.deleted.includes(a.id), run.blocked]).toEqual([true, false, []]);
      expect(await rowsOf(a.id)).toEqual(before);
      expect((await guestRow(a.id)).cleanup_blocked_at).toBeNull();
    } finally {
      await x('DROP TRIGGER test_refuse ON accounts');
      await x('DROP FUNCTION test_refuse_delete()');
    }
    expect((await cleanup.run()).deleted).toContain(a.id);
    expect(await rowsOf(a.id)).toEqual({});
  });

  it('16. two cleanup runs at once (two servers): each guest deleted once', async () => {
    const guests = [await newGuest(), await newGuest(), await newGuest()];
    for (const g of guests) await overdue(g.id);
    const other = new GuestCleanupService(app.get(PrismaService), app.get(GuestAccountsRepository));
    const [r1, r2] = await Promise.all([cleanup.run(), other.run()]);
    const all = [...r1.deleted, ...r2.deleted].map(String).sort();
    expect(all).toEqual(guests.map((g) => String(g.id)).sort());
    expect([...r1.blocked, ...r2.blocked]).toEqual([]);
  });

  it('17. two /guest/start at once from one device: one guest', async () => {
    const deviceId = newDevice();
    const [r1, r2] = await Promise.all([1, 2].map(() => http().post('/api/v1/guest/start').send({ deviceId })));
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(subOf(r1.body.data.session.accessToken)).toBe(subOf(r2.body.data.session.accessToken));
    expect([r1.body.data.created, r2.body.data.created].sort()).toEqual([false, true]);
  });

  it('18. refresh and reopening keep the same guest; reopening ends its older sessions', async () => {
    const g = await newGuest();
    const refreshed = await http().post('/api/v1/auth/refresh').send({ refreshToken: g.refresh });
    expect(refreshed.status).toBe(200);
    expect(subOf(refreshed.body.data.accessToken)).toBe(g.id);
    const again = await newGuest(g.deviceId);
    expect([again.id, again.data.created]).toEqual([g.id, false]);
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: refreshed.body.data.refreshToken })).status).toBe(401);
    expect((await as(again.access).get('/guest/me')).status).toBe(200);
  });

  it('19. registered, logged out, Explore again: a new guest; the registered account is unchanged', async () => {
    const g = await newGuest();
    await as(g.access).post('/guest/aha-completed');
    const first = (await http().post('/api/v1/auth/google').send({ idToken: googleToken('g-after', 'after.logout@gmail.com'), guestToken: g.refresh }).expect(200)).body.data;
    const session = (await http().post('/api/v1/signup/google/complete').send({ signupToken: first.signupToken, userName: 'after.l', ...profile, guestToken: g.refresh }).expect(201)).body.data;
    const registered = await q('SELECT email, activated, total_xp FROM accounts WHERE id = $1', g.id);
    expect(registered[0]).toMatchObject({ email: 'after.logout@gmail.com', activated: true, total_xp: 50 });
    await http().post('/api/v1/auth/logout').send({ refreshToken: session.refreshToken }).expect(204);
    const next = await newGuest(g.deviceId);
    expect([next.data.created, next.id === g.id, next.data.guest.totalXp]).toEqual([true, false, 0]);
    expect(await q('SELECT email, activated, total_xp FROM accounts WHERE id = $1', g.id)).toEqual(registered);
  });

  // ------------------------------------------------------------------ content fallback

  it('content: falls back step by step when the preferred content is missing; 503 only when nothing is playable', async () => {
    const pick = async () => {
      defaults.reset();
      const r = await http().post('/api/v1/guest/start').send({ deviceId: newDevice() });
      return r.status === 200 ? r.body.data.content.match : r.body.code;
    };
    try {
      await x(`UPDATE bx_block_profile_courses SET course_name = 'Geometrie' WHERE id = 1`);
      expect(await pick()).toBe('grade_math');
      await x(`UPDATE sub_categories SET name = 'Fizica' WHERE id = 1`);
      expect(await pick()).toBe('grade_any');
      await x(`UPDATE categories SET name = '10' WHERE id = 1`);
      expect(await pick()).toBe('nearest_grade');
      await x(`UPDATE account_block_countries SET name = 'Moldova' WHERE id = 1`);
      expect(await pick()).toBe('any_country');
      await x(`UPDATE bx_block_assessmenttest_assessments SET is_aha = true`);
      expect(await pick()).toBe('GUEST_NOT_AVAILABLE');
    } finally {
      await x(`UPDATE bx_block_assessmenttest_assessments SET is_aha = false`);
      await x(`UPDATE account_block_countries SET name = 'Romania' WHERE id = 1`);
      await x(`UPDATE categories SET name = '9' WHERE id = 1`);
      await x(`UPDATE sub_categories SET name = 'Matematica' WHERE id = 1`);
      await x(`UPDATE bx_block_profile_courses SET course_name = 'Algebra' WHERE id = 1`);
      defaults.reset();
    }
    expect(await pick()).toBe('preferred');
  });
});
