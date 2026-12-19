/**
 * End-to-end tests of Weekly Challenge against a real Postgres: the admin creates and publishes challenges (lock rules,
 * 7-day window, closing), the app lists, starts, resumes and plays them (two clocks, one attempt, XP, Rails rows),
 * and the monthly progress and Shadow claims. Needs TEST_DATABASE_URL pointing at a throwaway database: the Rails
 * tables are recreated from db/rails-full-schema.sql and every db/changes/<nnn>/up.sql is applied.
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
import { upcomingWeek } from '../src/app-api/weekly-challenge/weekly-challenge.rules';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
/** bcrypt of "secret123" (Rails has_secure_password and Devise use the same format). */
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

describeDb('Weekly Challenge (e2e)', () => {
  // The old monthly Shadow rule for every challenge of these tests, except where a test sets the consecutive rule's start.
  const RULE_FROM_FAR_FUTURE = '2999-01-04T18:30:00Z';
  process.env.WEEKLY_SHADOW_RULE_FROM = RULE_FROM_FAR_FUTURE;
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken = '';
  const tokens: Record<string, string> = {};
  const accountIds: Record<string, number> = {};
  const ex: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const appApi = (who: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });
  const admin = {
    post: (url: string, body: object) => http().post(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
    put: (url: string, body: object) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
    del: (url: string) => http().delete(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`),
  };
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

  /**
   * A live challenge (published, started a minute ago), written straight to the table: the admin API makes one-AHA-exercise
   * challenges for the upcoming week only (tested in "admin"), and the app plays challenges of any number of exercises.
   */
  async function liveChallenge(title: string, exerciseIds: number[], days = 6) {
    const now = "(now() AT TIME ZONE 'UTC')";
    const [{ id }] = await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
      VALUES ('${title}', 1, 1, 1, 1, 1, 1, 1, ${now} - interval '1 minute', ${now} + interval '${days} days', 1, ARRAY[${exerciseIds.join(', ')}]::bigint[], ${now}, ${now}) RETURNING id`);
    return Number(id);
  }
  /** The keys of the right answer of a session's exercise (true/false exercises: "Yes" is right). */
  async function answerOf(who: string, sessionId: number, exerciseId: number, right = true) {
    const view = (await appApi(who).get(`/weekly-challenge-sessions/${sessionId}`)).body.data;
    const item = view.exercises.find((e: any) => e.exerciseId === exerciseId && !['correct', 'solution', 'skipped'].includes(e.state)) ?? view.exercises.find((e: any) => e.exerciseId === exerciseId);
    return { optionKeys: [item.content.options.find((o: any) => (o.text === 'Yes') === right).key] };
  }
  const act = async (who: string, sessionId: number, exerciseId: number, action: string, body: object = {}) =>
    appApi(who).post(`/weekly-challenge-sessions/${sessionId}/exercises/${exerciseId}/${action}`, { requestId: randomUUID(), ...body });
  const answer = async (who: string, sessionId: number, exerciseId: number, right = true) =>
    act(who, sessionId, exerciseId, 'answer', { answer: await answerOf(who, sessionId, exerciseId, right) });
  /** Plays a session to the end, every answer right. */
  async function complete(who: string, challengeId: number) {
    const s = (await appApi(who).post(`/weekly-challenges/${challengeId}/sessions`)).body.data.session;
    let last: any;
    for (let next = s.nextExerciseId; next; next = last.session.nextExerciseId) last = (await answer(who, s.sessionId, next)).body.data;
    expect(last.session).toMatchObject({ status: 'completed', endedReason: 'completed', countsForProgress: true });
    return s.sessionId as number;
  }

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

    // Curriculum: one country, grade, subject, master, main, unit, lesson 1 (micro lesson 1) and lesson 2 (micro lesson 2).
    const now = "(now() AT TIME ZONE 'UTC')";
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now}), (2, 'Hungary', 'HU', 'HUN', '36', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now}), (2, 'Grade 7', 1, ${now}, ${now}), (3, 'Grade 8', 1, ${now}, ${now})`);
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Math', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Math 6', 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Number', 1, 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Fractions', 1, 1, 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_lessons (id, name, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
             VALUES (1, 'Adding fractions', 1, 1, 1, 1, 1, 1, now(), now(), ${now}, ${now}), (2, 'Mixed numbers', 1, 1, 1, 1, 1, 1, now(), now(), ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
             VALUES (1, 'Equivalent', 1, 1, 1, 1, 1, 1, 1, 1, ${now}, ${now}), (2, 'Mixed', 2, 1, 1, 1, 1, 1, 1, 1, ${now}, ${now})`);
    // True/false exercises ("Yes" is right), Challenge (category_type 1); "blank" has no question.
    const add = async (key: string, ml: number, lesson: number, question: boolean) => {
      const [{ id }] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
        VALUES ('${key}', ${lesson}, ${ml}, 1, 1, 1, 1, 1, 1, 1, ${now}, ${now}) RETURNING id`);
      ex[key] = Number(id);
      if (!question) return;
      const [qb] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
        VALUES (${id}, 'Is ${key} right?', 'Yes it is', 'Think', 2, 'regular', ${now}, ${now}) RETURNING id`);
      const [g] = await q<{ id: bigint }>(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${now}, ${now}) RETURNING id`);
      await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
               VALUES (${g.id}, 'Yes', true, 1, ${now}, ${now}), (${g.id}, 'No', false, 2, ${now}, ${now})`);
    };
    for (const k of ['e1', 'e2', 'e3']) await add(k, 1, 1, true);
    await add('blank', 1, 1, false);
    await add('other', 2, 2, true);
    // AHA exercises for the admin rules (marked once the db changes made the exercises table).
    await add('aha', 2, 2, true);
    await add('ahaBlank', 2, 2, false);
    // XP events and one Shadow to unlock.
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      (0, 'competition_question_correct_first_attempt', 'Correct', 10, ${now}, ${now}), (0, 'competition_question_correct_after_retry', 'Correct after retry', 5, ${now}, ${now})`);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 0, true, ${now}, ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Speed', 1, ${now}, ${now})`);
    await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (1, 1, 'Bolt', 'Quick', 'Bolt never stops', ${now}, ${now})`);
    // Admin and students (country 1, grade 6; "g7" in grade 7; "hu" in country 2).
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${now}, ${now})`);
    for (const [who, country, grade] of [['ana', 1, 1], ['ben', 1, 1], ['cid', 1, 1], ['dan', 1, 1], ['g7', 1, 2], ['hu', 2, 1], ['eve', 1, 3]] as const) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
      accountIds[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', ${grade}, ${country}, ${now}, ${now})`);
    }

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    await x(`UPDATE exercises SET is_aha = true WHERE id IN (${ex.aha}, ${ex.ahaBlank})`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    adminToken = (await http().post('/admin/api/auth/login').send({ email: 'admin@tedix.test', password: 'secret123' })).body.data.token;
    for (const who of Object.keys(accountIds)) {
      const r = await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!r.body.data?.accessToken) throw new Error(`app login failed for ${who}: ${r.status} ${JSON.stringify(r.body)}`);
      tokens[who] = r.body.data.accessToken;
    }
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // ------------------------------------------------------------------ admin rules

  it('admin: one AHA exercise, a Monday-to-Sunday week, one per grade and week; scheduled = editable, live = close only, closed = final', async () => {
    const week = upcomingWeek();
    const later = new Date(week.start.getTime() + 14 * 86_400_000 + 3 * 3_600_000); // a day of the week after next
    // Not a week already running, nor several exercises, nor a non-AHA one, nor none; the end is never sent.
    const past = await admin.post('/weekly_challenges', { title: 'Past', weekStartDate: inMinutes(-3 * 1440), status: 0, exerciseIds: [ex.aha] });
    expect(past.body.errors.weekStartDate[0]).toMatch(/not started yet/);
    expect((await admin.post('/weekly_challenges', { title: 'End', weekEndDate: inMinutes(9 * 1440), status: 0, exerciseIds: [ex.aha] })).body.errors.weekEndDate[0]).toMatch(/set from the week/);
    expect((await admin.post('/weekly_challenges', { title: 'Two', status: 0, exerciseIds: [ex.aha, ex.ahaBlank] })).body.errors.exerciseIds[0]).toMatch(/choose only one/);
    expect((await admin.post('/weekly_challenges', { title: 'Plain', status: 0, exerciseIds: [ex.e1] })).body.errors.exerciseIds[0]).toMatch(/Only an AHA exercise/);
    expect((await admin.post('/weekly_challenges', { title: 'None', status: 0 })).body.errors.exerciseIds[0]).toMatch(/Choose the AHA exercise/);

    // A Draft with no week sent gets the upcoming one, and its curriculum from the exercise.
    const draft = await admin.post('/weekly_challenges', { title: 'AHA week', status: 0, exerciseIds: [ex.ahaBlank] });
    expect([draft.status, draft.body.errors]).toEqual([201, undefined]);
    const id = draft.body.data.id;
    const row = async (cid = id) => (await q(`SELECT week_start_date, week_end_date, category_id, unit_id, lesson_id, status, exercise_ids::text[] AS ids FROM weekly_challenges WHERE id = ${cid}`))[0];
    const r1 = await row();
    expect([new Date(r1.week_start_date).getTime(), new Date(r1.week_end_date).getTime()]).toEqual([week.start.getTime(), week.end.getTime()]);
    expect([Number(r1.category_id), Number(r1.unit_id), Number(r1.lesson_id), r1.ids]).toEqual([1, 1, 2, [String(ex.ahaBlank)]]);
    // It cannot be published without the question; another AHA exercise can be picked.
    const blank = await admin.put(`/weekly_challenges/${id}`, { status: 1 });
    expect([blank.status, blank.body.errors?.status?.[0]]).toEqual([422, expect.stringMatching(/no question yet/)]);
    expect((await admin.put(`/weekly_challenges/${id}`, { exerciseIds: [ex.aha] })).status).toBe(200);
    expect((await admin.put(`/weekly_challenges/${id}`, { status: 1 })).status).toBe(200);

    // Scheduled (published, its week not started): still editable — name, week (any day of it gives Monday to Sunday), exercise.
    expect((await admin.put(`/weekly_challenges/${id}`, { title: 'AHA week renamed' })).status).toBe(200);
    expect((await admin.put(`/weekly_challenges/${id}`, { weekStartDate: later.toISOString() })).status).toBe(200);
    expect(new Date((await row()).week_start_date).getTime()).toBe(week.start.getTime() + 14 * 86_400_000);
    expect((await admin.put(`/weekly_challenges/${id}`, { weekStartDate: week.start.toISOString(), title: 'AHA week' })).status).toBe(200);
    expect((await admin.put(`/weekly_challenges/${id}`, { exerciseIds: [ex.aha] })).status).toBe(200);

    // The admin's lists: the grade's units with AHA exercises; the unit's AHA exercises and the weeks, the taken one marked.
    const unit = await http().get('/admin/api/weekly-challenge-exercises/unit/1').set('Authorization', `Bearer ${adminToken}`);
    expect(unit.body.exercises.map((e: any) => e.id).sort()).toEqual([ex.aha, ex.ahaBlank].sort());
    expect(unit.body.weeks).toHaveLength(8);
    expect(unit.body.weeks[0].taken).toMatchObject({ id, status: 1 });
    expect(unit.body.weeks.slice(1).every((w: any) => w.taken === null)).toBe(true);
    const units = await http().get('/admin/api/weekly-challenge-exercises/units?gradeId=1').set('Authorization', `Bearer ${adminToken}`);
    expect(units.body).toEqual([{ id: 1, name: 'Fractions', path: 'Math › Math 6 › Number', aha: 2 }]);

    // One per grade and week: the taken week is refused; a later week of the same grade is fine (and a Draft can be deleted).
    const second = await admin.post('/weekly_challenges', { title: 'Second', status: 0, exerciseIds: [ex.aha] });
    expect([second.status, second.body.errors?.exerciseIds?.[0]]).toEqual([422, expect.stringMatching(/already has a weekly challenge for this week/)]);
    const next = await admin.post('/weekly_challenges', { title: 'Next week', weekStartDate: later.toISOString(), status: 0, exerciseIds: [ex.aha] });
    expect(next.status).toBe(201);
    expect((await admin.put(`/weekly_challenges/${next.body.data.id}`, { weekStartDate: week.start.toISOString() })).body.errors.exerciseIds[0]).toMatch(/already has a weekly challenge/);
    expect((await admin.del(`/weekly_challenges/${next.body.data.id}`)).status).toBeLessThan(300);

    // Its week starts: it is live by itself, then frozen — no edit, no other week or end, no other exercise, not back to Draft,
    // not deleted. Closing only.
    await x(`UPDATE weekly_challenges SET week_start_date = (now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE id = ${id}`);
    expect((await appApi('ana').get('/weekly-challenges')).body.data.challenges.map((c: any) => c.id)).toContain(id);
    expect((await admin.put(`/weekly_challenges/${id}`, { title: 'Nope' })).body.errors.title[0]).toMatch(/cannot be changed once/);
    expect((await admin.put(`/weekly_challenges/${id}`, { weekStartDate: later.toISOString() })).body.errors.weekStartDate[0]).toMatch(/live or closed/);
    expect((await admin.put(`/weekly_challenges/${id}`, { weekEndDate: inMinutes(9 * 1440) })).status).toBe(422);
    expect((await admin.put(`/weekly_challenges/${id}`, { exerciseIds: [ex.ahaBlank] })).body.errors.exerciseIds[0]).toMatch(/live or closed/);
    expect((await admin.put(`/weekly_challenges/${id}`, { status: 0 })).body.errors.status[0]).toMatch(/only move from published to closed/);
    expect((await admin.del(`/weekly_challenges/${id}`)).status).toBeGreaterThanOrEqual(400);
    expect((await admin.put(`/weekly_challenges/${id}`, { status: 2 })).status).toBe(200);
    // Closed: final, not deleted, and its grade keeps the week (no replacement).
    expect((await admin.put(`/weekly_challenges/${id}`, { status: 1 })).body.errors.status[0]).toMatch(/closed/);
    expect((await admin.del(`/weekly_challenges/${id}`)).status).toBeGreaterThanOrEqual(400);
    const replacement = await admin.post('/weekly_challenges', { title: 'Replacement', status: 0, exerciseIds: [ex.aha] });
    expect(replacement.body.errors.exerciseIds[0]).toMatch(/already has a weekly challenge for this week \(“AHA week”, closed\)/);
    expect((await appApi('ana').get('/weekly-challenges')).body.data.challenges.map((c: any) => c.id)).not.toContain(id);
  });

  // ------------------------------------------------------------------ list, start, play

  let a1 = 0;
  it('lists the live challenges of the student\'s country, one or several a week', async () => {
    a1 = await liveChallenge('Week A', [ex.e1, ex.e2, ex.e3]);
    const second = await liveChallenge('Week A bis', [ex.e2]);
    const r = await appApi('ana').get('/weekly-challenges');
    expect(r.status).toBe(200);
    const mine = r.body.data.challenges.filter((c: any) => [a1, second].includes(c.id));
    expect(mine.map((c: any) => [c.title, c.exerciseCount, c.availability, c.canStart, c.attempt])).toEqual(
      expect.arrayContaining([['Week A', 3, 'AVAILABLE', true, null], ['Week A bis', 1, 'AVAILABLE', true, null]]),
    );
    expect((await appApi('hu').get('/weekly-challenges')).body.data.challenges).toEqual([]);
    expect((await appApi('hu').post(`/weekly-challenges/${a1}/sessions`)).status).toBe(404);
  });

  it('shows a student only the challenges of their country and grade; several can be live at once', async () => {
    const now = "(now() AT TIME ZONE 'UTC')";
    const grade7 = async (title: string) =>
      Number((await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
        VALUES ('${title}', 1, 2, 1, 1, 1, 1, 1, ${now} - interval '1 minute', ${now} + interval '3 days', 1, ARRAY[${ex.e1}, ${ex.e2}]::bigint[], ${now}, ${now}) RETURNING id`))[0].id);
    const g7a = await grade7('Grade 7 sprint');
    const g7b = await grade7('Grade 7 marathon');
    const seven = (await appApi('g7').get('/weekly-challenges')).body.data.challenges.map((c: any) => c.id);
    expect(seven.sort()).toEqual([g7a, g7b].sort());
    const six = (await appApi('ana').get('/weekly-challenges')).body.data.challenges.map((c: any) => c.id);
    expect(six).toContain(a1);
    expect(six).not.toContain(g7a);
    // Another grade answers like a missing challenge, both ways; the student's own grade starts.
    expect((await appApi('ana').post(`/weekly-challenges/${g7a}/sessions`)).body.code).toBe('NOT_FOUND');
    expect((await appApi('g7').post(`/weekly-challenges/${a1}/sessions`)).body.code).toBe('NOT_FOUND');
    expect((await appApi('g7').post(`/weekly-challenges/${g7a}/sessions`)).status).toBe(201);
    expect((await appApi('g7').post(`/weekly-challenges/${g7b}/sessions`)).status).toBe(201);
  });

  it('starts once (201), resumes (200), plays in order with retries and XP 10 / 5, replays a requestId, and completes', async () => {
    const start = await appApi('ana').post(`/weekly-challenges/${a1}/sessions`);
    expect(start.status).toBe(201);
    const s = start.body.data.session;
    expect(s).toMatchObject({ status: 'started', challengeId: a1, timeLimitSeconds: 300, countsForProgress: false, progress: { total: 3, answered: 0 } });
    expect(s.remainingSeconds).toBeGreaterThan(290);
    expect(start.body.data.exercises.map((e: any) => e.exerciseId)).toEqual([ex.e1, ex.e2, ex.e3]);
    const again = await appApi('ana').post(`/weekly-challenges/${a1}/sessions`);
    expect([again.status, again.body.data.session.sessionId, again.body.data.session.resumed]).toEqual([200, s.sessionId, true]);

    // Not the current exercise; hint before a wrong answer.
    expect((await answer('ana', s.sessionId, ex.e2)).body.code).toBe('NOT_CURRENT_EXERCISE');
    expect((await act('ana', s.sessionId, ex.e1, 'hint')).body.code).toBe('RETRY_REQUIRED');
    // e1 right first time (10), with the same requestId twice: one XP.
    const body = { requestId: randomUUID(), answer: await answerOf('ana', s.sessionId, ex.e1) };
    const first = await appApi('ana').post(`/weekly-challenge-sessions/${s.sessionId}/exercises/${ex.e1}/answer`, body);
    const repeat = await appApi('ana').post(`/weekly-challenge-sessions/${s.sessionId}/exercises/${ex.e1}/answer`, body);
    expect([first.body.data.result, first.body.data.xpAwarded]).toEqual(['correct', 10]);
    expect(repeat.body.data).toEqual(first.body.data);
    // e2 wrong, hint, right (5); e3 wrong then skip.
    expect((await answer('ana', s.sessionId, ex.e2, false)).body.data.result).toBe('wrong');
    expect((await act('ana', s.sessionId, ex.e2, 'hint')).body.data.hint).toBe('Think');
    expect((await answer('ana', s.sessionId, ex.e2)).body.data.xpAwarded).toBe(5);
    await answer('ana', s.sessionId, ex.e3, false);
    const last = (await act('ana', s.sessionId, ex.e3, 'skip')).body.data;
    // Completed, but with a Skip: not "completed correctly", so it does not count toward the Weekly Shadow (consecutive rule).
    expect(last.session).toMatchObject({ status: 'completed', endedReason: 'completed', countsForProgress: false, xpEarned: 15, remainingSeconds: 0 });

    // Rails rows: the session completed, one attempt per exercise with its XP, the XP events once.
    const [row] = await q(`SELECT status, completed_at IS NOT NULL AS done FROM weekly_challenge_sessions WHERE id = ${s.sessionId}`);
    expect(row).toEqual({ status: 1, done: true });
    const attempts = await q(`SELECT status, is_retry, xp_earned FROM weekly_challenge_attempts WHERE weekly_challenge_session_id = ${s.sessionId} ORDER BY id`);
    expect(attempts).toEqual([{ status: 0, is_retry: false, xp_earned: 10 }, { status: 1, is_retry: true, xp_earned: 5 }, { status: 3, is_retry: true, xp_earned: 0 }]);
    const [{ total_xp }] = await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.ana}`);
    expect(total_xp).toBe(15);
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points WHERE account_id = ${accountIds.ana} AND metadata->>'competition_type' = 'weekly_challenge'`);
    expect(n).toBe(2);

    // Attempted once: starting again answers ALREADY_ATTEMPTED; acting on it SESSION_CLOSED.
    const third = await appApi('ana').post(`/weekly-challenges/${a1}/sessions`);
    expect([third.status, third.body.code, third.body.errors.endedReason]).toEqual([409, 'ALREADY_ATTEMPTED', ['completed']]);
    expect((await answer('ana', s.sessionId, ex.e1)).body.code).toBe('SESSION_CLOSED');
    const list = (await appApi('ana').get('/weekly-challenges')).body.data.challenges.find((c: any) => c.id === a1);
    expect(list).toMatchObject({ canStart: false, canResume: false, attempt: { status: 'completed', completed: true } });
  });

  it('an active Shield multiplies the XP credited; the attempt keeps the base XP', async () => {
    const now = "(now() AT TIME ZONE 'UTC')";
    const boosted = await liveChallenge('Week boosted', [ex.e1]);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (90, 'Boost', 'c', 3, 1, 'days', false, ${now}, ${now})`);
    await x(`INSERT INTO account_shields (account_id, shield_id, unlocked_at, active, activated_at, active_until, xp_multiplier, created_at, updated_at)
      VALUES (${accountIds.dan}, 90, ${now}, true, ${now}, ${now} + interval '1 hour', 3, ${now}, ${now})`);
    const totalOf = async () => (await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.dan}`))[0].total_xp;
    const before = await totalOf();
    const { sessionId } = (await appApi('dan').post(`/weekly-challenges/${boosted}/sessions`)).body.data.session;
    const r = (await answer('dan', sessionId, ex.e1)).body.data;
    expect(r).toMatchObject({ result: 'correct', xpAwarded: 10, xpCredited: 30, session: { status: 'completed', xpEarned: 10 } });
    expect(await totalOf()).toBe(before + 30);
    expect(await q(`SELECT xp_earned FROM weekly_challenge_attempts WHERE weekly_challenge_session_id = ${sessionId}`)).toEqual([{ xp_earned: 10 }]);
    await x(`DELETE FROM account_shields WHERE account_id = ${accountIds.dan}`);
    await x(`UPDATE weekly_challenges SET week_end_date = ${now} - interval '1 minute' WHERE id = ${boosted}`);
    await x(`DELETE FROM weekly_challenge_attempts WHERE weekly_challenge_session_id = ${sessionId}`);
    await x(`DELETE FROM weekly_challenge_session_items WHERE weekly_challenge_session_id = ${sessionId}`);
    await x(`DELETE FROM weekly_challenge_sessions WHERE id = ${sessionId}`);
  });

  it('two starts at once make one session; leaving (exit) is final and does not count', async () => {
    const [r1, r2] = await Promise.all([appApi('ben').post(`/weekly-challenges/${a1}/sessions`), appApi('ben').post(`/weekly-challenges/${a1}/sessions`)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(r1.body.data.session.sessionId).toBe(r2.body.data.session.sessionId);
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM weekly_challenge_sessions WHERE account_id = ${accountIds.ben} AND weekly_challenge_id = ${a1}`);
    expect(n).toBe(1);
    const id = r1.body.data.session.sessionId;
    await answer('ben', id, ex.e1);
    const exit = await appApi('ben').post(`/weekly-challenge-sessions/${id}/exit`);
    expect(exit.body.data).toMatchObject({ status: 'exited', endedReason: 'exited', countsForProgress: false, xpEarned: 10 });
    expect((await appApi('ben').post(`/weekly-challenge-sessions/${id}/exit`)).body.code).toBe('SESSION_CLOSED');
    expect((await appApi('ben').post(`/weekly-challenges/${a1}/sessions`)).body.code).toBe('ALREADY_ATTEMPTED');
  });

  it('5 minutes of active time: paused time never counts, the session resumes with its time; past them the action is not taken (time_up)', async () => {
    const id = (await appApi('cid').post(`/weekly-challenges/${a1}/sessions`)).body.data.session.sessionId;
    // 100 s on the first exercise.
    await x(`UPDATE weekly_challenge_sessions SET last_activity_at = last_activity_at - interval '100 seconds' WHERE id = ${id}`);
    await answer('cid', id, ex.e1);
    const paused = (await appApi('cid').post(`/weekly-challenge-sessions/${id}/pause`)).body.data;
    expect(paused.paused).toBe(true);
    expect(paused.remainingSeconds).toBeLessThanOrEqual(200);
    expect(paused.remainingSeconds).toBeGreaterThan(190);
    // Paused: actions wait for start; a day away counts nothing.
    expect((await answer('cid', id, ex.e2)).body.code).toBe('SESSION_PAUSED');
    await x(`UPDATE weekly_challenge_sessions SET started_at = started_at - interval '1 day', last_activity_at = last_activity_at - interval '1 day', paused_at = paused_at - interval '1 day' WHERE id = ${id}`);
    const resumed = (await appApi('cid').post(`/weekly-challenges/${a1}/sessions`)).body.data.session;
    expect(resumed).toMatchObject({ resumed: true, paused: false });
    expect(resumed.remainingSeconds).toBe(paused.remainingSeconds);
    // App closed without a pause call, opened again an hour later: 60 s of that hour count.
    await x(`UPDATE weekly_challenge_sessions SET last_activity_at = last_activity_at - interval '1 hour' WHERE id = ${id}`);
    const back = (await appApi('cid').post(`/weekly-challenges/${a1}/sessions`)).body.data.session;
    expect(back.remainingSeconds).toBe(paused.remainingSeconds - 60);
    // The answer keys first, then more than the time left on the exercise: the action is not taken.
    const keys = await answerOf('cid', id, ex.e2);
    await x(`UPDATE weekly_challenge_sessions SET last_activity_at = last_activity_at - interval '200 seconds' WHERE id = ${id}`);
    const late = (await act('cid', id, ex.e2, 'answer', { answer: keys })).body;
    expect(late).toMatchObject({ data: { result: 'time_up', xpAwarded: 0, session: { status: 'timeout', endedReason: 'time_limit', remainingSeconds: 0, countsForProgress: false, xpEarned: 10 } } });
    const [used] = await q(`SELECT SUM(time_spent_seconds)::int AS s FROM weekly_challenge_session_items WHERE weekly_challenge_session_id = ${id}`);
    expect(used.s).toBe(300);
    expect((await appApi('cid').post(`/weekly-challenges/${a1}/sessions`)).body.code).toBe('ALREADY_ATTEMPTED');
  });

  it('the live window ends the session on its own, even with minutes left, and the challenge disappears at its end', async () => {
    const w = await liveChallenge('Short window', [ex.e1, ex.e2]);
    const id = (await appApi('dan').post(`/weekly-challenges/${w}/sessions`)).body.data.session.sessionId;
    await answer('dan', id, ex.e1);
    const keys = await answerOf('dan', id, ex.e2);
    await x(`UPDATE weekly_challenges SET week_end_date = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE id = ${w}`);
    const r = (await act('dan', id, ex.e2, 'answer', { answer: keys })).body;
    expect(r).toMatchObject({ data: { result: 'challenge_ended', session: { status: 'timeout', endedReason: 'window_ended', xpEarned: 10 } } });
    expect((await appApi('dan').get('/weekly-challenges')).body.data.challenges.map((c: any) => c.id)).not.toContain(w);
    const late = await appApi('ben').post(`/weekly-challenges/${w}/sessions`);
    expect([late.status, late.body.code, late.body.errors.reason]).toEqual([409, 'CHALLENGE_NOT_AVAILABLE', ['ended']]);
  });

  it('closing a challenge in the admin ends the sessions in progress at once; nobody can start or resume it', async () => {
    const c = await liveChallenge('To close', [ex.e1, ex.e2]);
    const id = (await appApi('dan').post(`/weekly-challenges/${c}/sessions`)).body.data.session.sessionId;
    await answer('dan', id, ex.e1);
    expect((await admin.put(`/weekly_challenges/${c}`, { status: 2 })).status).toBe(200);
    const [row] = await q(`SELECT status, ended_reason FROM weekly_challenge_sessions WHERE id = ${id}`);
    expect(row).toEqual({ status: 2, ended_reason: 'challenge_closed' });
    const view = (await appApi('dan').get(`/weekly-challenge-sessions/${id}`)).body.data;
    expect(view.session).toMatchObject({ status: 'timeout', endedReason: 'challenge_closed', xpEarned: 10, progress: { answered: 1 } });
    expect((await appApi('dan').post(`/weekly-challenges/${c}/sessions`)).body.code).toBe('ALREADY_ATTEMPTED');
    expect((await appApi('ben').post(`/weekly-challenges/${c}/sessions`)).body.errors.reason).toEqual(['closed']);
  });

  // ------------------------------------------------------------------ monthly progress and Shadow

  it('old monthly rule (weeks before the consecutive rule): completed challenges only, each once; 2 = a Shadow; claims are safe; unclaimed ones carry over', async () => {
    // ana completed Week A; incomplete sessions (ben, cid, dan) count nothing.
    expect((await appApi('ana').get('/weekly-challenges/progress')).body.data).toMatchObject({ completedChallenges: 1, progressToNextShadow: 0, shadowsEarned: 0, canClaim: false });
    expect((await appApi('ben').get('/weekly-challenges/progress')).body.data.completedChallenges).toBe(0);
    expect((await appApi('ana').post('/weekly-challenges/shadow')).body.code).toBe('SHADOW_NOT_EARNED');

    // A second completed challenge (3 exercises in one, 1 in the other: still 2): a Shadow to claim.
    const b = await liveChallenge('Week B', [ex.e1]);
    await complete('ana', b);
    const p = (await appApi('ana').get('/weekly-challenges/progress')).body.data;
    expect(p).toMatchObject({ completedChallenges: 2, progressToNextShadow: 0, shadowsEarned: 1, shadowsClaimed: 0, unclaimedShadows: 1, canClaim: true });
    // Two claims at once: one Shadow.
    const [c1, c2] = await Promise.all([appApi('ana').post('/weekly-challenges/shadow'), appApi('ana').post('/weekly-challenges/shadow')]);
    expect([c1.status, c2.status].sort()).toEqual([200, 409]);
    const won = c1.status === 200 ? c1.body.data : c2.body.data;
    expect(won).toMatchObject({ reward: 'shadow', shadow: { name: 'Bolt' }, progress: { shadowsClaimed: 1, unclaimedShadows: 0, canClaim: false } });
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM account_shadows WHERE account_id = ${accountIds.ana}`);
    expect(n).toBe(1);

    // Carry-over: two challenges completed last month, never claimed, stay claimable this month.
    const old1 = await liveChallenge('Old 1', [ex.e1]);
    const old2 = await liveChallenge('Old 2', [ex.e1]);
    await complete('ben', old1);
    await complete('ben', old2);
    await x(`UPDATE weekly_challenge_sessions SET completed_at = completed_at - interval '40 days' WHERE account_id = ${accountIds.ben} AND status = 1`);
    const carried = (await appApi('ben').get('/weekly-challenges/progress')).body.data;
    expect(carried).toMatchObject({ completedChallenges: 0, shadowsEarned: 1, unclaimedShadows: 1, canClaim: true });
    // Every Shadow already unlocked by ben? No: ben gets Bolt too (each student has their own); then 50 XP for a later one.
    expect((await appApi('ben').post('/weekly-challenges/shadow')).body.data).toMatchObject({ reward: 'shadow', progress: { unclaimedShadows: 0 } });
    expect((await appApi('ben').post('/weekly-challenges/shadow')).body.code).toBe('SHADOW_NOT_EARNED');
  });

  it('Weekly Shadow: two consecutive challenges completed correctly (a retry counts); a missed or incorrect one resets; claimed once', async () => {
    process.env.WEEKLY_SHADOW_RULE_FROM = '2000-01-03T18:30:00Z';
    const now = "(now() AT TIME ZONE 'UTC')";
    const grade8 = async (title: string) =>
      Number((await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
        VALUES ('${title}', 1, 3, 1, 1, 1, 1, 1, ${now} - interval '1 minute', ${now} + interval '6 days', 1, ARRAY[${ex.e1}]::bigint[], ${now}, ${now}) RETURNING id`))[0].id);
    /** Its week is over: moved back `days` days. */
    const back = (id: number, days: number) => x(`UPDATE weekly_challenges SET week_start_date = week_start_date - interval '${days} days', week_end_date = week_end_date - interval '${days} days' WHERE id = ${id}`);
    const progress = async () => (await appApi('eve').get('/weekly-challenges/progress')).body.data;
    const results = async () => (await progress()).recent.map((r: any) => r.result);

    // 1. Right at once: 1 of 2.
    const c1 = await grade8('W1');
    await complete('eve', c1);
    expect(await progress()).toMatchObject({ rule: 'TWO_CONSECUTIVE_CORRECT', progressToNextShadow: 1, shadowsEarned: 0, canClaim: false });
    await back(c1, 28);
    // 2. Right after a retry: it counts, 2 in a row = a Shadow.
    const c2 = await grade8('W2');
    const s2 = (await appApi('eve').post(`/weekly-challenges/${c2}/sessions`)).body.data.session;
    await answer('eve', s2.sessionId, ex.e1, false);
    const done2 = (await answer('eve', s2.sessionId, ex.e1)).body.data.session;
    expect(done2).toMatchObject({ status: 'completed', countsForProgress: true });
    expect(await progress()).toMatchObject({ progressToNextShadow: 0, shadowsEarned: 1, unclaimedShadows: 1, canClaim: true });
    await back(c2, 21);
    // 3. Live and not played yet: pending, nothing changes; its week ends unplayed: missed.
    const c3 = await grade8('W3');
    expect(await results()).toEqual(['CORRECT', 'CORRECT', 'PENDING']);
    await back(c3, 14);
    // 4. Right, then 5. the Solution: incorrect, the progress resets (the missed week reset it too).
    const c4 = await grade8('W4');
    await complete('eve', c4);
    expect(await progress()).toMatchObject({ progressToNextShadow: 1 });
    await back(c4, 7);
    const c5 = await grade8('W5');
    const s5 = (await appApi('eve').post(`/weekly-challenges/${c5}/sessions`)).body.data.session;
    await answer('eve', s5.sessionId, ex.e1, false);
    const done5 = (await act('eve', s5.sessionId, ex.e1, 'solution')).body.data.session;
    expect(done5).toMatchObject({ status: 'completed', countsForProgress: false });
    const p5 = await progress();
    expect(p5.recent.map((r: any) => [r.challengeId, r.result])).toEqual([[c1, 'CORRECT'], [c2, 'CORRECT'], [c3, 'MISSED'], [c4, 'CORRECT'], [c5, 'INCORRECT']]);
    expect(p5).toMatchObject({ progressToNextShadow: 0, shadowsEarned: 1, unclaimedShadows: 1 });
    // The claim: once, the next Shadow; then nothing left.
    expect((await appApi('eve').post('/weekly-challenges/shadow')).body.data).toMatchObject({ reward: 'shadow', progress: { shadowsClaimed: 1, unclaimedShadows: 0, canClaim: false } });
    expect((await appApi('eve').post('/weekly-challenges/shadow')).body.code).toBe('SHADOW_NOT_EARNED');
    // Another grade's challenges never count (grade 7's are not in eve's list).
    expect(p5.recent.every((r: any) => [c1, c2, c3, c4, c5].includes(r.challengeId))).toBe(true);
    process.env.WEEKLY_SHADOW_RULE_FROM = RULE_FROM_FAR_FUTURE;
  });

  it('sharing: an exercise image and the result, 10 XP once each (no cap); a retry is answered once; wrong flow, session or exercise refused', async () => {
    const c = await liveChallenge('Share week', [ex.e1, ex.e2]);
    const s = (await appApi('ben').post(`/weekly-challenges/${c}/sessions`)).body.data.session;
    const share = (body: object) => appApi('ben').post('/shares', { requestId: randomUUID(), flow: 'weekly_challenge', sessionId: s.sessionId, ...body });
    const xp = async () => (await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.ben}`))[0].total_xp;
    // The result only once the session is finished.
    expect((await share({ type: 'RESULT' })).body.code).toBe('SESSION_NOT_COMPLETED');
    const before = await xp();
    // An exercise image: 10 XP once; the same image again is saved without XP; another exercise: 10 more.
    const requestId = randomUUID();
    const first = await appApi('ben').post('/shares', { requestId, type: 'EXERCISE_IMAGE', flow: 'weekly_challenge', sessionId: s.sessionId, exerciseId: ex.e1 });
    expect([first.status, first.body.data]).toEqual([200, expect.objectContaining({ rewarded: true, alreadyRewarded: false, xpAwarded: 10, xpCredited: 10, replayed: false, exerciseId: ex.e1 })]);
    const retry = await appApi('ben').post('/shares', { requestId, type: 'EXERCISE_IMAGE', flow: 'weekly_challenge', sessionId: s.sessionId, exerciseId: ex.e1 });
    expect(retry.body.data).toMatchObject({ shareId: first.body.data.shareId, rewarded: true, replayed: true });
    expect((await appApi('ben').post('/shares', { requestId, type: 'RESULT', flow: 'weekly_challenge', sessionId: s.sessionId })).body.code).toBe('REQUEST_ID_REUSED');
    expect((await share({ type: 'EXERCISE_IMAGE', exerciseId: ex.e1 })).body.data).toMatchObject({ rewarded: false, alreadyRewarded: true, xpAwarded: 0 });
    // Two at once for the second exercise: one reward.
    const both = await Promise.all([share({ type: 'EXERCISE_IMAGE', exerciseId: ex.e2 }), share({ type: 'EXERCISE_IMAGE', exerciseId: ex.e2 })]);
    expect(both.map((r) => r.body.data.rewarded).sort()).toEqual([false, true]);
    // Not in the session, another flow's session, someone else's session.
    expect((await share({ type: 'EXERCISE_IMAGE', exerciseId: ex.e3 })).status).toBe(404);
    expect((await appApi('ben').post('/shares', { requestId: randomUUID(), type: 'RESULT', flow: 'training_arena', sessionId: s.sessionId })).status).toBe(404);
    expect((await appApi('cid').post('/shares', { requestId: randomUUID(), type: 'EXERCISE_IMAGE', flow: 'weekly_challenge', sessionId: s.sessionId, exerciseId: ex.e1 })).status).toBe(404);
    // The result once finished: 10 XP once, as often as shared.
    await answer('ben', s.sessionId, ex.e1);
    await answer('ben', s.sessionId, ex.e2);
    const results = [await share({ type: 'RESULT' }), await share({ type: 'RESULT' }), await share({ type: 'RESULT' })];
    expect(results.map((r) => r.body.data.rewarded)).toEqual([true, false, false]);
    expect(await xp()).toBe(before + 30 + 20); // 3 shares rewarded + 2 right answers
    // Rails rows: every share saved (6 here), the rewarded ones with their XP event (competition_*_shared, socializer).
    const rows = await q(`SELECT r.share_record_type AS t, r.flow_type, r.challenge_type, r.weekly_challenge_id::int AS w, e.key FROM share_records r
      LEFT JOIN bx_block_educational_gamification_accounts_event_points ap ON ap.id = r.account_event_point_id
      LEFT JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE r.account_id = ${accountIds.ben} ORDER BY r.id`);
    expect(rows).toHaveLength(7);
    expect(rows.every((r: any) => r.flow_type === 1 && r.challenge_type === 1 && r.w === c)).toBe(true);
    expect(rows.filter((r: any) => r.key).map((r: any) => [r.t, r.key])).toEqual([[0, 'competition_question_shared'], [0, 'competition_question_shared'], [1, 'competition_scorecard_shared']]);
  });

  it('pausing and resuming never lose time: each pause keeps the active time left, and the start time never moves', async () => {
    const p = await liveChallenge('Pause twice', [ex.e1, ex.e2]);
    const first = (await appApi('hu').post(`/weekly-challenges/${p}/sessions`)).status; // another country: not found
    expect(first).toBe(404);
    const s = (await appApi('ben').post(`/weekly-challenges/${p}/sessions`)).body.data.session;
    const [before] = await q(`SELECT started_at FROM weekly_challenge_sessions WHERE id = ${s.sessionId}`);
    let remaining = s.remainingSeconds;
    for (let i = 0; i < 3; i++) {
      // 20 s on screen, then paused for 10 minutes.
      await x(`UPDATE weekly_challenge_sessions SET last_activity_at = last_activity_at - interval '20 seconds' WHERE id = ${s.sessionId}`);
      const paused = (await appApi('ben').post(`/weekly-challenge-sessions/${s.sessionId}/pause`)).body.data;
      await x(`UPDATE weekly_challenge_sessions SET last_activity_at = last_activity_at - interval '10 minutes', paused_at = paused_at - interval '10 minutes' WHERE id = ${s.sessionId}`);
      const resumed = (await appApi('ben').post(`/weekly-challenges/${p}/sessions`)).body.data.session;
      expect(paused.remainingSeconds).toBe(remaining - 20);
      expect(resumed.remainingSeconds).toBe(paused.remainingSeconds);
      remaining = resumed.remainingSeconds;
    }
    const [after] = await q(`SELECT started_at FROM weekly_challenge_sessions WHERE id = ${s.sessionId}`);
    expect(new Date(after.started_at).getTime()).toBe(new Date(before.started_at).getTime());
    expect(remaining).toBe(s.remainingSeconds - 60);
  });

  it('closing or expiry keeps answers and XP, never marks an incomplete session completed, and leaves completed ones as they are', async () => {
    const c = await liveChallenge('Close keeps', [ex.e1, ex.e2, ex.e3]);
    const s = (await appApi('cid').post(`/weekly-challenges/${c}/sessions`)).body.data.session;
    await answer('cid', s.sessionId, ex.e1);
    await answer('cid', s.sessionId, ex.e2, false);
    const [{ total_xp: xpBefore }] = await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.cid}`);
    expect((await admin.put(`/weekly_challenges/${c}`, { status: 2 })).status).toBe(200);
    const view = (await appApi('cid').get(`/weekly-challenge-sessions/${s.sessionId}`)).body.data;
    expect(view.session).toMatchObject({ status: 'timeout', endedReason: 'challenge_closed', countsForProgress: false, xpEarned: 10 });
    expect(view.exercises.map((e: any) => [e.state, e.xpAwarded])).toEqual([['correct', 10], ['retrying', 0], ['pending', 0]]);
    const [{ total_xp: xpAfter }] = await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.cid}`);
    expect(xpAfter).toBe(xpBefore);
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM weekly_challenge_attempts WHERE weekly_challenge_session_id = ${s.sessionId}`);
    expect(n).toBe(1);
    // ana completed Week A before: closing it now changes nothing for her.
    const progress = (await appApi('ana').get('/weekly-challenges/progress')).body.data;
    expect((await admin.put(`/weekly_challenges/${a1}`, { status: 2 })).status).toBe(200);
    const [mine] = await q(`SELECT status, ended_reason FROM weekly_challenge_sessions WHERE account_id = ${accountIds.ana} AND weekly_challenge_id = ${a1}`);
    expect(mine).toEqual({ status: 1, ended_reason: 'completed' });
    expect((await appApi('ana').get('/weekly-challenges/progress')).body.data).toEqual(progress);
  });

  it('old Rails sessions: a completed one with its answer counts once, duplicates and unanswered ones do not, old-app claims are respected', async () => {
    const now = "(now() AT TIME ZONE 'UTC')";
    const challenge = async (title: string, status: number) =>
      Number((await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
        VALUES ('${title}', 1, 1, 1, 1, 1, 1, 1, ${now} - interval '1 day', ${now} + interval '5 days', ${status}, ARRAY[${ex.e1}]::bigint[], ${now}, ${now}) RETURNING id`))[0].id);
    const railsSession = async (challengeId: number, status: number, attempt: number | null, claimed = false) => {
      const [{ id }] = await q<{ id: bigint }>(`INSERT INTO weekly_challenge_sessions (account_id, weekly_challenge_id, status, started_at, completed_at, shadow_unlocked, created_at, updated_at)
        VALUES (${accountIds.dan}, ${challengeId}, ${status}, ${now}, ${status === 0 ? 'NULL' : now}, ${claimed}, ${now}, ${now}) RETURNING id`);
      if (attempt != null) await x(`INSERT INTO weekly_challenge_attempts (weekly_challenge_session_id, status, is_retry, retry_count, xp_earned, question_bank_snapshot, created_at, updated_at)
        VALUES (${id}, ${attempt}, ${attempt !== 0}, ${attempt !== 0 ? 1 : 0}, ${attempt === 0 ? 10 : 0}, '{"a":1}', ${now}, ${now})`);
      return Number(id);
    };
    const r1 = await challenge('Rails 1', 1);
    await railsSession(r1, 1, 0); // completed, right answer
    await railsSession(r1, 1, 0); // Rails let a second one through: the same challenge, counted once
    const r2 = await challenge('Rails 2', 2);
    await railsSession(r2, 1, null); // completed without an answer (session_complete): not counted
    const r3 = await challenge('Rails 3', 2);
    await railsSession(r3, 2, 0); // timed out: not counted
    const r4 = await challenge('Rails 4', 2);
    await railsSession(r4, 1, 3); // completed, the question skipped: counted (completed, whatever the score)
    const p = (await appApi('dan').get('/weekly-challenges/progress')).body.data;
    expect(p).toMatchObject({ completedChallenges: 2, shadowsEarned: 1, unclaimedShadows: 1, canClaim: true });
    // A Rails challenge the student already played: 2.0 does not start a second attempt.
    expect((await appApi('dan').post(`/weekly-challenges/${r1}/sessions`)).body.code).toBe('ALREADY_ATTEMPTED');
    // The old app claimed it meanwhile (ShadowsController#unlock marked a session): 2.0 gives nothing more.
    await x(`UPDATE weekly_challenge_sessions SET shadow_unlocked = true WHERE account_id = ${accountIds.dan} AND weekly_challenge_id = ${r2}`);
    expect((await appApi('dan').get('/weekly-challenges/progress')).body.data).toMatchObject({ completedChallenges: 2, shadowsClaimed: 1, unclaimedShadows: 0, canClaim: false });
    expect((await appApi('dan').post('/weekly-challenges/shadow')).body.code).toBe('SHADOW_NOT_EARNED');
  });

  it('answers with the shared app error format and checks the ids', async () => {
    expect((await appApi('ana').get('/weekly-challenge-sessions/999999')).body.code).toBe('NOT_FOUND');
    expect((await appApi('ana').post('/weekly-challenges/abc/sessions')).status).toBe(422);
    expect((await http().get('/api/v1/weekly-challenges')).status).toBe(401);
    // Another student's session answers like a missing one.
    const [{ id }] = await q<{ id: bigint }>(`SELECT id FROM weekly_challenge_sessions WHERE account_id = ${accountIds.ana} ORDER BY id LIMIT 1`);
    expect((await appApi('ben').get(`/weekly-challenge-sessions/${id}`)).status).toBe(404);
  });
});
