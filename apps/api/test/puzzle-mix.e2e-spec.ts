/**
 * End-to-end tests of Puzzle Mix against a real Postgres: runs of several lessons (equal split, fallback, one open run per
 * selection), the Shadow of each lesson once a day (India time, claims at the same time),
 * runs made before change 017, the admin's lesson delete check, and the arena entry the claimed Shadows give. Needs TEST_DATABASE_URL pointing at a throwaway
 * database: the Rails tables are recreated from db/rails-full-schema.sql and every db/changes/<nnn>/up.sql is applied.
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

describeDb('Puzzle Mix (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const accountIds: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const api = (who: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });
  const now = "(now() AT TIME ZONE 'UTC')";

  const startMix = (who: string, lessonIds: number[], restart = false) => api(who).post('/puzzle-mix/sessions', { lessonIds, restart });
  /** Answers the current exercise of a run ("Yes" is right). */
  async function answer(who: string, view: any, right = true) {
    const { sessionId, nextExerciseId, nextPosition } = view.session;
    const item = view.exercises.find((e: any) => e.position === nextPosition);
    const key = item.content.options.find((o: any) => (o.text === 'Yes') === right).key;
    return api(who).post(`/puzzle-mix-sessions/${sessionId}/exercises/${nextExerciseId}/answer`, { requestId: randomUUID(), answer: { optionKeys: [key] } });
  }
  /** A new run of these lessons, won with 5 right answers; `completedAt` (UTC) moves the moment it was completed. */
  async function win(who: string, lessonIds: number[], completedAt?: string) {
    const view = (await startMix(who, lessonIds, true)).body.data;
    let session = view.session;
    while (session.status === 'started') {
      const r = await answer(who, { ...view, session });
      expect([r.status, r.body.message]).toEqual([200, undefined]);
      session = r.body.data.session;
    }
    expect(session).toMatchObject({ status: 'completed', progress: { correct: 5 } });
    if (completedAt) await x(`UPDATE puzzle_mix_sessions SET completed_at = '${completedAt}' WHERE id = ${session.sessionId}`);
    return (await api(who).get(`/puzzle-mix-sessions/${session.sessionId}`)).body.data.session;
  }
  const claim = (who: string, sessionId: number) => api(who).post(`/puzzle-mix-sessions/${sessionId}/shadow`);
  const usedDays = (who: string) =>
    q(`SELECT lesson_id::int AS lesson, shadow_day::text AS day, shadow_reward AS reward FROM puzzle_mix_session_lessons
       WHERE account_id = ${accountIds[who]} AND shadow_day IS NOT NULL ORDER BY shadow_day, lesson_id`);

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
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 9', 1, ${now}, ${now})`);
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Math', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Math 9', 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Algebra', 1, 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at)
             VALUES (1, 'Numbers', 1, 1, 1, 1, 1, ${now}, ${now}), (2, 'Functions', 1, 1, 1, 1, 1, ${now}, ${now})`);
    // Unit 1: lessons 1 to 6 (position = 7 - id for 1 and 2 only, so curriculum order is not id order); 7 in unit 2; 8 in Hungary.
    // Regular Challenge exercises: lessons 1, 2, 3, 6, 7, 8 have 10; lesson 4 has 4; lesson 5 has none.
    const exercises: Record<number, number> = { 1: 10, 2: 10, 3: 10, 4: 4, 5: 0, 6: 10, 7: 10, 8: 10 };
    const position: Record<number, number> = { 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 1, 8: 1 };
    for (const [key, n] of Object.entries(exercises)) {
      const id = Number(key);
      const unit = id === 7 ? 2 : 1;
      const country = id === 8 ? 2 : 1;
      await x(`INSERT INTO bx_block_profile_lessons (id, name, position, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
               VALUES (${id}, 'Lesson ${id}', ${position[id]}, ${unit}, 1, 1, 1, 1, ${country}, now(), now(), ${now}, ${now})`);
      await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
               VALUES (${id}, 'Micro ${id}', ${id}, 1, 1, 1, 1, ${unit}, 1, ${country}, ${now}, ${now})`);
      for (let i = 1; i <= n; i++) {
        const [a] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
          VALUES ('L${id}E${i}', ${id}, ${id}, 1, 1, 1, 1, 1, ${unit}, ${country}, ${now}, ${now}) RETURNING id`);
        const [qb] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
          VALUES (${a.id}, 'L${id}E${i}?', 'Yes it is', 'Think', 2, 'regular', ${now}, ${now}) RETURNING id`);
        const [g] = await q<{ id: bigint }>(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${now}, ${now}) RETURNING id`);
        await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
                 VALUES (${g.id}, 'Yes', true, 1, ${now}, ${now}), (${g.id}, 'No', false, 2, ${now}, ${now})`);
      }
    }
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      (0, 'competition_question_correct_first_attempt', 'Correct', 10, ${now}, ${now}), (0, 'competition_question_correct_after_retry', 'Correct after retry', 5, ${now}, ${now})`);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 0, true, ${now}, ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Speed', 1, ${now}, ${now})`);
    for (let i = 1; i <= 12; i++) await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${i}, 1, 'Shadow ${i}', 't', 'c', ${now} + interval '${i} seconds', ${now})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${now}, ${now})`);
    for (const who of ['ana', 'ben', 'cid', 'dan', 'eva', 'old', 'fay', 'gil']) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
      accountIds[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, first_name, last_name, city, school, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 'First', 'Last', 'Cluj-Napoca', 'School 1', 1, 1, ${now}, ${now})`);
    }

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      if (change.startsWith('017-')) {
        // Rails runs of "old" made before the change: a Shadow of lesson 1 today, one of lesson 2 long ago, one still open.
        await x(`INSERT INTO puzzle_mix_sessions (account_id, lesson_id, status, shadow_unlocked, total_questions, started_at, completed_at, created_at, updated_at) VALUES
          (${accountIds.old}, 1, 1, true, 5, ${now}, ${now}, ${now}, ${now}),
          (${accountIds.old}, 2, 1, true, 5, '2026-03-01', '2026-03-01 22:30', '2026-03-01', '2026-03-01'),
          (${accountIds.old}, 3, 0, false, 0, ${now}, NULL, ${now}, ${now})`);
      }
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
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

  it('change 017: the runs made before get their lesson and the day of their Shadow (India time)', async () => {
    expect(await q(`SELECT lesson_id::int AS lesson, position, (shadow_day = (now() AT TIME ZONE 'Asia/Kolkata')::date) AS today, shadow_day::text AS day, shadow_reward AS reward
                    FROM puzzle_mix_session_lessons WHERE account_id = ${accountIds.old} ORDER BY lesson_id`)).toMatchObject([
      { lesson: 1, position: 1, today: true, reward: 'shadow' },
      { lesson: 2, position: 1, today: false, day: '2026-03-02', reward: 'shadow' },
      { lesson: 3, position: 1, today: null, reward: null },
    ]);
    const { lessons, maxLessons } = (await api('old').get('/puzzle-mix/lessons?unitId=1')).body.data;
    expect(maxLessons).toBe(5);
    expect(lessons.map((l: any) => [l.id, l.available, l.selectable, l.shadowUnlocked, l.shadowUsedToday, !!l.shadowAvailableAt, l.completedRuns])).toEqual([
      [2, true, true, true, false, false, 1],
      [1, true, true, true, true, true, 1],
      [3, true, true, false, false, false, 0],
      [4, false, true, false, false, false, 0],
      [5, false, false, false, false, false, 0],
      [6, true, true, false, false, false, 0],
    ]);
    // Lesson 2 gave its Shadow long ago: it can again. Lesson 1 gave one today. The open Rails run of lesson 3 is ended.
    expect((await win('old', [1])).shadow).toMatchObject({ canClaim: false, blockedReason: 'lesson_today' });
    const two = await win('old', [2, 3]);
    expect(two.shadow.canClaim).toBe(true);
    expect((await claim('old', two.sessionId)).status).toBe(200);
    expect(await q(`SELECT status, ended_reason FROM puzzle_mix_sessions WHERE account_id = ${accountIds.old} AND flow_version IS NULL AND lesson_id = 3`)).toEqual([{ status: 3, ended_reason: 'replaced' }]);
  });

  it('refuses a wrong selection, and answers a status when 10 questions cannot be made', async () => {
    for (const [body, message] of [
      [{}, /list of lesson ids/],
      [{ lessonIds: [] }, /at least one/],
      [{ lessonIds: [1, 2, 3, 4, 5, 6] }, /at most 5/],
      [{ lessonIds: ['x'] }, /lesson ids/],
      [{ lessonIds: [1, 7] }, /same unit/],
    ] as const) {
      const r = await api('ana').post('/puzzle-mix/sessions', body);
      expect([r.status, r.body.code]).toEqual([422, 'VALIDATION_FAILED']);
      expect(JSON.stringify(r.body.errors)).toMatch(message);
    }
    expect((await startMix('ana', [1, 8])).body.code).toBe('NOT_FOUND');
    expect((await startMix('ana', [1, 999])).body.code).toBe('NOT_FOUND');
    const few = await startMix('ana', [4, 5]);
    expect(few.status).toBe(200);
    expect(few.body.data).toMatchObject({ session: null, exercises: [], availability: { availability: 'NOT_ENOUGH_EXERCISES', challengeExercises: 4 } });
    expect(await q(`SELECT count(*)::int AS n FROM puzzle_mix_sessions WHERE account_id = ${accountIds.ana}`)).toEqual([{ n: 0 }]);
  });

  it('splits, falls back, takes turns; the Rails rows say each question\'s lesson', async () => {
    const r = await startMix('ana', [5, 4, 1, 2, 2]);
    expect(r.status).toBe(201);
    const { session, exercises, availability } = r.body.data;
    // Curriculum order 2, 1, 4, 5: shares 3, 3, 2, 2; lesson 5 has nothing, its 2 go to the lesson with the fewest (4), then to the first (2).
    expect(session.lessons.map((l: any) => [l.lessonId, l.planned])).toEqual([[2, 4], [1, 3], [4, 3], [5, 0]]);
    expect(availability.lessons.map((l: any) => l.planned)).toEqual([4, 3, 3, 0]);
    expect(session).toMatchObject({ lessonId: 2, lessonIds: [2, 1, 4, 5] });
    expect(new Set(exercises.slice(0, 3).map((e: any) => e.lessonId)).size).toBe(3);
    const done = (await answer('ana', r.body.data)).body.data;
    expect(done).toMatchObject({ result: 'correct', session: { progress: { correct: 1 } } });
    const [row] = await q(`SELECT (question_bank_snapshot->'attributes'->>'lesson_id')::int AS lesson FROM puzzle_mix_attempts WHERE puzzle_mix_session_id = ${session.sessionId}`);
    expect(row.lesson).toBe(exercises[0].lessonId);
    expect((await api('ana').post(`/puzzle-mix-sessions/${session.sessionId}/pause`)).body.data).toMatchObject({ paused: true, lessonIds: [2, 1, 4, 5] });
    expect((await api('ana').post(`/puzzle-mix-sessions/${session.sessionId}/exit`)).body.data).toMatchObject({ status: 'exited', shadow: { canClaim: false } });
  });

  it('one open run per selection, also when started twice at once; the one-lesson route is the same run', async () => {
    const [a, b] = await Promise.all([startMix('ben', [1, 2]), startMix('ben', [2, 1])]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.session.sessionId).toBe(b.body.data.session.sessionId);
    const one = await api('ben').post('/puzzle-mix/1/sessions');
    expect(one.status).toBe(201);
    const same = await startMix('ben', [1]);
    expect([same.status, same.body.data.session.sessionId, same.body.data.session.resumed]).toEqual([200, one.body.data.session.sessionId, true]);
    const list = (await api('ben').get('/puzzle-mix/lessons?unitId=1')).body.data;
    expect(list.activeSessions).toEqual([{ sessionId: one.body.data.session.sessionId, lessonIds: [1] }, { sessionId: a.body.data.session.sessionId, lessonIds: [1, 2] }]);
    expect(list.lessons.find((l: any) => l.id === 1).activeSessionId).toBe(one.body.data.session.sessionId);
    await startMix('ben', [1, 2], true);
    expect(await q(`SELECT status, ended_reason FROM puzzle_mix_sessions WHERE account_id = ${accountIds.ben} ORDER BY id`)).toEqual([
      { status: 3, ended_reason: 'restarted' },
      { status: 0, ended_reason: null },
      { status: 0, ended_reason: null },
    ]);
    expect((await api('ben').get('/puzzle-mix-sessions/current')).body.data.session.lessonIds).toEqual([2, 1]);
  });

  it('two runs sharing a lesson, claimed at the same time: the shared lesson gives one Shadow', async () => {
    const a = await win('cid', [1]);
    const b = await win('cid', [1]);
    expect([a.shadow.canClaim, b.shadow.canClaim]).toEqual([true, true]);
    const r = await Promise.all([claim('cid', a.sessionId), claim('cid', b.sessionId), claim('cid', a.sessionId), claim('cid', b.sessionId)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409, 409, 409]);
    expect(await q(`SELECT count(*)::int AS n FROM account_shadows WHERE account_id = ${accountIds.cid}`)).toEqual([{ n: 1 }]);
    const lost = r[0].status === 200 || r[2].status === 200 ? b : a;
    const refused = await claim('cid', lost.sessionId);
    expect(refused.body).toMatchObject({ statusCode: 409, code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['lesson_today'] } });
    expect(new Date(refused.body.errors.shadowAvailableAt[0]).getTime()).toBeGreaterThan(Date.now());
    // The database refuses it too.
    await expect(x(`UPDATE puzzle_mix_session_lessons SET shadow_day = (SELECT shadow_day FROM puzzle_mix_session_lessons WHERE account_id = ${accountIds.cid} AND shadow_day IS NOT NULL)
                    WHERE puzzle_mix_session_id = ${lost.sessionId}`)).rejects.toThrow();
    // A mix with an unused lesson still can: only that lesson is used up now.
    const mix = await win('cid', [1, 3]);
    expect(mix.shadow).toMatchObject({ canClaim: true, lessonsUsedToday: [1] });
    expect((await claim('cid', mix.sessionId)).body.data).toMatchObject({ reward: 'shadow' });
    expect((await usedDays('cid')).map((u: any) => u.lesson)).toEqual([1, 3]);
  });

  it('days are India\'s (they turn at 18:30 UTC, all year: no clock change), and a late claim counts for the day the run was completed', async () => {
    const at: Array<[string, string]> = [
      ['2026-03-28 18:29', '2026-03-28'], // 23:59 IST
      ['2026-03-28 18:30', '2026-03-29'], // midnight IST
      ['2026-03-29 18:30', '2026-03-30'], // the same hour after Europe's clock change: India has none
      ['2026-10-24 18:29', '2026-10-24'],
      ['2026-10-24 18:30', '2026-10-25'],
      ['2026-10-25 18:29', '2026-10-25'], // 23:59 IST, the same day as the run before: already used
      ['2026-10-25 18:30', '2026-10-26'],
    ];
    for (const [utc, day] of at) {
      const run = await win('dan', [1], utc);
      const r = await claim('dan', run.sessionId);
      expect([utc, r.status]).toEqual([utc, utc === '2026-10-25 18:29' ? 409 : 200]);
      if (r.status === 409) expect(r.body.errors).toEqual({ reason: ['lesson_today'] }); // that day is over: no time to wait for
      expect((await usedDays('dan')).some((u: any) => u.day === day)).toBe(true);
    }
    expect((await usedDays('dan')).map((u: any) => u.day)).toEqual(['2026-03-28', '2026-03-29', '2026-03-30', '2026-10-24', '2026-10-25', '2026-10-26']);
    // Today's is still there.
    expect((await claim('dan', (await win('dan', [1])).sessionId)).status).toBe(200);
  });

  it('every Shadow unlocked: 50 XP, once a day per student, two claims at once included', async () => {
    await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) SELECT ${accountIds.eva}, id, ${now}, false, ${now}, ${now} FROM shadows`);
    const a = await win('eva', [1]);
    const b = await win('eva', [2]);
    const before = (await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.eva}`))[0].total_xp;
    const r = await Promise.all([claim('eva', a.sessionId), claim('eva', b.sessionId)]);
    expect(r.map((v) => v.status).sort()).toEqual([200, 409]);
    expect(r.find((v) => v.status === 200)!.body.data).toMatchObject({ reward: 'xp', xpAwarded: 50 });
    expect(r.find((v) => v.status === 409)!.body.errors.reason).toEqual(['daily_xp']);
    expect((await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.eva}`))[0].total_xp).toBe(before + 50);
    expect(await usedDays('eva')).toMatchObject([{ reward: 'xp' }]);
    // Tracked once (the refused claim left nothing), with the session it came from; never multiplied.
    const claimed = r.findIndex((v) => v.status === 200);
    expect(await q(`SELECT e.key, ap.xp, ap.accounts_booster_id, ap.metadata FROM bx_block_educational_gamification_accounts_event_points ap
       JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE ap.account_id = ${accountIds.eva} AND e.key = 'shadow_fallback_xp'`)).toEqual([
      { key: 'shadow_fallback_xp', xp: 50, accounts_booster_id: null, metadata: { source: 'app_v2', source_type: 'PuzzleMixSession', source_id: Number([a, b][claimed].sessionId), base_xp: 50 } },
    ]);
  });

  it('claimed Shadows open the Special Arena: with Premium (1000 XP), 4 are not enough, the 5th is; a claim changes no XP', async () => {
    const access = async () => (await api('fay').get('/special-arena/access')).body.data;
    await x(`UPDATE accounts SET total_xp = 2000 WHERE id = ${accountIds.fay}`);
    expect(await access()).toMatchObject({ canEnter: false, reason: 'SHADOWS_REQUIRED', subscription: { learning: true, learningProgress: { xp: 2000, shadows: 0, shadowsNeeded: 5 } } });
    // One lesson, a Shadow a day: the days before today by moving the completion, then today.
    for (let i = 4; i >= 0; i--) {
      const run = await win('fay', [1], new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 19));
      const before = await access();
      expect((await claim('fay', run.sessionId)).body.data).toMatchObject({ reward: 'shadow', xpAwarded: 0 });
      // The same lesson again that day: refused, and not counted.
      if (i === 2) expect((await claim('fay', (await win('fay', [1], new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 19))).sessionId)).status).toBe(409);
      const after = await access();
      expect(after.subscription.learningProgress.shadows).toBe(before.subscription.learningProgress.shadows + 1);
      expect([i, after.canEnter]).toEqual([i, i === 0]);
      if (i !== 2) expect(after.subscription.learningProgress.xp).toBe(before.subscription.learningProgress.xp);
    }
    expect(await access()).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED', usesFreeEntry: false, subscription: { active: true, paid: false, learning: true, learningProgress: { shadows: 5 } } });
    // Claims save what they always saved (the old app's "activated" flag stays off), 10 XP per right answer and nothing else: 6 runs of 5.
    expect(await q(`SELECT DISTINCT active, activated_at FROM account_shadows WHERE account_id = ${accountIds.fay}`)).toEqual([{ active: false, activated_at: null }]);
    expect(await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.fay}`)).toEqual([{ total_xp: 2300 }]);
    // Both conditions together: 5 Shadows with 999 XP (no Premium) do not open it.
    await x(`UPDATE accounts SET total_xp = 999 WHERE id = ${accountIds.fay}`);
    expect(await access()).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED' });
    // Periodic: its 3 free competitions first used up, then Premium (1000 XP, no Shadows needed).
    await x(`UPDATE accounts SET total_xp = 1000, freemium_arena_attempts_count = 3 WHERE id = ${accountIds.fay}`);
    expect((await api('fay').get('/periodic-arena/access')).body.data).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED', usesFreeEntry: false });
  });

  it('a run of one lesson, by its own route, from start to the next day: as before, with the Shadow once a day', async () => {
    const started = await api('gil').post('/puzzle-mix/1/sessions');
    expect(started.status).toBe(201);
    const view = started.body.data;
    expect(view).toMatchObject({ availability: { lessonId: 1, availability: 'AVAILABLE', available: true, challengeExercises: 10 }, session: { lessonId: 1, targetCorrect: 5, progress: { total: 10 } } });
    expect(new Set(view.exercises.map((e: any) => e.exerciseId)).size).toBe(10);
    // A wrong answer (Retry), the hint, then right: 5 XP; Skip only after a wrong answer.
    const { sessionId } = view.session;
    const act = (id: number, action: string) => api('gil').post(`/puzzle-mix-sessions/${sessionId}/exercises/${id}/${action}`, { requestId: randomUUID() });
    expect((await act(view.session.nextExerciseId, 'skip')).body.code).toBe('RETRY_REQUIRED');
    expect((await answer('gil', view, false)).body.data).toMatchObject({ result: 'wrong', xpAwarded: 0 });
    expect((await act(view.session.nextExerciseId, 'hint')).body.data).toMatchObject({ result: 'hint', hint: 'Think' });
    let last = (await answer('gil', view)).body.data;
    expect(last).toMatchObject({ result: 'correct', xpAwarded: 5 });
    // Left and opened again: the same run, the same questions.
    await api('gil').post(`/puzzle-mix-sessions/${sessionId}/pause`);
    const again = await api('gil').post('/puzzle-mix/1/sessions');
    expect([again.status, again.body.data.session.sessionId, again.body.data.session.resumed]).toEqual([200, sessionId, true]);
    expect(again.body.data.exercises.map((e: any) => e.exerciseId)).toEqual(view.exercises.map((e: any) => e.exerciseId));
    for (let i = 0; i < 4; i++) last = (await answer('gil', { ...view, session: last.session })).body.data;
    expect(last.session).toMatchObject({ status: 'completed', endedReason: 'completed', xpEarned: 45, shadow: { earned: true, canClaim: true } });
    expect(await q(`SELECT total_xp FROM accounts WHERE id = ${accountIds.gil}`)).toEqual([{ total_xp: 45 }]);
    expect(await q(`SELECT status, is_retry, retry_count, xp_earned FROM puzzle_mix_attempts WHERE puzzle_mix_session_id = ${sessionId} ORDER BY id LIMIT 2`)).toEqual([
      { status: 1, is_retry: true, retry_count: 1, xp_earned: 5 },
      { status: 0, is_retry: false, retry_count: 0, xp_earned: 10 },
    ]);
    const first = (await claim('gil', sessionId)).body.data;
    expect(first).toMatchObject({ reward: 'shadow', shadow: { id: 1 } });
    expect((await claim('gil', sessionId)).body.errors.reason).toEqual(['session']);
    expect((await claim('gil', (await win('gil', [1])).sessionId)).body.errors.reason).toEqual(['lesson_today']);
    // Yesterday becomes the day of both: today the lesson gives the next Shadow.
    await x(`UPDATE puzzle_mix_session_lessons SET shadow_day = shadow_day - 1 WHERE account_id = ${accountIds.gil} AND shadow_day IS NOT NULL`);
    expect((await claim('gil', (await win('gil', [1])).sessionId)).body.data).toMatchObject({ reward: 'shadow', shadow: { id: 2 } });
  });

  it('admin: a lesson used in a mix is not deleted, even when it is not the first of the run', async () => {
    await startMix('eva', [2, 6]);
    const token = (await http().post('/admin/api/auth/login').send({ email: 'admin@tedix.test', password: 'secret123' })).body.data.token;
    // The run's own lesson_id is the first lesson (2): only the new table says lesson 6 was used.
    expect(await q('SELECT count(*)::int AS n FROM puzzle_mix_sessions WHERE lesson_id = 6')).toEqual([{ n: 0 }]);
    const r = await http().delete('/admin/api/lessons/6').set('Authorization', `Bearer ${token}`);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(r.body)).toMatch(/puzzle mix lesson selections/);
  });
});
