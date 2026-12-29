/**
 * End-to-end tests of what students send from the six flows and what Admin does with it, against a real Postgres: reports
 * (Flag), ratings, feedback and shares: who may send, what is saved, when XP is given (repeats, daily limit, deleted rows,
 * the previous app's rows, a running Shield), and Admin > Student Feedback. The app first runs without db change 037, then
 * with it. Needs TEST_DATABASE_URL pointing at a throwaway database: the Rails tables are recreated from
 * db/rails-full-schema.sql and every db/changes/<nnn>/up.sql is applied.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import * as jwt from 'jsonwebtoken';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { MemoryObjectStore } from '../src/storage/object-store';
import { StorageService } from '../src/storage/storage.service';
import { ShareImageFilesService } from '../src/app-api/shares-and-feedback/share-image-files.service';
import { ShareImagesService } from '../src/app-api/shares-and-feedback/share-images.service';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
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

const subOf = (accessToken: string) => BigInt((jwt.decode(accessToken) as { sub: string }).sub);
jest.setTimeout(90_000);

/** Who plays: a guest (its id from the token) or a registered student. */
interface Player {
  name: string;
  token: string;
  id: bigint;
  guest: boolean;
}

describeDb('Reports, ratings, feedback and shares of the six flows (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const adminTokens: Record<string, string> = {};
  let weeks = 0;
  let rate: RateLimiterService;
  const ex: Record<number, number[]> = {};
  const accountIds: Record<string, bigint> = {};
  const x = (sql: string, ...v: unknown[]) => prisma.$executeRawUnsafe(sql, ...v);
  const q = <T = any>(sql: string, ...v: unknown[]) => prisma.$queryRawUnsafe<T[]>(sql, ...v);
  const http = () => request(app.getHttpServer());
  const as = (p: Player | string) => {
    const token = typeof p === 'string' ? p : p.token;
    return {
      get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
      post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
      patch: (url: string, body: object = {}) => http().patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
    };
  };
  const now = "(now() AT TIME ZONE 'UTC')";
  const totalXp = async (id: bigint) => Number((await q('SELECT total_xp FROM accounts WHERE id = $1', id))[0]?.total_xp ?? 0);
  const shadowsOf = async (id: bigint) => Number((await q('SELECT COUNT(*)::int AS n FROM account_shadows WHERE account_id = $1', id))[0].n);

  async function newGuest(name: string): Promise<Player> {
    const r = await http().post('/api/v1/guest/start').send({ deviceId: `dev-${randomUUID()}` });
    expect([r.status, r.body.code]).toEqual([200, undefined]);
    const s = r.body.data.session;
    return { name, token: s.accessToken, id: subOf(s.accessToken), guest: true };
  }
  async function login(name: string): Promise<Player> {
    const r = await http().post('/api/v1/auth/login').send({ email: `${name}@tedix.test`, password: 'secret123' });
    expect([r.status, r.body.code]).toEqual([200, undefined]);
    return { name, token: r.body.data.accessToken, id: accountIds[name], guest: false };
  }
  /** The option key of "Yes" (right) or "No" (wrong) of an exercise as the app shows it. */
  const keyOf = (item: any, right: boolean) => item.content.options.find((o: any) => (o.text === 'Yes') === right).key;
  const act = (p: Player, base: string, sessionId: number, exerciseId: number, action: string, body: object = {}) =>
    as(p).post(`${base}/${sessionId}/exercises/${exerciseId}/${action}`, { requestId: randomUUID(), ...body });

  /** Plays a run to its end, each question right at once (Lesson: `microLessons`; the others: `exercises`). */
  async function play(p: Player, base: string, view: any) {
    let session = view.session;
    const items = view.exercises ?? view.microLessons.flatMap((m: any) => m.exercises);
    while (session.status === 'started' && session.nextExerciseId) {
      const item = items.find((e: any) => e.position === session.nextPosition && e.exerciseId === session.nextExerciseId) ?? items.find((e: any) => e.exerciseId === session.nextExerciseId);
      const r = await act(p, base, session.sessionId, item.exerciseId, 'answer', { answer: { optionKeys: [keyOf(item, true)] } });
      expect([r.status, r.body.message]).toEqual([200, undefined]);
      session = r.body.data.session;
    }
    return session;
  }

  /** A live weekly challenge of grade 1 with ONE exercise, written straight to the table (as the admin publishes it). */
  async function liveChallenge(title: string) {
    const [{ id }] = await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
      VALUES ('${title}', 1, 1, 1, 1, 1, 2, 1, ${now} - interval '1 minute', ${now} + interval '6 days', 1, ARRAY[${ex[1][0]}]::bigint[], ${now}, ${now}) RETURNING id`);
    return Number(id);
  }
  /** An open session of a flow for the student: its id, two of its exercises and how to finish it. */
  async function open(p: Player, flow: string, lesson = 1): Promise<{ flow: string; sessionId: number; exercises: number[]; finish: () => Promise<unknown> }> {
    if (flow === 'periodic_arena' || flow === 'special_arena') {
      // The arenas' own rules (Premium, Shadows, clocks) have their spec: here a session as they save it, with the questions of a Training run.
      const training = await open(p, 'training_arena');
      const [campaign] = await q<{ id: bigint }>(`INSERT INTO campaigns (name, arena_type, from_date, to_date, country_ids, grade_ids, lesson_selection_mode, status, created_at, updated_at)
        VALUES ('${flow} cup', '${flow.split('_')[0]}', ${now} - interval '1 hour', ${now} + interval '2 days', '{1}', '{1}', 'manual', 1, ${now}, ${now}) RETURNING id`);
      const [s] = await q<{ id: bigint }>(`INSERT INTO arena_sessions (account_id, campaign_id, arena_type, status, started_at, created_at, updated_at, flow_version)
        VALUES (${p.id}, ${campaign.id}, ${flow === 'periodic_arena' ? 1 : 2}, 0, ${now}, ${now}, ${now}, 2) RETURNING id`);
      await x(`UPDATE arena_session_items SET arena_session_id = ${s.id} WHERE arena_session_id = ${training.sessionId}`);
      await x(`UPDATE arena_sessions SET status = 2 WHERE id = ${training.sessionId}`);
      return { flow, sessionId: Number(s.id), exercises: training.exercises, finish: () => x(`UPDATE arena_sessions SET status = 1, completed_at = ${now} WHERE id = ${s.id}`) };
    }
    const [url, base] = {
      lesson: [`/lessons/${lesson}/sessions`, '/lesson-sessions'],
      puzzle_mix: [`/puzzle-mix/${lesson}/sessions`, '/puzzle-mix-sessions'],
      training_arena: ['/training-arena/2/sessions', '/training-arena-sessions'],
      weekly_challenge: [`/weekly-challenges/${flow === 'weekly_challenge' ? await liveChallenge(`Week of ${p.name} ${++weeks}`) : 0}/sessions`, '/weekly-challenge-sessions'],
    }[flow]!;
    const r = await as(p).post(url);
    expect([flow, [200, 201].includes(r.status), r.body.message]).toEqual([flow, true, undefined]); // 200: the open one goes on
    const items = r.body.data.exercises ?? r.body.data.microLessons.flatMap((m: any) => m.exercises);
    return { flow, sessionId: r.body.data.session.sessionId, exercises: items.map((e: any) => e.exerciseId), finish: () => play(p, base, r.body.data) };
  }
  const at = (s: { flow: string; sessionId: number }) => ({ flow: s.flow, sessionId: s.sessionId });
  const report = (p: Player, s: { flow: string; sessionId: number }, exerciseId: number, reasons: string[] = ['HINT_UNCLEAR'], otherText?: string) =>
    as(p).post('/reports', { ...at(s), target: 'EXERCISE', exerciseId, reasons, ...(otherText ? { otherText } : {}) });
  const share = (p: Player, s: { flow: string; sessionId: number }, exerciseId?: number) =>
    as(p).post('/shares', { ...at(s), requestId: randomUUID(), type: exerciseId ? 'EXERCISE_IMAGE' : 'RESULT', ...(exerciseId ? { exerciseId } : {}) });
  /** XP history rows of one event. */
  const awards = (id: bigint, key: string) =>
    q(`SELECT ap.id, ap.xp, ap.metadata, e.category_type FROM bx_block_educational_gamification_accounts_event_points ap
       JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE ap.account_id = ${id} AND e.key = '${key}' ORDER BY ap.id`);
  const admin = (role: string) => ({
    get: (url: string) => http().get(`/admin/api${url}`).set('Authorization', `Bearer ${adminTokens[role]}`),
    post: (url: string, body: object) => http().post(`/admin/api${url}`).set('Authorization', `Bearer ${adminTokens[role]}`).send(body),
    put: (url: string, body: object) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${adminTokens[role]}`).send(body),
    del: (url: string) => http().delete(`/admin/api${url}`).set('Authorization', `Bearer ${adminTokens[role]}`),
  });
  const REPORTS = 'bx_block_request_management_report_problems';

  /** The API as it starts (what it knows of the database's columns is read once per start). */
  async function startApp() {
    await app?.close();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    rate = app.get(RateLimiterService);
  }
  const applyChange = async (change: string) => {
    await prisma.$transaction(statements(readFileSync(join(ROOT, 'db', 'changes', change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.API_PUBLIC_URL = 'https://api.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
    // The consecutive Weekly Shadow rule from long ago (outside production a test can move its start).
    process.env.WEEKLY_SHADOW_RULE_FROM = '2000-01-03T18:30:00Z';
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    await x('CREATE UNIQUE INDEX IF NOT EXISTS index_accounts_on_email ON accounts (email)');

    // Romania grade "9", Matematica, Algebra; unit 2 (the guest's unit, first in curriculum order) with lessons 1 and 2,
    // unit 1 with lesson 3. Each lesson: 10 true/false exercises ("Yes" is right) for lessons and challenges (category both).
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'Romanian', 'ROU', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, '9', 1, ${now}, ${now})`);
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
      (0, 'lesson_question_correct_first_attempt', 'Lesson correct', 10, ${now}, ${now}), (0, 'lesson_question_correct_after_retry', 'Lesson after retry', 5, ${now}, ${now}),
      (0, 'competition_question_correct_first_attempt', 'Correct', 10, ${now}, ${now}), (0, 'competition_question_correct_after_retry', 'Correct after retry', 5, ${now}, ${now}),
      (0, 'training_competition_joined', 'Joined Training', 20, ${now}, ${now}),
      (0, 'main_stage_competition_joined', 'Joined Periodic', 50, ${now}, ${now}), (0, 'special_arena_competition_joined', 'Joined Special', 50, ${now}, ${now})`);
    // Ten Shadows to unlock, in one active Shield.
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 0, true, ${now}, ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Speed', 1, ${now}, ${now})`);
    for (let i = 1; i <= 10; i++) await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${i}, 1, 'Shadow ${i}', 't', 'c', ${now}, ${now})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    // Registered students of grade 9 with a complete profile (the arenas need it).
    for (const who of ['ana', 'bea', 'cai', 'dor', 'eli']) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
      accountIds[who] = a.id;
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, first_name, last_name, city, school, category_id, country_id, created_at, updated_at)
        VALUES (${a.id}, '${who}', 'First', 'Last', 'Cluj-Napoca', 'School 1', 1, 1, ${now}, ${now})`);
    }

    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (3, 'Viewer', ${now}, ${now}), (4, 'sub_admin', ${now}, ${now})`);
    for (const [who, role] of [['admin', 1], ['viewer', 3], ['sub', 4]]) {
      await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('${who}@tedix.test', '${HASH}', ${role}, ${now}, ${now})`);
    }
    // The previous app: eli rated lesson 2 and shared its result, with their XP; dor reported a problem.
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES (2, 'rate', 'Rate Stars', 10, ${now}, ${now})`);
    const old = async (key: string) => (await q<{ id: bigint }>(`INSERT INTO bx_block_educational_gamification_accounts_event_points (account_id, event_point_id, xp, created_at, updated_at)
      SELECT ${accountIds.eli}, id, 10, ${now} - interval '30 days', ${now} - interval '30 days' FROM bx_block_educational_gamification_event_points WHERE key = '${key}' RETURNING id`))[0].id;
    await x(`INSERT INTO ratings (account_id, lesson_id, rate, account_event_point_id, created_at, updated_at) VALUES (${accountIds.eli}, 2, 3, ${await old('rate')}, ${now} - interval '30 days', ${now} - interval '30 days'), (${accountIds.dor}, 2, 0, NULL, ${now} - interval '30 days', ${now} - interval '30 days')`);
    await x(`INSERT INTO ${REPORTS} (user_id, problem, lesson_id, micro_lesson_id, created_at, updated_at) VALUES (${accountIds.dor}, 'The audio is missing., My name is Dor', 2, 2, ${now} - interval '30 days', ${now} - interval '30 days')`);

    for (const change of readdirSync(join(ROOT, 'db', 'changes')).filter((d) => /^\d{3}-/.test(d) && !d.startsWith('037-')).sort()) await applyChange(change);
    await x(`INSERT INTO share_records (account_id, share_record_type, flow_type, lesson_id, account_event_point_id, created_at, updated_at) VALUES (${accountIds.eli}, 1, 0, 2, ${await old('lesson_scorecard_shared')}, ${now}, ${now})`);
    await startApp();
    for (const who of ['admin', 'viewer', 'sub']) adminTokens[who] = (await http().post('/admin/api/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' })).body.data.token;
  }, 180_000);

  beforeEach(() => (rate as unknown as { buckets: Map<string, unknown> }).buckets.clear());

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // ------------------------------------------------------------------ db change 037

  it('without change 037: only the new routes answer 503; shares, the lesson and the Admin lists work; then 037 keeps every row', async () => {
    const dor = await login('dor');
    const s = await open(dor, 'lesson', 3);
    for (const r of [await report(dor, s, s.exercises[0]), await as(dor).post('/ratings', { ...at(s), rate: 5 }), await as(dor).post('/feedback', { ...at(s), text: 'x' })]) {
      expect([r.status, r.body.code]).toEqual([503, 'NEEDS_DB_CHANGE']);
    }
    expect((await share(dor, s, s.exercises[0])).body.data.rewarded).toBe(true);
    for (const [list, total] of [['report_problems', 1], ['ratings', 2], ['feedback', 0], ['share_records', 2]] as const) {
      const r = await admin('admin').get(`/${list}?status=new`);
      expect([list, r.status, r.body.total]).toEqual([list, 200, total]);
    }
    await applyChange('037-student-feedback');
    await startApp();
    expect(await q(`SELECT problem, status, flow FROM ${REPORTS}`)).toEqual([{ problem: 'The audio is missing., My name is Dor', status: 'new', flow: null }]);
    expect(await q(`SELECT key, xp, category_type FROM bx_block_educational_gamification_event_points WHERE key IN ('rate', 'feedback', 'report_a_problem') ORDER BY key`)).toEqual(
      ['feedback', 'rate', 'report_a_problem'].map((key) => ({ key, xp: 10, category_type: 2 })),
    );
  });

  // ------------------------------------------------------------------ the six flows

  const FLOW_LIST = ['lesson', 'puzzle_mix', 'training_arena', 'weekly_challenge', 'periodic_arena', 'special_arena'];

  it.each(FLOW_LIST)('%s: report and share an exercise while playing; rating, feedback and the result only once finished; 10 XP each, once', async (flow) => {
    const ana = await login('ana');
    const s = await open(ana, flow, 1);
    // Reports of the earlier flows of this test do not count here: they are moved to yesterday (5 a day), their items freed.
    await x(`DELETE FROM ${REPORTS} WHERE user_id = ${ana.id}`);
    await x(`UPDATE bx_block_educational_gamification_accounts_event_points SET created_at = created_at - interval '2 days', metadata = metadata - 'item' WHERE account_id = ${ana.id} AND metadata ? 'item'`);
    const before = await totalXp(ana.id);
    expect((await report(ana, s, s.exercises[0])).body.data).toEqual({ id: expect.any(Number), created: true, xpAwarded: 10, alreadyRewarded: false, dailyLimitReached: false });
    expect((await share(ana, s, s.exercises[0])).body.data).toMatchObject({ rewarded: true, xpCredited: 10 });
    for (const r of [await as(ana).post('/ratings', { ...at(s), rate: 4 }), await as(ana).post('/feedback', { ...at(s), text: 'Nice' }), await share(ana, s)]) {
      expect([flow, r.status, r.body.code]).toEqual([flow, 409, 'SESSION_NOT_COMPLETED']);
    }
    expect(await totalXp(ana.id)).toBe(before + 20);
    await s.finish();
    const done = await totalXp(ana.id);
    expect((await as(ana).post('/ratings', { ...at(s), rate: 4 })).body.data).toEqual({ id: expect.any(Number), created: true, xpAwarded: 10, alreadyRewarded: false });
    expect((await as(ana).post('/feedback', { ...at(s), text: '  Nice  ' })).body.data).toMatchObject({ created: true, xpAwarded: 10 });
    expect((await share(ana, s)).body.data).toMatchObject({ rewarded: true, xpCredited: 10 });
    expect(await totalXp(ana.id)).toBe(done + 30);
    // Again: the saved one changes, no XP.
    expect((await as(ana).post('/ratings', { ...at(s), rate: 2 })).body.data).toMatchObject({ created: false, xpAwarded: 0, alreadyRewarded: true });
    expect((await as(ana).post('/feedback', { ...at(s), text: 'Nicer' })).body.data).toMatchObject({ created: false, xpAwarded: 0, alreadyRewarded: true });
    expect((await share(ana, s)).body.data).toMatchObject({ rewarded: false, alreadyRewarded: true });
    expect(await totalXp(ana.id)).toBe(done + 30);
    expect(await q(`SELECT rate, flow, lesson_id FROM ratings WHERE account_id = ${ana.id} AND flow = '${flow}' AND session_id = ${s.sessionId}`)).toEqual([{ rate: 2, flow, lesson_id: flow === 'lesson' ? 1n : null }]);
    expect(await q(`SELECT opinion_matter FROM feedback_records WHERE account_id = ${ana.id} AND flow = '${flow}'`)).toEqual([{ opinion_matter: 'Nicer' }]);
  });

  it('another session of the same activity: a new rating, feedback and share are saved, without XP (Lesson, Puzzle Mix, Training Arena)', async () => {
    const bea = await login('bea');
    for (const flow of ['lesson', 'puzzle_mix', 'training_arena']) {
      const rewarded: boolean[][] = [];
      for (let run = 0; run < 2; run++) {
        // Puzzle Mix: another lesson of the same unit is the same activity.
        const s = await open(bea, flow, flow === 'puzzle_mix' ? run + 1 : 1);
        const image = flow === 'puzzle_mix' ? null : await share(bea, s, ex[1][0]);
        await s.finish();
        rewarded.push([
          (await as(bea).post('/ratings', { ...at(s), rate: 5 })).body.data.xpAwarded === 10,
          (await as(bea).post('/feedback', { ...at(s), text: `Run ${run}` })).body.data.xpAwarded === 10,
          (await share(bea, s)).body.data.rewarded,
          ...(image && image.status === 200 ? [image.body.data.rewarded] : []),
        ]);
      }
      expect([flow, rewarded[0].every(Boolean), rewarded[1].some(Boolean)]).toEqual([flow, true, false]);
      expect((await q(`SELECT COUNT(*)::int AS n FROM ratings WHERE account_id = ${bea.id} AND flow = '${flow}'`))[0].n).toBe(2);
    }
    // Another lesson is another activity.
    const other = await open(bea, 'lesson', 3);
    await other.finish();
    expect((await as(bea).post('/ratings', { ...at(other), rate: 5 })).body.data.xpAwarded).toBe(10);
    expect((await awards(bea.id, 'rate')).map((a: any) => [a.xp, a.category_type, a.metadata.activity])).toEqual([
      [10, 2, 'lesson:1'], [10, 2, 'puzzle_mix:2'], [10, 2, 'training_arena:2'], [10, 2, 'lesson:3'],
    ]);
  });

  it('XP earned in the previous app, or under the older share rule, is not earned again', async () => {
    const eli = await login('eli');
    const s = await open(eli, 'lesson', 2);
    // A share of before 037, of another session: rewarded with the older key.
    const [{ id }] = await q<{ id: bigint }>(`INSERT INTO bx_block_educational_gamification_accounts_event_points (account_id, event_point_id, xp, created_at, updated_at)
      SELECT ${eli.id}, id, 10, ${now}, ${now} FROM bx_block_educational_gamification_event_points WHERE key = 'lesson_question_shared' RETURNING id`);
    await x(`INSERT INTO share_records (account_id, share_record_type, flow_type, lesson_id, flow, session_id, exercise_id, reward_key, account_event_point_id, created_at, updated_at)
      VALUES (${eli.id}, 0, 0, 2, 'lesson', 999999, ${s.exercises[0]}, 'image:lesson:999999:${s.exercises[0]}', ${id}, ${now}, ${now})`);
    expect((await share(eli, s, s.exercises[0])).body.data).toMatchObject({ rewarded: false, alreadyRewarded: true });
    await s.finish();
    expect((await as(eli).post('/ratings', { ...at(s), rate: 5 })).body.data).toMatchObject({ created: true, xpAwarded: 0, alreadyRewarded: true });
    expect((await share(eli, s)).body.data).toMatchObject({ rewarded: false, alreadyRewarded: true });
    expect((await as(eli).post('/feedback', { ...at(s), text: 'First feedback' })).body.data.xpAwarded).toBe(10);
  });

  // ------------------------------------------------------------------ reports

  it('reports: one per item, updated with no XP; at most 5 different items a day earn XP; a deleted report never earns again', async () => {
    const cai = await login('cai');
    const s = await open(cai, 'lesson', 1);
    const [a, b, c, d, e, f, g] = s.exercises;
    const get = async (session: { flow: string; sessionId: number }, id: number) => (await as(cai).get(`/reports?flow=${session.flow}&sessionId=${session.sessionId}&target=EXERCISE&exerciseId=${id}`)).body.data;
    const row = async (id: number) => (await q(`SELECT id, problem, status, flow, session_id::int AS session, exercise_id::int AS exercise, micro_lesson_id::int AS ml, lesson_id::int AS lesson FROM ${REPORTS} WHERE user_id = ${cai.id} AND exercise_id = ${id}`));
    expect(await get(s, a)).toBeNull();
    // Two taps at once: one report, one award.
    const taps = await Promise.all([report(cai, s, a), report(cai, s, a)]);
    expect(taps.map((r) => r.body.data.xpAwarded).sort()).toEqual([0, 10]);
    expect(await row(a)).toEqual([expect.objectContaining({ problem: 'The hint is not clear', status: 'new', flow: 'lesson', session: s.sessionId, ml: 1, lesson: 1 })]);
    const [{ id }] = await row(a);

    // The same reasons: nothing changes, also when Admin resolved it. Another reason: updated, New again, no XP.
    await admin('admin').put(`/report_problems/${id}`, { status: 'resolved' }).expect(200);
    expect((await report(cai, s, a)).body.data).toEqual({ id: Number(id), created: false, xpAwarded: 0, alreadyRewarded: true, dailyLimitReached: false });
    expect((await row(a))[0].status).toBe('resolved');
    expect((await report(cai, s, a, ['OTHER', 'HINT_UNCLEAR'], ' The drawing\n is   wrong ')).body.data).toMatchObject({ id: Number(id), created: false, xpAwarded: 0 });
    expect((await row(a))[0]).toMatchObject({ status: 'new', problem: 'The hint is not clear\nOther: The drawing is wrong' });
    expect(await get(s, a)).toEqual({ id: Number(id), reasons: ['HINT_UNCLEAR', 'OTHER'], otherText: 'The drawing is wrong' });

    // A reason and the own text taken out, another changed: exactly the new choice is saved, no XP; an empty choice is refused.
    expect((await report(cai, s, a, ['QUESTION_UNCLEAR'])).body.data).toMatchObject({ id: Number(id), created: false, xpAwarded: 0 });
    expect(await get(s, a)).toEqual({ id: Number(id), reasons: ['QUESTION_UNCLEAR'], otherText: null });
    expect((await report(cai, s, a, [])).status).toBe(422);
    expect((await row(a))[0]).toMatchObject({ status: 'new', problem: 'The question is difficult to understand' });

    // The same exercise from another flow: the same report, no XP.
    const training = await open(cai, 'training_arena');
    const same = training.exercises.find((n) => n === a);
    if (same) {
      expect((await report(cai, training, a, ['SOLUTION_UNCLEAR'])).body.data).toMatchObject({ id: Number(id), created: false, xpAwarded: 0 });
      expect(await row(a)).toEqual([expect.objectContaining({ flow: 'training_arena', session: training.sessionId, problem: 'The solution is not clear' })]);
      expect(await get(s, a)).toMatchObject({ reasons: ['SOLUTION_UNCLEAR'] });
    }

    // 5 different items a day; the sixth is saved without XP and never earns it by an update, also the next day.
    for (const n of [b, c, d, e]) expect((await report(cai, s, n)).body.data.xpAwarded).toBe(10);
    expect((await report(cai, s, f)).body.data).toMatchObject({ created: true, xpAwarded: 0, alreadyRewarded: false, dailyLimitReached: true });
    expect(await awards(cai.id, 'report_a_problem')).toHaveLength(5);
    await x(`UPDATE bx_block_educational_gamification_accounts_event_points SET created_at = created_at - interval '1 day' WHERE account_id = ${cai.id}`);
    expect((await report(cai, s, f, ['QUESTION_UNCLEAR'])).body.data).toMatchObject({ created: false, xpAwarded: 0 });
    expect((await report(cai, s, g)).body.data.xpAwarded).toBe(10);

    // Deleted in Admin, then reported again: a new report, no XP.
    await admin('admin').del(`/report_problems/${id}`).expect(200);
    expect((await report(cai, s, a)).body.data).toMatchObject({ created: true, xpAwarded: 0, alreadyRewarded: true, dailyLimitReached: false });
    expect((await awards(cai.id, 'report_a_problem')).map((x: any) => [x.xp, x.category_type, x.metadata.item])).toEqual([a, b, c, d, e, g].map((n) => [10, 2, `exercise:${n}`]));
  });

  it('reports of summaries: each micro lesson and the lesson are items of their own, from a lesson only', async () => {
    const dor = await login('dor');
    const s = await open(dor, 'lesson', 1);
    const send = (body: object, session = s) => as(dor).post('/reports', { ...at(session), reasons: ['AUDIO_MISSING'], ...body });
    expect((await send({ target: 'MICRO_LESSON_SUMMARY', microLessonId: 1 })).body.data).toMatchObject({ created: true, xpAwarded: 10 });
    expect((await send({ target: 'LESSON_SUMMARY' })).body.data).toMatchObject({ created: true, xpAwarded: 10 });
    expect((await send({ target: 'LESSON_SUMMARY', reasons: ['VIDEO_NOT_LOADING', 'AUDIO_MISSING'] })).body.data).toMatchObject({ created: false, xpAwarded: 0 });
    expect((await as(dor).get(`/reports?flow=lesson&sessionId=${s.sessionId}&target=LESSON_SUMMARY`)).body.data).toMatchObject({ reasons: ['VIDEO_NOT_LOADING', 'AUDIO_MISSING'], otherText: null });
    expect((await send({ target: 'MICRO_LESSON_SUMMARY', microLessonId: 2 })).status).toBe(404);
    expect((await send({ target: 'LESSON_SUMMARY', flow: 'puzzle_mix' })).body.errors.target).toBeDefined();
    const list = (await admin('admin').get('/report_problems?flow=lesson&userId=' + dor.id)).body.data;
    expect(list.map((r: any) => [r.target, r.activity, r.microLessonIdLabel ?? null, r.problem])).toEqual([
      ['lesson_summary', 'Lesson 1', null, 'The video is not loading\nThe audio is missing'], ['micro_lesson_summary', 'Lesson 1', 'Micro 1', 'The audio is missing'],
    ]);
  });

  it('refuses a guest, another student\'s session, another flow\'s, an exercise of another session, and wrong bodies', async () => {
    const guest = await newGuest('guest');
    const g = await open(guest, 'lesson', 1);
    for (const r of [await report(guest, g, g.exercises[0]), await as(guest).post('/ratings', { ...at(g), rate: 5 }), await as(guest).post('/feedback', { ...at(g), text: 'x' }), await as(guest).get(`/reports?flow=lesson&sessionId=${g.sessionId}&target=LESSON_SUMMARY`)]) {
      expect([r.status, r.body.code]).toEqual([403, 'ACCOUNT_REQUIRED']);
    }
    expect((await share(guest, g, g.exercises[0])).body.data.rewarded).toBe(true);
    const ana = await login('ana');
    const bea = await login('bea');
    const s = await open(ana, 'lesson', 3);
    expect((await report(bea, s, s.exercises[0])).status).toBe(404);
    expect((await report(ana, { ...s, flow: 'training_arena' }, s.exercises[0])).status).toBe(404);
    expect((await report(ana, s, ex[1][0])).status).toBe(404);
    expect((await http().post('/api/v1/reports').send({})).status).toBe(401);
    const bad = async (body: object) => Object.keys((await as(ana).post('/reports', { ...at(s), target: 'EXERCISE', exerciseId: s.exercises[0], reasons: ['OTHER'], otherText: 'x', ...body }).expect(422)).body.errors);
    expect(await bad({ reasons: [] })).toContain('reasons');
    expect(await bad({ reasons: ['AUDIO_MISSING'], otherText: undefined })).toEqual(['reasons']);
    expect(await bad({ otherText: '  ' })).toEqual(['otherText']);
    expect(await bad({ otherText: 'x'.repeat(501) })).toEqual(['otherText']);
    expect(await bad({ reasons: ['HINT_UNCLEAR'] })).toEqual(['otherText']);
    expect(await bad({ exerciseId: undefined })).toEqual(['exerciseId']);
    for (const rate of [0, 6, 2.5, '5']) expect((await as(ana).post('/ratings', { ...at(s), rate })).status).toBe(422);
    for (const text of ['   ', 'x'.repeat(1001)]) expect((await as(ana).post('/feedback', { ...at(s), text })).status).toBe(422);
  });

  it('a running Shield multiplies answers, never reports, ratings, feedback or shares', async () => {
    const dor = await login('dor');
    await x(`UPDATE shields SET xp_multiplier = 3 WHERE id = 1`);
    await x(`INSERT INTO account_shields (account_id, shield_id, xp_multiplier, active, activated_at, active_until, created_at, updated_at) VALUES (${dor.id}, 1, 3, true, ${now}, ${now} + interval '1 day', ${now}, ${now})`);
    const s = await open(dor, 'weekly_challenge');
    const start = await totalXp(dor.id);
    expect((await report(dor, s, s.exercises[0])).body.data.xpAwarded).toBe(10);
    expect(await totalXp(dor.id)).toBe(start + 10);
    await s.finish();
    expect(await totalXp(dor.id)).toBe(start + 10 + 30); // one right answer, 10 x 3
    expect((await as(dor).post('/ratings', { ...at(s), rate: 5 })).body.data.xpAwarded).toBe(10);
    expect((await as(dor).post('/feedback', { ...at(s), text: 'Great' })).body.data.xpAwarded).toBe(10);
    expect((await share(dor, s)).body.data.xpCredited).toBe(10);
    expect(await totalXp(dor.id)).toBe(start + 70);
  });

  // ------------------------------------------------------------------ Admin

  it('Admin: lists with flow, activity and exercise; filters; the status only; no create, no text edit; delete', async () => {
    const a = admin('admin');
    const ana = await login('ana');
    // Every flow, with the name of its activity.
    const ratings = (await a.get(`/ratings?accountId=${ana.id}&perPage=100`)).body.data;
    expect(Object.fromEntries(ratings.map((r: any) => [r.flow, r.activity]))).toEqual({
      lesson: 'Lesson 1', puzzle_mix: '1 Multimea numerelor reale', training_arena: '1 Multimea numerelor reale', weekly_challenge: expect.stringContaining('Week of ana'),
      periodic_arena: 'periodic_arena cup', special_arena: 'special_arena cup',
    });
    expect(ratings.every((r: any) => r.activityId > 0 && r.accountIdLabel === 'ana@tedix.test')).toBe(true);
    expect((await a.get('/ratings?flow=previous_app')).body.total).toBe(2);
    expect((await a.get('/ratings?flow=lesson&rate=5')).body.data.every((r: any) => r.flow === 'lesson' && r.rate === 5)).toBe(true);
    const shares = (await a.get(`/share_records?accountId=${ana.id}&flow=weekly_challenge&sort=id&order=ASC`)).body.data;
    expect(shares.map((r: any) => [r.shareRecordType, r.exerciseIdLabel ?? null, r.xp])).toEqual([[0, 'L1E1', 10], [1, null, 10], [1, null, null]]);

    // The summary: counted in the database, by the same filters.
    const [n] = await q(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE rate > 0)::int AS rated, ROUND(AVG(rate) FILTER (WHERE rate > 0), 2)::float AS average FROM ratings`);
    expect((await a.get('/ratings_summary')).body.data).toMatchObject(n);
    expect((await a.get(`/ratings_summary?accountId=${ana.id}&flow=lesson`)).body.data).toEqual({ total: 1, rated: 1, average: 2, stars: [1, 2, 3, 4, 5].map((stars) => ({ stars, count: stars === 2 ? 1 : 0 })) });

    // Reports: by status, reason, target, text; only the status changes.
    const reports = async (query: string) => (await a.get(`/report_problems?perPage=100&${query}`)).body;
    const [first] = (await reports('flow=lesson&target=exercise')).data;
    expect(first).toMatchObject({ status: 'new', target: 'exercise', exerciseIdLabel: expect.stringMatching(/^L\d+E\d+$/) });
    expect((await a.put(`/report_problems/${first.id}`, { status: 'in_progress' })).body.data).toMatchObject({ status: 'in_progress', problem: first.problem });
    expect((await reports('status=in_progress')).data.map((r: any) => r.id)).toEqual([first.id]);
    expect((await a.put(`/report_problems/${first.id}`, { problem: 'changed' })).status).toBe(422);
    expect((await a.put(`/report_problems/${first.id}`, { status: 'done' })).status).toBe(422);
    expect((await reports(`problem=${encodeURIComponent('The audio is missing')}`)).total).toBe(3); // two summaries and the previous app's
    expect((await reports('flow=previous_app')).data).toEqual([expect.objectContaining({ target: null, lessonIdLabel: 'Lesson 2', status: 'new' })]);
    expect((await a.post('/report_problems', { userId: Number(ana.id), problem: 'x' })).status).toBe(405);

    const [feedback] = (await a.get(`/feedback?accountId=${ana.id}&flow=lesson&q=nicer`)).body.data;
    expect(feedback).toMatchObject({ opinionMatter: 'Nicer', activity: 'Lesson 1', xp: 10 });
    // A share of the previous app in a challenge: named by Rails' own column.
    await x(`INSERT INTO share_records (account_id, share_record_type, flow_type, challenge_type, weekly_challenge_id, created_at, updated_at) SELECT ${ana.id}, 1, 1, 1, MIN(id), ${now}, ${now} FROM weekly_challenges`);
    expect((await a.get(`/share_records?accountId=${ana.id}&flow=previous_app`)).body.data).toEqual([expect.objectContaining({ activity: expect.stringContaining('Week of'), xp: null })]);
    expect((await a.put(`/feedback/${feedback.id}`, { opinionMatter: 'x' })).status).toBe(405);
    expect((await a.post('/feedback', { opinionMatter: 'x' })).status).toBe(405);
    await a.del(`/feedback/${feedback.id}`).expect(200);
    // Sent again after the delete: saved, no XP.
    const [{ session_id: sessionId }] = await q(`SELECT session_id FROM ratings WHERE account_id = ${ana.id} AND flow = 'lesson'`);
    expect((await as(ana).post('/feedback', { flow: 'lesson', sessionId: Number(sessionId), text: 'Again' })).body.data).toMatchObject({ created: true, xpAwarded: 0, alreadyRewarded: true });
    // Ratings and shares are read-only.
    for (const list of ['ratings', 'share_records']) {
      const [{ id }] = (await a.get(`/${list}`)).body.data;
      expect([(await a.del(`/${list}/${id}`)).status, (await a.put(`/${list}/${id}`, {})).status, (await a.post(`/${list}`, {})).status]).toEqual([405, 405, 405]);
    }

    // Read-only roles look, sub admins don't get in.
    expect((await admin('viewer').get('/report_problems')).status).toBe(200);
    expect((await admin('viewer').get('/share_records')).status).toBe(200);
    expect((await admin('viewer').put(`/report_problems/${first.id}`, { status: 'resolved' })).status).toBe(403);
    expect((await admin('viewer').del(`/report_problems/${first.id}`)).status).toBe(403);
    for (const list of ['report_problems', 'feedback', 'ratings', 'share_records', 'ratings_summary']) expect([list, (await admin('sub').get(`/${list}`)).status]).toEqual([list, 403]);
  });

  it('a deleted account: what the student wrote is removed, the chosen reasons and stars stay', async () => {
    const dor = await login('dor');
    const s = await open(dor, 'lesson', 3);
    await report(dor, s, s.exercises[1], ['HINT_UNCLEAR', 'OTHER'], 'I am Dor from Cluj');
    await as(dor).post('/me/delete', { password: 'secret123' }).expect(200);
    expect((await q(`SELECT problem FROM ${REPORTS} WHERE user_id = ${dor.id} ORDER BY id`)).map((r: any) => r.problem)).toEqual(
      expect.arrayContaining(['[removed: account deleted]', 'The hint is not clear\nOther: [removed: account deleted]', 'The audio is missing']),
    );
    expect(await q(`SELECT 1 FROM ${REPORTS} WHERE user_id = ${dor.id} AND problem LIKE '%Dor%'`)).toEqual([]);
    expect((await q(`SELECT DISTINCT opinion_matter FROM feedback_records WHERE account_id = ${dor.id}`))).toEqual([{ opinion_matter: '[removed: account deleted]' }]);
    expect((await q(`SELECT rate FROM ratings WHERE account_id = ${dor.id} AND flow = 'weekly_challenge'`))).toEqual([{ rate: 5 }]);
  });

  // ------------------------------------------------------------------ share images (public links)

  const jpg = (width = 1200, height = 630) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3]), Buffer.alloc(9), Buffer.from([0xff, 0xda]), Buffer.alloc(500, 1), Buffer.from([0xff, 0xd9])]);
  /** What is still to be deleted from the storage. */
  const pending = () => q(`SELECT a.record_id, a.name, b.key, b.metadata FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id WHERE a.record_type = 'ShareImageCleanup' ORDER BY a.id`);
  const filesOf = () => app.get(ShareImageFilesService);
  /** As if the next try were due. */
  const makeDue = () => x(`UPDATE active_storage_blobs SET metadata = regexp_replace(metadata, '"nextTryAt":"[^"]*"', '"nextTryAt":"2000-01-01T00:00:00Z"') WHERE id IN (SELECT blob_id FROM active_storage_attachments WHERE record_type = 'ShareImageCleanup')`);
  const until = async (done: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 100 && !(await done()); i++) await new Promise((r) => setTimeout(r, 50));
  };
  const imageOf = async (p: Player, s: { flow: string; sessionId: number; exercises: number[] }, n: number) => {
    const item = { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[n] };
    const r = await upload(p, item);
    expect([r.status, r.body.code]).toEqual([201, undefined]);
    return { item, key: String(r.body.data.shareUrl).split('/').pop()! };
  };
  const files = () => (app.get(StorageService).store as MemoryObjectStore).files;
  const upload = (p: Player, item: object, image: Buffer | null = jpg()) => {
    const r = http().post('/api/v1/share-images').set('Authorization', `Bearer ${p.token}`);
    for (const [k, v] of Object.entries(item)) void r.field(k, String(v));
    return image ? r.attach('image', image, { filename: 'x.svg', contentType: 'image/svg+xml' }) : r;
  };
  const pathOf = (url: string) => new URL(url).pathname;
  const linked = (id: bigint) => q(`SELECT a.name, b.key FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id WHERE a.record_type = 'ShareImage' AND a.record_id = ${id} ORDER BY a.id`);

  it.each(FLOW_LIST)('%s: an exercise image while playing, the result once finished: a public link each, no XP, no share', async (flow) => {
    const eli = await login('eli');
    const s = await open(eli, flow, 1);
    const before = await totalXp(eli.id);
    const image = { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[0] };
    const result = { ...at(s), type: 'RESULT' };
    expect((await as(eli).get(`/share-images?${new URLSearchParams(image as never)}`)).body).toEqual({ data: null });
    const a = await upload(eli, image);
    expect([a.status, a.body.data]).toEqual([201, { shareUrl: expect.stringMatching(/\/api\/v1\/s\/[a-z0-9]{28}$/), imageUrl: `${a.body.data?.shareUrl}.jpg`, width: 1200, height: 630, created: true }]);
    expect((await upload(eli, result)).body.code).toBe('SESSION_NOT_COMPLETED');
    expect(await totalXp(eli.id)).toBe(before);
    await s.finish();
    const b = await upload(eli, result);
    expect([b.status, b.body.data.shareUrl === a.body.data.shareUrl]).toEqual([201, false]);
    expect((await as(eli).get(`/share-images?${new URLSearchParams(result as never)}`)).body.data).toEqual({ shareUrl: b.body.data.shareUrl, imageUrl: b.body.data.imageUrl, width: 1200, height: 630 });
    expect((await q(`SELECT COUNT(*)::int AS n FROM share_records WHERE account_id = ${eli.id} AND flow = '${flow}' AND session_id = ${s.sessionId}`))[0].n).toBe(0);
  });

  it('never stores an item twice: sent again, or six at the same moment; the links are the same', async () => {
    const bea = await login('bea');
    const s = await open(bea, 'lesson', 2);
    const item = { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[0] };
    const [filesBefore, blobsBefore] = [files().size, (await q('SELECT COUNT(*)::int AS n FROM active_storage_blobs'))[0].n];
    const all = await Promise.all(Array.from({ length: 6 }, () => upload(bea, item)));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    expect(new Set(all.map((r) => r.body.data.shareUrl)).size).toBe(1);
    // Again, even with another picture or none: the first one stays.
    for (const again of [await upload(bea, item, jpg(800, 800)), await upload(bea, item, null)]) {
      expect([again.status, again.body.data]).toEqual([200, { ...all[0].body.data, created: false }]);
    }
    expect([files().size, (await q('SELECT COUNT(*)::int AS n FROM active_storage_blobs'))[0].n]).toEqual([filesBefore + 1, blobsBefore + 1]);
    expect(await linked(bea.id)).toHaveLength(1);
  });

  it('refuses a guest, another student\'s session, wrong files and too many a day; a refused one leaves no file', async () => {
    const [bea, cai] = [await login('bea'), await login('cai')];
    const s = await open(bea, 'lesson', 2);
    const item = { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[1] };
    const before = files().size;
    const guest = await newGuest('g');
    for (const r of [await upload(guest, item), await as(guest).get(`/share-images?${new URLSearchParams(item as never)}`)]) expect([r.status, r.body.code]).toEqual([403, 'ACCOUNT_REQUIRED']);
    expect((await http().get('/api/v1/share-images')).status).toBe(401);
    expect((await upload(cai, item)).status).toBe(404);
    expect((await as(cai).get(`/share-images?${new URLSearchParams(item as never)}`)).body.data).toBeNull();
    expect((await upload(bea, { ...item, exerciseId: ex[3][0] })).status).toBe(404);
    for (const bad of [null, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), jpg(100, 630), jpg().subarray(0, 300)]) {
      const r = await upload(bea, item, bad);
      expect([r.status, r.body.code, Object.keys(r.body.errors)]).toEqual([422, 'VALIDATION_FAILED', ['image']]);
    }
    expect((await upload(bea, item, Buffer.concat([jpg(), Buffer.alloc(1024 * 1024)]))).status).toBe(413);
    // The storage fails: nothing is saved, and the next try works.
    const put = jest.spyOn(app.get(StorageService).store, 'put').mockRejectedValueOnce(new Error('storage down'));
    expect((await upload(bea, item)).status).toBe(500);
    put.mockRestore();
    // It may have taken the file after all: looked for later, not now.
    expect((await pending()).map((r: any) => [r.name.split(':')[0], JSON.parse(r.metadata).cleanup.attempts])).toEqual([['deleting', 0]]);
    await filesOf().sweep();
    expect(await pending()).toHaveLength(1);
    await makeDue();
    await filesOf().sweep();
    expect(await pending()).toEqual([]);
    // The database fails after the file is there: the file goes too.
    const publish = jest.spyOn(app.get(ShareImagesService) as any, 'publish').mockRejectedValueOnce(new Error('db down'));
    expect((await upload(bea, item)).status).toBe(500);
    publish.mockRestore();
    expect([files().size, await pending()]).toEqual([before, []]);
    // Also when the clean-up fails with it: the reservation stays, is not public, and is cleaned up as abandoned.
    const [publish2, discard] = [jest.spyOn(app.get(ShareImagesService) as any, 'publish').mockRejectedValueOnce(new Error('db down')), jest.spyOn(app.get(ShareImagesService) as any, 'discard').mockRejectedValueOnce(new Error('db down'))];
    expect((await upload(bea, item)).status).toBe(500);
    publish2.mockRestore();
    discard.mockRestore();
    const [left] = await pending();
    expect([left.name, files().has(left.key), (await http().get(`/api/v1/s/${left.key}.jpg`)).status]).toEqual([`uploading:share_image:lesson:${s.sessionId}:${s.exercises[1]}`, true, 404]);
    await x(`UPDATE active_storage_attachments SET created_at = created_at - interval '11 minutes' WHERE record_type = 'ShareImageCleanup'`);
    await filesOf().sweep();
    expect([files().size, await pending()]).toEqual([before, []]);
    // 50 new ones in a day; the one it has is still answered.
    await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) SELECT 'share_image:x:' || g, 'ShareImage', ${bea.id}, -g, ${now} - interval '1 hour' FROM generate_series(1, 50) g`);
    const full = await upload(bea, item);
    expect([full.status, full.body.code, full.body.retryAfterSeconds > 80_000]).toEqual([429, 'RATE_LIMITED', true]);
    expect((await upload(bea, { ...item, exerciseId: s.exercises[0] })).status).toBe(200);
    await x(`DELETE FROM active_storage_attachments WHERE blob_id < 0`);
    expect((await upload(bea, item)).status).toBe(201);
  });

  it('the public link: a page with the preview tags and the picture, without a token; no other file of the storage', async () => {
    const cai = await login('cai');
    const s = await open(cai, 'lesson', 1);
    await s.finish();
    const { shareUrl, imageUrl } = (await upload(cai, { ...at(s), type: 'RESULT' })).body.data;
    const page = await http().get(pathOf(shareUrl));
    expect([page.status, page.type, page.headers['x-robots-tag']]).toEqual([200, 'text/html', 'noindex']);
    for (const tag of [`<meta property="og:title" content="Rezultatul meu pe Tedix">`, `<meta property="og:image:width" content="1200">`, 'href="https://app.tedix.test"']) expect(page.text).toContain(tag);
    expect(pathOf(page.text.match(/og:image" content="([^"]+)"/)![1])).toBe(pathOf(imageUrl));
    expect(page.text).not.toMatch(/cai|First|Last|School/);
    const picture = await http().get(pathOf(imageUrl));
    expect([picture.status, picture.type, picture.headers['cross-origin-resource-policy'], picture.headers['x-content-type-options']]).toEqual([200, 'image/jpeg', 'cross-origin', 'nosniff']);
    expect(picture.body.equals(jpg())).toBe(true);
    // Another file with a valid key (say, a lesson icon) is not reachable here.
    await app.get(StorageService).attach('Lesson', 1n, 'icon', { buffer: jpg(), originalname: 'i.jpg', mimetype: 'image/jpeg', size: 512 });
    const [icon] = await q(`SELECT b.key FROM active_storage_blobs b JOIN active_storage_attachments a ON a.blob_id = b.id WHERE a.record_type = 'Lesson' AND a.name = 'icon' ORDER BY b.id DESC LIMIT 1`);
    for (const path of [icon.key, `${icon.key}.jpg`, 'a'.repeat(28), 'x', "'%20OR%201=1"]) expect([path, (await http().get(`/api/v1/s/${path}`)).status]).toEqual([path, 404]);
  });

  it('a slow storage holds no database connection: others go on, and an item is still uploaded once', async () => {
    const [bea, cai] = [await login('bea'), await login('cai')];
    const s = await open(bea, 'lesson', 2);
    const store = app.get(StorageService).store;
    const real = store.put.bind(store);
    let puts = 0;
    const put = jest.spyOn(store, 'put').mockImplementation(async (key, body, type, name) => {
      puts++;
      await new Promise((r) => setTimeout(r, 2500));
      return real(key, body, type, name);
    });
    // 24 requests for 4 items: more than the database connections there are.
    const all = Promise.all(Array.from({ length: 24 }, (_, i) => upload(bea, { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[3 + (i % 4)] }).then((r) => [r.status, r.body.data?.shareUrl])));
    await new Promise((r) => setTimeout(r, 800));
    const from = Date.now();
    expect((await as(cai).get('/me')).status).toBe(200);
    expect(Date.now() - from).toBeLessThan(1000);
    const done = await all;
    put.mockRestore();
    expect([puts, done.filter(([code]) => code === 201).length, done.filter(([code]) => code === 200).length, new Set(done.map(([, url]) => url)).size]).toEqual([4, 4, 20, 4]);
    expect(await pending()).toEqual([]);
  });

  it('two uploads of one item after all (the first took too long): one image, the other file is deleted', async () => {
    const bea = await login('bea');
    const s = await open(bea, 'lesson', 2);
    const store = app.get(StorageService).store;
    const real = store.put.bind(store);
    const keys: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const put = jest.spyOn(store, 'put').mockImplementation(async (key, body, type, name) => {
      keys.push(key);
      if (keys.length === 1) await held;
      return real(key, body, type, name);
    });
    const item = { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[8] };
    const first = upload(bea, item).then((r) => r);
    await until(() => keys.length === 1);
    await x(`UPDATE active_storage_attachments SET created_at = created_at - interval '26 seconds' WHERE record_type = 'ShareImageCleanup'`);
    const second = await upload(bea, item);
    release();
    const late = await first;
    put.mockRestore();
    expect([second.status, late.status, late.body.data.shareUrl === second.body.data.shareUrl]).toEqual([201, 200, true]);
    expect([keys.length, files().has(keys[0]), files().has(keys[1]), await pending()]).toEqual([2, false, true, []]);
  });

  it('an account deleted during the upload keeps no image; one whose row is gone has no link', async () => {
    const bea = await login('bea');
    const s = await open(bea, 'lesson', 2);
    const before = files().size;
    const store = app.get(StorageService).store;
    const real = store.put.bind(store);
    const put = jest.spyOn(store, 'put').mockImplementationOnce(async (key, body, type, name) => {
      await real(key, body, type, name);
      await x(`UPDATE accounts SET status = 2 WHERE id = ${bea.id}`);
    });
    const r = await upload(bea, { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[9] });
    put.mockRestore();
    await x(`UPDATE accounts SET status = 0 WHERE id = ${bea.id}`);
    expect([r.status, r.body.code, files().size, await pending()]).toEqual([401, 'SESSION_REVOKED', before, []]);
    const { key } = await imageOf(bea, s, 9);
    await x(`UPDATE active_storage_attachments SET record_id = 99999999 WHERE blob_id = (SELECT id FROM active_storage_blobs WHERE key = '${key}')`);
    expect((await http().get(`/api/v1/s/${key}`)).status).toBe(404);
    await filesOf().sweep();
    expect([files().has(key), await pending()]).toEqual([false, []]);
  });

  it('a file the storage does not delete stays on the list, with its state, until it is really gone', async () => {
    const cai = await login('cai');
    const s = await open(cai, 'lesson', 3);
    const store = app.get(StorageService).store;
    const { key } = await imageOf(cai, s, 4);
    const shareId = (await share(cai, s, s.exercises[4])).body.data.shareId;
    const remove = jest.spyOn(store, 'remove').mockRejectedValue(new Error('storage down'));
    expect((await admin('admin').del(`/share_records/${shareId}/image`)).body).toEqual({ data: { removed: true, fileDeleted: false } });
    expect((await http().get(`/api/v1/s/${key}.jpg`)).status).toBe(404);
    expect((await admin('admin').get(`/share_records/${shareId}`)).body.data.imageCode).toBeNull();
    const state = async () => (await pending()).map((r: any) => [Number(r.record_id), r.key, JSON.parse(r.metadata).cleanup.attempts, JSON.parse(r.metadata).cleanup.lastError]);
    expect(await state()).toEqual([[Number(cai.id), key, 1, 'storage down']]);
    // Not due yet: not tried. Due: tried again, and said to be deleted while it is still there: not believed.
    await filesOf().sweep();
    expect((await state())[0][2]).toBe(1);
    remove.mockResolvedValue(undefined);
    await makeDue();
    await filesOf().sweep();
    expect(await state()).toEqual([[Number(cai.id), key, 2, 'The storage still has the file after deleting it']]);
    expect(files().has(key)).toBe(true);
    // The storage does not say whether it is there: not believed either.
    const exists = jest.spyOn(store, 'exists').mockRejectedValue(new Error('403'));
    await makeDue();
    await filesOf().sweep();
    expect((await state())[0].slice(2)).toEqual([3, '403']);
    exists.mockRestore();
    remove.mockRestore();
    await makeDue();
    await filesOf().sweep();
    expect([await state(), files().has(key)]).toEqual([[], false]);
    // The student may share it again, with a new link.
    expect((await imageOf(cai, s, 4)).key).not.toBe(key);
  });

  it('an account is deleted also while the storage is down; its files follow', async () => {
    const [a] = await q(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at) VALUES ('fay@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
    accountIds.fay = a.id;
    await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, first_name, last_name, city, school, category_id, country_id, created_at, updated_at) VALUES (${a.id}, 'fay', 'First', 'Last', 'Cluj-Napoca', 'School 1', 1, 1, ${now}, ${now})`);
    const fay = await login('fay');
    const { key } = await imageOf(fay, await open(fay, 'lesson', 1), 0);
    const remove = jest.spyOn(app.get(StorageService).store, 'remove').mockRejectedValue(new Error('storage down'));
    await as(fay).post('/me/delete', { password: 'secret123' }).expect(200);
    expect((await http().get(`/api/v1/s/${key}`)).status).toBe(404);
    await until(async () => (await pending()).some((r: any) => r.metadata.includes('storage down')));
    remove.mockRestore();
    expect([files().has(key), (await pending()).map((r: any) => r.key)]).toEqual([true, [key]]);
    await makeDue();
    await filesOf().sweep();
    expect([files().has(key), await pending()]).toEqual([false, []]);
  });

  it('Admin sees the image of a share and removes it: the link dies, the share and its XP stay; read-only roles cannot', async () => {
    const cai = await login('cai');
    const s = await open(cai, 'lesson', 3);
    const item = { ...at(s), type: 'EXERCISE_IMAGE', exerciseId: s.exercises[0] };
    const { imageUrl } = (await upload(cai, item)).body.data;
    const shareId = (await share(cai, s, s.exercises[0])).body.data.shareId;
    const other = (await share(cai, s, s.exercises[1])).body.data.shareId;
    const row = (await admin('viewer').get(`/share_records/${shareId}`)).body.data;
    expect(pathOf(imageUrl)).toBe(`/api/v1/s/${row.imageCode}.jpg`);
    expect((await admin('admin').get('/share_records?perPage=50')).body.data.find((r: any) => r.id === shareId).imageCode).toBe(row.imageCode);
    expect((await admin('viewer').del(`/share_records/${shareId}/image`)).status).toBe(403);
    expect((await admin('admin').del(`/share_records/${other}/image`)).status).toBe(404);
    const xp = await totalXp(cai.id);
    expect((await admin('admin').del(`/share_records/${shareId}/image`)).body).toEqual({ data: { removed: true, fileDeleted: true } });
    expect([(await http().get(pathOf(imageUrl))).status, files().has(row.imageCode)]).toEqual([404, false]);
    expect((await admin('admin').get(`/share_records/${shareId}`)).body.data).toMatchObject({ id: shareId, imageCode: null, xp: 10 });
    expect(await totalXp(cai.id)).toBe(xp);
    expect((await admin('admin').del(`/share_records/${shareId}/image`)).status).toBe(404);
  });

  it('a deleted account, by the student or by an admin: its images, files and links are gone, also those of the previous app; others stay', async () => {
    const [cai, eli, bea] = [await login('cai'), await login('eli'), await login('bea')];
    const [old] = await q(`SELECT id FROM share_records WHERE account_id = ${eli.id} AND flow IS NULL LIMIT 1`);
    await app.get(StorageService).attach('BxBlockShare::ShareRecord', old.id, 'image', { buffer: jpg(), originalname: 'old.jpg', mimetype: 'image/jpeg', size: 512 });
    // Its resized copies: one with rows of its own, one only in the storage; and the foreign keys of the real database.
    const [{ id: oldBlob, key: oldKey }] = await q(`SELECT id, key FROM active_storage_blobs ORDER BY id DESC LIMIT 1`);
    const [variant] = await q(`INSERT INTO active_storage_variant_records (blob_id, variation_digest) VALUES (${oldBlob}, 'd') RETURNING id`);
    await app.get(StorageService).attach('ActiveStorage::VariantRecord', variant.id, 'image', { buffer: jpg(300, 300), originalname: 's.jpg', mimetype: 'image/jpeg', size: 512 });
    const [{ key: copyKey }] = await q(`SELECT key FROM active_storage_blobs ORDER BY id DESC LIMIT 1`);
    files().set(`variants/${oldKey}/abc`, jpg(300, 300));
    await x('ALTER TABLE active_storage_attachments ADD CONSTRAINT fk_a FOREIGN KEY (blob_id) REFERENCES active_storage_blobs (id)');
    await x('ALTER TABLE active_storage_variant_records ADD CONSTRAINT fk_v FOREIGN KEY (blob_id) REFERENCES active_storage_blobs (id)');
    const kept = await linked(bea.id);
    for (const p of [cai, eli]) {
      const mine = await linked(p.id);
      expect(mine.length).toBeGreaterThan(0);
      if (p === cai) await as(p).post('/me/delete', { password: 'secret123' }).expect(200);
      else expect((await admin('admin').del(`/app_users/${p.id}`)).status).toBe(200);
      expect(await linked(p.id)).toEqual([]);
      await until(async () => !(await pending()).length);
      for (const m of mine) expect([files().has(m.key), (await http().get(`/api/v1/s/${m.key}`)).status]).toEqual([false, 404]);
    }
    expect(await q(`SELECT 1 FROM active_storage_attachments WHERE record_type IN ('BxBlockShare::ShareRecord', 'ActiveStorage::VariantRecord')`)).toEqual([]);
    expect([oldKey, copyKey, `variants/${oldKey}/abc`].filter((k) => files().has(k))).toEqual([]);
    expect(await linked(bea.id)).toEqual(kept);
    expect((await http().get(`/api/v1/s/${kept[0].key}`)).status).toBe(200);
  });
});
