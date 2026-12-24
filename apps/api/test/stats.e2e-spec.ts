/**
 * End-to-end tests of the statistics (Profile > Collection > Stats) against a real Postgres: sessions of the old app (repeated
 * answer rows, long times, India-time edges), the same numbers before and after the 2.0 tables exist, all six flows played
 * through the API, the time of left and reopened sessions, and that reading the statistics changes nothing. Needs
 * TEST_DATABASE_URL pointing at a throwaway database: the Rails tables are recreated from db/rails-full-schema.sql and every
 * db/changes/<nnn>/up.sql is applied.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { StatsService } from '../src/app-api/stats/stats.service';
import { AppModule } from '../src/app.module';
import { dayOf } from '../src/common/time-zone';
import { PrismaService } from '../src/prisma/prisma.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
/** bcrypt of "secret123". */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';
const NOW = "(now() AT TIME ZONE 'UTC')";
const XP = 'bx_block_educational_gamification_accounts_event_points';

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

type FlowKey = 'lesson' | 'puzzle_mix' | 'training_arena' | 'weekly_challenge' | 'periodic_arena' | 'special_arena';
jest.setTimeout(90_000);

describeDb('Stats (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken = '';
  let before20: unknown[] = [];
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const ex: number[] = [];
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });
  const admin = (method: 'post' | 'put', url: string, body: object) => http()[method](`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body);
  const stats = async (who: string, query = '') => {
    const r = await as(who).get(`/me/stats${query}`);
    expect([r.status, r.body.errors]).toEqual([200, undefined]);
    return r.body.data;
  };
  const overview = async (who: string) => (await as(who).get('/me/stats/overview').expect(200)).body.data;

  async function account(who: string, createdAt = NOW) {
    const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, payment_premium, created_at, updated_at)
      VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, true, ${createdAt}, ${NOW}) RETURNING id`);
    ids[who] = Number(a.id);
    await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, first_name, last_name, city, school, category_id, country_id, created_at, updated_at)
      VALUES (${a.id}, '${who}', 'First', 'Last', 'Cluj-Napoca', 'School 1', 1, 1, ${NOW}, ${NOW})`);
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES (${a.id}, ${i}, ${NOW}, false, ${NOW}, ${NOW})`);
  }
  const xpRow = (who: string, xp: number, at: string, metadata = '{}') =>
    x(`INSERT INTO ${XP} (account_id, event_point_id, xp, description, metadata, created_at, updated_at) VALUES (${ids[who]}, 1, ${xp}, 'x', '${metadata}', '${at}', '${at}')`);

  // ------------------------------------------------------------------ sessions as the old app wrote them (UTC times)

  /** One answer row of the old app: [seconds after the start, time sent, question, status (0 right, 1 right after a hint, 2 Solution, 3 Skip), retries]. */
  type OldAnswer = [number, number, string | null, number, number];
  const TABLES = {
    lesson: ['lesson_sessions', 'lesson_attempts', 'lesson_session_id'],
    puzzle: ['puzzle_mix_sessions', 'puzzle_mix_attempts', 'puzzle_mix_session_id'],
    arena: ['arena_sessions', 'arena_attempts', 'arena_session_id'],
    weekly: ['weekly_challenge_sessions', 'weekly_challenge_attempts', 'weekly_challenge_session_id'],
  } as const;
  async function old(kind: keyof typeof TABLES, who: string, start: string, end: string | null, status: number, columns: Record<string, string | number>, answers: OldAnswer[]) {
    const [sessions, attempts, fk] = TABLES[kind];
    const names = Object.keys(columns).map((c) => `, ${c}`).join('');
    const values = Object.values(columns).map((v) => `, ${v}`).join('');
    const [s] = await q<{ id: bigint }>(`INSERT INTO ${sessions} (account_id, status, started_at, completed_at, created_at, updated_at${names})
      VALUES (${ids[who]}, ${status}, '${start}', ${end ? `'${end}'` : 'NULL'}, '${start}', '${start}'${values}) RETURNING id`);
    for (const [after, taken, question, st, retries] of answers) {
      await x(`INSERT INTO ${attempts} (${fk}, time_taken_in_seconds, status, is_retry, retry_count, xp_earned, question_bank_snapshot, created_at, updated_at)
        VALUES (${s.id}, ${taken}, ${st}, ${retries > 0}, ${retries}, 0, '${JSON.stringify(question ? { id: question } : {})}', '${start}'::timestamp + interval '${after} seconds', '${start}')`);
    }
    return Number(s.id);
  }
  const right = (n: number, taken = 10): OldAnswer[] => Array.from({ length: n }, (_, i) => [(i + 1) * 20, taken, null, 0, 0] as OldAnswer);

  /** Olga's months in the old app; the week of 4-10 May 2026 is the one looked at. */
  async function seedOlga() {
    // Lesson 2, the week before: 1 of 2 right at once = 5.
    await old('lesson', 'olga', '2026-04-29 10:00:00', '2026-04-29 10:05:00', 1, { lesson_id: 2, lesson_total_questions: 2 }, [[60, 30, 'a', 0, 0], [120, 30, 'b', 2, 1]]);
    // Lesson 1 on Wednesday 6 May: 2 of 3 right at once = 6.7. Its time: 71; the same 71 sent again 6 s later = 6; 5602 = 300; 10; a real
    // second try of question 2, minutes later = 40. In all 427 s.
    await old('lesson', 'olga', '2026-05-06 08:00:00', '2026-05-06 10:30:00', 1, { lesson_id: 1, lesson_total_questions: 3 }, [
      [100, 71, 'q1', 0, 0],
      [106, 71, 'q1', 1, 1],
      [7000, 5602, 'q2', 0, 0],
      [7100, 10, 'q3', 2, 1],
      [8000, 40, 'q2', 0, 0],
    ]);
    // The same Lesson the day after, without a question count: 2 of 2 = 10, its best grade of the week. 60 s.
    await old('lesson', 'olga', '2026-05-07 08:00:00', '2026-05-07 08:10:00', 1, { lesson_id: 1, lesson_total_questions: 0 }, [[100, 30, 'q1', 0, 0], [200, 30, 'q2', 0, 0]]);
    // Lesson 2 finished Sunday 23:59:59 in India (8 of 10 = 8), and Lesson 3 one second later: Monday, the next week.
    await old('lesson', 'olga', '2026-05-10 18:20:00', '2026-05-10 18:29:59', 1, { lesson_id: 2, lesson_total_questions: 10 }, [
      ...Array.from({ length: 8 }, (_, i) => [i + 1, 0, `s${i}`, 0, 0] as OldAnswer), [9, 0, 's8', 3, 1], [10, 0, 's9', 2, 1],
    ]);
    await old('lesson', 'olga', '2026-05-10 18:20:00', '2026-05-10 18:30:00', 1, { lesson_id: 3, lesson_total_questions: 1 }, [[600, 20, 'z', 0, 0]]);
    // Left Lessons: the time counts (45 s), nothing else does.
    await old('lesson', 'olga', '2026-05-08 08:00:00', '2026-05-08 08:10:00', 2, { lesson_id: 4, lesson_total_questions: 5 }, [[60, 45, 'q1', 0, 0]]);
    await old('lesson', 'olga', '2026-05-08 09:00:00', null, 0, { lesson_id: 4, lesson_total_questions: 5 }, []);
    // Challenges: Puzzle Mix with 5 right (beaten), with 4 (not), out of time (not). 50 + 40 + 60 s.
    await old('puzzle', 'olga', '2026-05-08 10:00:00', '2026-05-08 10:10:00', 1, { lesson_id: 1 }, right(5));
    await old('puzzle', 'olga', '2026-05-08 11:00:00', '2026-05-08 11:10:00', 1, { lesson_id: 1 }, [...right(4), [200, 0, null, 3, 1]]);
    await old('puzzle', 'olga', '2026-05-08 12:00:00', '2026-05-08 12:10:00', 2, { lesson_id: 1 }, right(6));
    // Training Arena with 10 right (beaten), one question (not); a competition with 10 right is not a challenge. 100 + 10 + 100 s.
    await old('arena', 'olga', '2026-05-09 10:00:00', '2026-05-09 10:10:00', 1, { arena_type: 0, unit_id: 1 }, right(10));
    await old('arena', 'olga', '2026-05-09 11:00:00', '2026-05-09 11:10:00', 1, { arena_type: 0, unit_id: 1 }, right(1));
    await old('arena', 'olga', '2026-05-09 12:00:00', '2026-05-09 12:10:00', 1, { arena_type: 1, campaign_id: 900 }, right(10));
    // Weekly Challenge right (beaten), with Solution (not), completed without an answer (not). 10 + 10 s.
    await old('weekly', 'olga', '2026-05-09 13:00:00', '2026-05-09 13:10:00', 1, { weekly_challenge_id: 901 }, right(1));
    await old('weekly', 'olga', '2026-05-09 14:00:00', '2026-05-09 14:10:00', 1, { weekly_challenge_id: 902 }, [[60, 10, null, 2, 1]]);
    await old('weekly', 'olga', '2026-05-09 15:00:00', '2026-05-09 15:10:00', 1, { weekly_challenge_id: 903 }, []);
    // XP: 10, 20 with a Shield (credited), a 50 XP reward; the penalty is not subtracted; one second into Monday is the next week.
    await xpRow('olga', 10, '2026-05-06 08:00:00');
    await xpRow('olga', 20, '2026-05-07 08:00:00', '{"base_xp":10,"xp_multiplier":2,"boost":"shield"}');
    await xpRow('olga', 50, '2026-05-10 18:29:59');
    await xpRow('olga', -100, '2026-05-08 08:00:00');
    await xpRow('olga', 7, '2026-05-10 18:30:00');
  }
  const olgaQueries: Array<['week' | 'month' | 'year', string]> = [['week', '2026-05-06'], ['week', '2026-05-11'], ['month', '2026-05-31'], ['year', '2026-01-01']];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, ADMIN_JWT_SECRET: 'test-secret-test-secret-test-secret', APP_JWT_SECRET: 'app-test-secret-app-test-secret-app-test-secret',
      APP_WEB_URL: 'https://app.tedix.test/', MAIL_TRANSPORT: 'memory', STORAGE_SERVICE: 'memory',
    });
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);

    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${NOW}, ${NOW})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, '9', 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Matematica', 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Algebra', 1, 1, 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Number', 1, 1, 1, 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Fractions', 1, 1, 1, 1, 1, ${NOW}, ${NOW})`);
    // Two lessons of 10 exercises for lessons and challenges ("Yes" is right); the arenas take all 20.
    for (const lesson of [1, 2]) {
      await x(`INSERT INTO bx_block_profile_lessons (id, name, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
        VALUES (${lesson}, 'Lesson ${lesson}', 1, 1, 1, 1, 1, 1, now(), now(), ${NOW}, ${NOW})`);
      await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
        VALUES (${lesson}, 'ML ${lesson}', ${lesson}, 1, 1, 1, 1, 1, 1, 1, ${NOW}, ${NOW})`);
      for (let i = 1; i <= 10; i++) {
        const [a] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
          VALUES ('L${lesson}E${i}', ${lesson}, ${lesson}, 2, 1, 1, 1, 1, 1, 1, ${NOW}, ${NOW}) RETURNING id`);
        ex.push(Number(a.id));
        const [qb] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
          VALUES (${a.id}, 'L${lesson}E${i}?', 'Yes it is', 'Think', 2, 'regular', ${NOW}, ${NOW}) RETURNING id`);
        const [g] = await q<{ id: bigint }>(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${NOW}, ${NOW}) RETURNING id`);
        await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
          VALUES (${g.id}, 'Yes', true, 1, ${NOW}, ${NOW}), (${g.id}, 'No', false, 2, ${NOW}, ${NOW})`);
      }
    }
    const events: Array<[string, number]> = [
      ['competition_question_correct_first_attempt', 10], ['competition_question_correct_after_retry', 5], ['lesson_question_correct_first_attempt', 10],
      ['lesson_question_correct_after_retry', 5], ['training_competition_joined', 20], ['main_stage_competition_joined', 50], ['special_arena_competition_joined', 50], ['daily_goal_1_lesson', 10],
    ];
    for (const [key, xp] of events) await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES (0, '${key}', '${key}', ${xp}, ${NOW}, ${NOW})`);
    await x(`INSERT INTO sponsors (id, name, from_date_of_contract, to_date_of_contract, type_of_sponsor, status, country_id, periodic_arena, created_at, updated_at)
      VALUES (1, 'Acme', CURRENT_DATE - 30, CURRENT_DATE + 300, 'Corporate', true, 1, true, ${NOW}, ${NOW})`);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 0, true, ${NOW}, ${NOW})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Speed', 1, ${NOW}, ${NOW})`);
    for (let i = 1; i <= 6; i++) await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${i}, 1, 'S${i}', 't', 'c', ${NOW}, ${NOW})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${NOW}, ${NOW}), (2, 'Student', ${NOW}, ${NOW})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${NOW}, ${NOW})`);
    for (const who of ['ana', 'ben', 'new']) await account(who);
    await account('olga', "'2026-03-01 10:00:00'");
    await account('idle', "'2026-03-01 10:00:00'");
    await seedOlga();
    // Before any db change: every session is an old one, and the statistics are already the same.
    const service = new StatsService(prisma as unknown as PrismaService);
    before20 = [await service.overview(BigInt(ids.olga))];
    for (const [type, date] of olgaQueries) before20.push(await service.period(BigInt(ids.olga), type, date));

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    // Listening once: the tests send several requests at the same time.
    await app.listen(0);
    adminToken = (await http().post('/admin/api/auth/login').send({ email: 'admin@tedix.test', password: 'secret123' })).body.data.token;
    for (const who of Object.keys(ids)) {
      const r = await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!r.body.data?.accessToken) throw new Error(`app login failed for ${who}: ${r.status} ${JSON.stringify(r.body)}`);
      tokens[who] = r.body.data.accessToken;
    }
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // ------------------------------------------------------------------ playing through the API

  async function weeklyChallenge() {
    const [{ id }] = await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
      VALUES ('Week', 1, 1, 1, 1, 1, 1, 1, ${NOW} - interval '1 minute', ${NOW} + interval '3 days', 1, ARRAY[${ex.slice(0, 3).join(', ')}]::bigint[], ${NOW}, ${NOW}) RETURNING id`);
    return Number(id);
  }
  async function campaign(arenaType: 'periodic' | 'special') {
    const at = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
    const r = await admin('post', '/campaigns', {
      name: `${arenaType} ${randomUUID().slice(0, 6)}`, arenaType, fromDate: at(1), toDate: at(1440), status: 0, audience: ['Students'], countryIds: [1], gradeIds: [1], subjectIds: [1],
      lessonSelectionMode: 'auto', sponsorIds: [1], lessonIds: [1, 2],
    });
    expect([r.status, r.body.errors]).toEqual([201, undefined]);
    for (const rewardType of [0, 1, 2, 3]) await admin('post', '/campaign_rewards', { campaignId: r.body.data.id, rewardType, prizeType: 1, xpAmount: 10, winnerCount: 1 }).expect(201);
    await admin('put', `/campaigns/${r.body.data.id}`, { status: 1 }).expect(200);
    await x(`UPDATE campaigns SET from_date = ${NOW} - interval '1 minute' WHERE id = ${r.body.data.id}`);
    return r.body.data.id as number;
  }

  const arenaTables = { sessions: 'arena_sessions', items: 'arena_session_items', fk: 'arena_session_id' };
  const FLOWS: Record<FlowKey, { sessions: string; items: string; fk: string; base: string; start: () => Promise<string> }> = {
    lesson: { sessions: 'lesson_sessions', items: 'lesson_session_items', fk: 'lesson_session_id', base: '/lesson-sessions', start: async () => '/lessons/1/sessions' },
    puzzle_mix: { sessions: 'puzzle_mix_sessions', items: 'puzzle_mix_session_items', fk: 'puzzle_mix_session_id', base: '/puzzle-mix-sessions', start: async () => '/puzzle-mix/1/sessions' },
    training_arena: { ...arenaTables, base: '/training-arena-sessions', start: async () => '/training-arena/1/sessions' },
    weekly_challenge: {
      sessions: 'weekly_challenge_sessions', items: 'weekly_challenge_session_items', fk: 'weekly_challenge_session_id', base: '/weekly-challenge-sessions',
      start: async () => `/weekly-challenges/${await weeklyChallenge()}/sessions`,
    },
    periodic_arena: { ...arenaTables, base: '/periodic-arena-sessions', start: async () => `/periodic-arena/campaigns/${await campaign('periodic')}/sessions` },
    special_arena: { ...arenaTables, base: '/special-arena-sessions', start: async () => `/special-arena/campaigns/${await campaign('special')}/sessions` },
  };
  const FLOW_KEYS = Object.keys(FLOWS) as FlowKey[];

  /** Opens a session of a flow, with what the tests do in it. */
  async function open(who: string, flow: FlowKey) {
    const f = FLOWS[flow];
    const url = await f.start();
    const r = await as(who).post(url);
    expect([flow, r.status, r.body.errors]).toEqual([flow, 201, undefined]);
    const id = r.body.data.session.sessionId as number;
    const start = () => as(who).post(url);
    return {
      id,
      start,
      view: async () => (await as(who).get(`${f.base}/${id}`).expect(200)).body.data,
      pause: () => as(who).post(`${f.base}/${id}/pause`).expect(200),
      exit: () => as(who).post(`${f.base}/${id}/exit`).expect(200),
      /** The current question: answered right, or wrong and then given up (Solution). Answers the last response's data. */
      async answer(right = true) {
        const v = (await as(who).get(`${f.base}/${id}`)).body.data;
        const all = v.exercises ?? v.microLessons.flatMap((m: any) => m.exercises);
        const item = all.find((e: any) => e.position === v.session.nextPosition) ?? all.find((e: any) => e.exerciseId === v.session.nextExerciseId);
        const at = `${f.base}/${id}/exercises/${item.exerciseId}`;
        const key = item.content.options.find((o: any) => (o.text === 'Yes') === right).key;
        const done = await as(who).post(`${at}/answer`, { requestId: randomUUID(), answer: { optionKeys: [key] } });
        expect([flow, done.status]).toEqual([flow, 200]);
        return right ? done.body.data : (await as(who).post(`${at}/solution`, { requestId: randomUUID() }).expect(200)).body.data;
      },
      /** The last action happened `seconds` earlier. */
      away: (seconds: number) =>
        x(`UPDATE ${f.sessions} SET last_activity_at = last_activity_at - interval '${seconds} seconds', paused_at = paused_at - interval '${seconds} seconds' WHERE id = ${id}`),
      seconds: async () => Number((await q(`SELECT COALESCE(SUM(time_spent_seconds), 0)::int AS s FROM ${f.items} WHERE ${f.fk} = ${id}`))[0].s),
    };
  }

  // ------------------------------------------------------------------ access and requests

  it('needs an account: guests get 403, no token 401', async () => {
    const guest = await http().post('/api/v1/guest/start').send({ deviceId: `dev-${randomUUID()}` });
    tokens.guest = guest.body.data.session.accessToken;
    for (const url of ['/me/stats', '/me/stats/overview']) {
      const r = await as('guest').get(url);
      expect([url, r.status, r.body.code]).toEqual([url, 403, 'ACCOUNT_REQUIRED']);
      expect((await http().get(`/api/v1${url}`)).status).toBe(401);
    }
  });

  it('refuses a wrong period or date', async () => {
    for (const [query, field] of [['?period=day', 'period'], ['?date=2026-13-01', 'date'], ['?date=2026-02-30', 'date'], ['?date=today', 'date'], ['?date=2026-05-06T10:00:00Z', 'date']]) {
      const r = await as('olga').get(`/me/stats${query}`);
      expect([query, r.status, r.body.code, Object.keys(r.body.errors ?? {})]).toEqual([query, 422, 'VALIDATION_FAILED', [field]]);
    }
  });

  it('a student with no activity: zeros and nulls, the current period only (also for an account of months ago)', async () => {
    const today = dayOf(new Date());
    for (const who of ['new', 'idle']) {
      expect(await overview(who)).toEqual({ averageGrade: null, comparison: null, lessonsFinished: 0, challengesBeaten: 0 });
      for (const type of ['week', 'month', 'year']) {
        const s = await stats(who, `?period=${type}`);
        expect(s).toMatchObject({ averageGrade: null, xpEarned: 0, lessonsFinished: 0, minutesSpent: 0, challengesBeaten: 0, comparison: null, best: null, navigation: { previous: null, next: null } });
        expect([s.period.type, s.period.inProgress, s.period.from <= today && today <= s.period.to]).toEqual([type, true, true]);
      }
    }
    // No filter: this week.
    expect((await stats('new')).period.type).toBe('week');
  });

  // ------------------------------------------------------------------ the old app's sessions

  it('old sessions, a week: grades, repeats, repeated answer rows, long times, left sessions, challenges, XP and India-time edges', async () => {
    const week = await stats('olga', '?period=week&date=2026-05-06');
    expect(week).toEqual({
      period: { type: 'week', from: '2026-05-04', to: '2026-05-10', inProgress: false },
      navigation: { previous: '2026-04-27', next: '2026-05-11' },
      // Lesson 1 with its best grade (10, not 6.7) and Lesson 2 (8).
      averageGrade: 9,
      xpEarned: 80,
      lessonsFinished: 2,
      // Lessons 427 + 60 + 45, Puzzle Mix 50 + 40 + 60, arenas 100 + 10 + 100, Weekly 20 = 912 s.
      minutesSpent: 15,
      challengesBeaten: 3,
      comparison: { averageGrade: 5, change: 4, trend: 'up' },
      best: { unit: 'day', from: '2026-05-07', to: '2026-05-07', averageGrade: 10 },
    });
    // One second later in India it is Monday: the next week.
    expect(await stats('olga', '?date=2026-05-11')).toMatchObject({
      averageGrade: 10, xpEarned: 7, lessonsFinished: 1, minutesSpent: 0, challengesBeaten: 0, comparison: { averageGrade: 9, change: 1, trend: 'up' }, best: { from: '2026-05-11' },
    });
  });

  it('old sessions: the month and the year count a repeated Lesson once; the first week is the first one', async () => {
    const month = await stats('olga', '?period=month&date=2026-05-31');
    expect(month).toMatchObject({
      period: { from: '2026-05-01', to: '2026-05-31' }, averageGrade: 9.3, lessonsFinished: 3, xpEarned: 87, challengesBeaten: 3, comparison: { averageGrade: 5, change: 4.3 },
      best: { unit: 'week', from: '2026-05-11', to: '2026-05-17', averageGrade: 10 },
    });
    const year = await stats('olga', '?period=year&date=2026-02-01');
    expect(year).toMatchObject({ period: { from: '2026-01-01', to: '2026-12-31' }, averageGrade: 9.3, lessonsFinished: 3, navigation: { previous: null }, best: { unit: 'month', from: '2026-05-01', averageGrade: 9.3 } });
    // An empty period in between is shown, with nothing in it.
    expect(await stats('olga', '?period=month&date=2026-07-10')).toMatchObject({ averageGrade: null, xpEarned: 0, minutesSpent: 0, comparison: null, best: null, navigation: { previous: '2026-06-01', next: '2026-08-01' } });
    expect((await stats('olga', '?date=2026-04-29')).navigation.previous).toBeNull();
    for (const query of ['?date=2026-04-26', '?period=month&date=2026-03-15', '?period=year&date=2025-12-31', '?date=2099-01-01']) {
      const r = await as('olga').get(`/me/stats${query}`);
      expect([query, r.status, r.body.code, r.body.errors.allowedTo]).toEqual([query, 422, 'PERIOD_OUT_OF_RANGE', [dayOf(new Date())]]);
    }
    expect((await as('olga').get('/me/stats?date=2026-04-26')).body.errors.allowedFrom).toEqual(['2026-04-27']);
    // The overview: the whole history, unchanged for a month.
    expect(await overview('olga')).toEqual({ averageGrade: 9.3, comparison: { averageGrade: 9.3, change: 0, trend: 'same' }, lessonsFinished: 3, challengesBeaten: 3 });
  });

  it('the same numbers before the 2.0 tables existed, and with or without the index of change 029', async () => {
    const now = async () => {
      const service = app.get(StatsService);
      const out: unknown[] = [await service.overview(BigInt(ids.olga))];
      for (const [type, date] of olgaQueries) out.push(await service.period(BigInt(ids.olga), type, date));
      return out;
    };
    expect(await now()).toEqual(before20);
    await x('DROP INDEX index_accounts_event_points_on_account_and_date');
    expect(await now()).toEqual(before20);
    await x(`CREATE INDEX index_accounts_event_points_on_account_and_date ON ${XP} (account_id, created_at)`);
  });

  it('starts at the first activity: XP alone counts, never before the account was created', async () => {
    await xpRow('idle', 10, '2026-08-05 10:00:00');
    expect((await as('idle').get('/me/stats?period=month&date=2026-07-31')).body.errors.allowedFrom).toEqual(['2026-08-01']);
    expect(await stats('idle', '?period=month&date=2026-08-01')).toMatchObject({ xpEarned: 10, navigation: { previous: null, next: '2026-09-01' } });
    await xpRow('idle', 10, '2026-02-01 10:00:00');
    expect((await as('idle').get('/me/stats?period=month&date=2026-02-10')).body.errors.allowedFrom).toEqual(['2026-03-01']);
  });

  // ------------------------------------------------------------------ the 2.0 flows, played

  it('all six flows played: the same grade and time as the result screens, the XP credited, what counts as a challenge', async () => {
    const xpBefore = Number((await q(`SELECT total_xp FROM accounts WHERE id = ${ids.ana}`))[0].total_xp);
    const lesson = await open('ana', 'lesson');
    let last: any;
    for (let i = 0; i < 10; i++) {
      await lesson.away(20);
      last = await lesson.answer(i > 2);
    }
    expect([last.session.status, last.session.grade]).toEqual(['completed', 7]);
    let s = await stats('ana');
    expect(s).toMatchObject({ averageGrade: 7, lessonsFinished: 1, challengesBeaten: 0, minutesSpent: last.session.minutes, best: { unit: 'day', averageGrade: 7 } });

    // The same Lesson again, better: still one Lesson, with its best grade.
    const again = await open('ana', 'lesson');
    for (let i = 0; i < 10; i++) last = await again.answer(i > 0);
    expect(last.session.grade).toBe(9);
    expect(await stats('ana')).toMatchObject({ averageGrade: 9, lessonsFinished: 1 });

    // Puzzle Mix: 5 right.
    const puzzle = await open('ana', 'puzzle_mix');
    for (let i = 0; i < 5; i++) last = await puzzle.answer();
    expect([last.session.status, (await stats('ana')).challengesBeaten]).toEqual(['completed', 1]);

    // Training Arena: 9 of 15 is not enough, 10 is.
    for (const [right, beaten] of [[9, 1], [10, 2]]) {
      const run = await open('ana', 'training_arena');
      for (let i = 0; i < 15; i++) last = await run.answer(i < right);
      expect([right, last.session.status, (await stats('ana')).challengesBeaten]).toEqual([right, 'completed', beaten]);
    }

    // Weekly Challenge: a Solution is not beating it, all right is.
    for (const [wrong, beaten] of [[1, 2], [0, 3]]) {
      const week = await open('ana', 'weekly_challenge');
      for (let i = 0; i < 3; i++) last = await week.answer(i >= wrong);
      expect([wrong, last.session.status, (await stats('ana')).challengesBeaten]).toEqual([wrong, 'completed', beaten]);
    }

    // The competitions: their XP and time count, but they are not challenges.
    for (const kind of ['periodic_arena', 'special_arena'] as const) {
      const run = await open('ana', kind);
      const before = await stats('ana');
      await run.away(120);
      await run.answer();
      const after = await stats('ana');
      expect([kind, after.xpEarned - before.xpEarned, after.minutesSpent - before.minutesSpent, after.challengesBeaten]).toEqual([kind, 10, 2, 3]);
    }
    s = await stats('ana');
    const xpNow = Number((await q(`SELECT total_xp FROM accounts WHERE id = ${ids.ana}`))[0].total_xp);
    expect(s.xpEarned).toBe(xpNow - xpBefore);
    expect(await overview('ana')).toEqual({ averageGrade: 9, comparison: null, lessonsFinished: 1, challengesBeaten: 3 });
    for (const type of ['month', 'year']) expect(await stats('ana', `?period=${type}`)).toMatchObject({ averageGrade: 9, xpEarned: s.xpEarned, minutesSpent: s.minutesSpent, challengesBeaten: 3 });
  });

  // ------------------------------------------------------------------ time: left, closed and reopened sessions

  it('closed and reopened, in all six flows: 60 s at most, once; repeated, simultaneous and paused starts add nothing', async () => {
    for (const flow of FLOW_KEYS) {
      const run = await open('ben', flow);
      const added = async (what: () => Promise<unknown>) => {
        const before = await run.seconds();
        await what();
        return (await run.seconds()) - before;
      };
      const got: Record<string, number> = {};
      await run.away(600);
      got.onlyRead = await added(async () => { for (let i = 0; i < 3; i++) await run.view(); });
      got.reopened = await added(() => run.start());
      got.startedAgain = await added(async () => { for (let i = 0; i < 3; i++) await run.start(); });
      await run.away(600);
      got.fiveAtOnce = await added(() => Promise.all([1, 2, 3, 4, 5].map(() => run.start())));
      await run.away(25);
      got.shortGap = await added(() => run.start());
      await run.pause();
      await run.away(600);
      got.paused = await added(async () => { await run.start(); await run.start(); });
      // The test itself takes time: a second here and there is real.
      const wanted = { onlyRead: 0, reopened: 60, startedAgain: 0, fiveAtOnce: 60, shortGap: 25, paused: 0 };
      for (const [k, v] of Object.entries(wanted)) expect([flow, k, got[k] >= v && got[k] <= v + 2, got[k]]).toEqual([flow, k, true, got[k]]);
      await run.exit();
    }
  });

  it('left sessions: their time counts, on the unfinished question too; no Lesson, no challenge, no grade', async () => {
    const total = async () => {
      let n = 0;
      for (const f of [FLOWS.lesson, FLOWS.puzzle_mix, FLOWS.training_arena, FLOWS.weekly_challenge]) {
        n += Number((await q(`SELECT COALESCE(SUM(i.time_spent_seconds), 0)::int AS s FROM ${f.items} i JOIN ${f.sessions} s ON s.id = i.${f.fk} WHERE s.account_id = ${ids.ben}`))[0].s);
      }
      return n;
    };
    for (const flow of FLOW_KEYS) {
      const before = await stats('ben');
      const run = await open('ben', flow);
      await run.away(90);
      await run.answer();
      await run.away(40);
      const at = await run.seconds();
      await run.exit();
      // Exit counts the open question, except in a Lesson (nobody says whether an exercise or theory was on screen).
      const more = (await run.seconds()) - at;
      expect([flow, flow === 'lesson' ? more === 0 : more >= 40 && more <= 42]).toEqual([flow, true]);
      const after = await stats('ben');
      expect(after).toMatchObject({ averageGrade: null, lessonsFinished: 0, challengesBeaten: 0, best: null, minutesSpent: Math.floor((await total()) / 60) });
      expect([flow, after.minutesSpent > before.minutesSpent, after.xpEarned > before.xpEarned]).toEqual([flow, true, true]);
    }
    // Never opened again: only what was counted up to the last action.
    const lost = await open('ben', 'puzzle_mix');
    await lost.away(30);
    await lost.answer();
    const kept = await total();
    await lost.away(86_400);
    expect((await stats('ben')).minutesSpent).toBe(Math.floor(kept / 60));
  });

  it('reading the statistics changes nothing, however often', async () => {
    const run = await open('ben', 'training_arena');
    await run.away(600);
    const snapshot = () => q(`SELECT (SELECT json_agg(s ORDER BY id) FROM arena_sessions s WHERE account_id = ${ids.ben}) AS sessions,
      (SELECT json_agg(i ORDER BY i.id) FROM arena_session_items i JOIN arena_sessions s ON s.id = i.arena_session_id WHERE s.account_id = ${ids.ben}) AS items,
      (SELECT COUNT(*)::int FROM ${XP} WHERE account_id = ${ids.ben}) AS xp, (SELECT total_xp FROM accounts WHERE id = ${ids.ben}) AS total`);
    const before = await snapshot();
    const answers = await Promise.all(Array.from({ length: 6 }, () => Promise.all([stats('ben'), stats('ben', '?period=year'), overview('ben')])));
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(await snapshot()).toEqual(before);
  });

  it('the time of a question belongs to the day it was finished', async () => {
    const [{ id }] = await q<{ id: bigint }>(`SELECT i.id FROM puzzle_mix_session_items i JOIN puzzle_mix_sessions s ON s.id = i.puzzle_mix_session_id WHERE s.account_id = ${ids.ana} AND i.state = 'correct' ORDER BY i.id LIMIT 1`);
    await x(`UPDATE accounts SET created_at = '2026-06-01' WHERE id = ${ids.ana}`);
    // 18:29:59 UTC is still Sunday 14 June in India; one second later is Monday.
    await x(`UPDATE puzzle_mix_session_items SET time_spent_seconds = 120, closed_at = '2026-06-14 18:29:59+00' WHERE id = ${id}`);
    expect((await stats('ana', '?date=2026-06-14')).minutesSpent).toBe(2);
    await x(`UPDATE puzzle_mix_session_items SET closed_at = '2026-06-14 18:30:00+00' WHERE id = ${id}`);
    expect((await stats('ana', '?date=2026-06-15')).minutesSpent).toBe(2);
    expect((await as('ana').get('/me/stats?date=2026-06-14')).body.code).toBe('PERIOD_OUT_OF_RANGE');
  });
});
