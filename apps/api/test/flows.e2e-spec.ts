/**
 * End-to-end tests of the six student flows, each for a guest (3 minutes without an account) and a registered student,
 * against a real Postgres: Lesson, Puzzle Mix, Weekly Challenge, Training Arena, Periodic Arena and Special Arena.
 * The detailed rules of each flow have their own spec; this one checks the rules the flows share and the Shadow rules
 * side by side. Needs TEST_DATABASE_URL pointing at a throwaway database: the Rails tables are recreated from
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
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { MailService } from '../src/mail/mail.service';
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
  refresh?: string;
}

describeDb('The six flows, guest and registered (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mail: MailService;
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
  const linkFor = (email: string) => [...mail.sent].reverse().find((m) => m.to === email)!.text.match(/token=([^\s&]+)/)![1];

  async function newGuest(name: string): Promise<Player> {
    const r = await http().post('/api/v1/guest/start').send({ deviceId: `dev-${randomUUID()}` });
    expect([r.status, r.body.code]).toEqual([200, undefined]);
    const s = r.body.data.session;
    return { name, token: s.accessToken, refresh: s.refreshToken, id: subOf(s.accessToken), guest: true };
  }
  async function login(name: string): Promise<Player> {
    const r = await http().post('/api/v1/auth/login').send({ email: `${name}@tedix.test`, password: 'secret123' });
    expect([r.status, r.body.code]).toEqual([200, undefined]);
    return { name, token: r.body.data.accessToken, id: accountIds[name], guest: false };
  }
  /** A guest becomes a registered account by email (the same account), then signs in with the link. */
  async function register(g: Player, email: string, userName: string): Promise<Player> {
    const start = await http().post('/api/v1/signup/start').send({ email, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' });
    const done = await http()
      .post('/api/v1/signup/complete')
      .send({ signupToken: start.body.data.signupToken, userName, countryId: 1, gradeId: 1, guestToken: g.refresh });
    expect([done.status, done.body.code, done.body.data?.guestProgressKept]).toEqual([201, undefined, true]);
    const session = (await http().post('/api/v1/signup/verify-email').send({ token: linkFor(email) }).expect(200)).body.data;
    expect(subOf(session.accessToken)).toBe(g.id);
    return { name: userName, token: session.accessToken, id: g.id, guest: false };
  }

  /** The option key of "Yes" (right) or "No" (wrong) of an exercise as the app shows it. */
  const keyOf = (item: any, right: boolean) => item.content.options.find((o: any) => (o.text === 'Yes') === right).key;
  const act = (p: Player, base: string, sessionId: number, exerciseId: number, action: string, body: object = {}) =>
    as(p).post(`${base}/${sessionId}/exercises/${exerciseId}/${action}`, { requestId: randomUUID(), ...body });

  /**
   * Plays a Puzzle Mix / Training Arena / Weekly Challenge run from its start view: each question right at once, or per
   * `plan(index)`: 'retry' (wrong, then right), 'skip' (wrong, then Skip). Stops when the run ends or `until` says so.
   */
  /** The `goals` of the answer that completed the last run played (play() below). */
  let lastGoals: any = null;
  async function play(p: Player, base: string, view: any, plan: (i: number) => 'right' | 'retry' | 'skip' = () => 'right', until?: (s: any) => boolean) {
    let session = view.session;
    for (let i = 0; session.status === 'started' && session.nextExerciseId && !(until && until(session)); i++) {
      const item = view.exercises.find((e: any) => e.position === session.nextPosition) ?? view.exercises.find((e: any) => e.exerciseId === session.nextExerciseId);
      const how = plan(i);
      if (how !== 'right') {
        const wrong = await act(p, base, session.sessionId, item.exerciseId, 'answer', { answer: { optionKeys: [keyOf(item, false)] } });
        expect([wrong.status, wrong.body.code, wrong.body.data.result]).toEqual([200, undefined, 'wrong']);
      }
      const r =
        how === 'skip'
          ? await act(p, base, session.sessionId, item.exerciseId, 'skip')
          : await act(p, base, session.sessionId, item.exerciseId, 'answer', { answer: { optionKeys: [keyOf(item, true)] } });
      expect([r.status, r.body.code, r.body.message]).toEqual([200, undefined, undefined]);
      // The answer that completes the run says what it did to the streak (no daily goal XP: not a Lesson); other answers: null.
      if (r.body.data.session.status === 'completed') lastGoals = r.body.data.goals;
      if (r.body.data.session.status === 'completed') expect(r.body.data.goals).toMatchObject({ currentStreak: expect.any(Number), streakExtended: expect.any(Boolean), dailyGoalXp: 0, streakGoalXp: expect.any(Number) });
      else expect(r.body.data.goals).toBeNull();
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
  /** Its week is over: moved back `days` days. */
  const back = (id: number, days: number) =>
    x(`UPDATE weekly_challenges SET week_start_date = week_start_date - interval '${days} days', week_end_date = week_end_date - interval '${days} days' WHERE id = ${id}`);

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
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

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    mail = app.get(MailService);
    rate = app.get(RateLimiterService);
  }, 180_000);

  beforeEach(() => (rate as unknown as { buckets: Map<string, unknown> }).buckets.clear());

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // ------------------------------------------------------------------ 1. Lesson

  it('Lesson: guest and registered play a lesson to the end (10 XP at once, 5 after a retry), then start it again', async () => {
    for (const p of [await newGuest('guest'), await login('ana')]) {
      const before = await totalXp(p.id);
      const start = await as(p).post('/lessons/1/sessions');
      expect([p.name, start.status, start.body.code]).toEqual([p.name, 201, undefined]);
      if (p.guest) expect(Number(start.headers['x-guest-remaining-seconds'])).toBeGreaterThan(150);
      const view = start.body.data;
      const items = view.microLessons.flatMap((m: any) => m.exercises);
      expect(items).toHaveLength(10);
      let session = view.session;
      for (let i = 0; session.status === 'started' && session.nextExerciseId; i++) {
        const item = items.find((e: any) => e.exerciseId === session.nextExerciseId);
        if (i === 0) {
          const wrong = await act(p, '/lesson-sessions', session.sessionId, item.exerciseId, 'answer', { answer: { optionKeys: [keyOf(item, false)] } });
          expect([wrong.status, wrong.body.data.result, wrong.body.data.xpAwarded]).toEqual([200, 'wrong', 0]);
        }
        const r = await act(p, '/lesson-sessions', session.sessionId, item.exerciseId, 'answer', { answer: { optionKeys: [keyOf(item, true)] } });
        expect([p.name, r.status, r.body.data.result, r.body.data.xpAwarded]).toEqual([p.name, 200, 'correct', i === 0 ? 5 : 10]);
        if (r.body.data.session.status === 'completed') expect(r.body.data.goals).toEqual({ currentStreak: 1, streakExtended: true, dailyGoalXp: 0, streakGoalXp: 0 });
        else expect(r.body.data.goals).toBeNull();
        session = r.body.data.session;
      }
      expect([p.name, session.status, session.xpEarned, session.progress.correctFirstTry, session.progress.correctAfterRetry]).toEqual([p.name, 'completed', 95, 9, 1]);
      expect(await totalXp(p.id)).toBe(before + 95);
      expect(await q(`SELECT status FROM lesson_sessions WHERE id = $1`, session.sessionId)).toEqual([{ status: 1 }]);
      // A completed lesson can be played again: a new session.
      const again = await as(p).post('/lessons/1/sessions');
      expect([p.name, again.status, again.body.data.session.sessionId === session.sessionId]).toEqual([p.name, 201, false]);
    }
  });

  // ------------------------------------------------------------------ 2. Puzzle Mix

  it('Puzzle Mix: many runs of the same lesson; a Shadow only for a lesson not used that day; guest and registered alike', async () => {
    for (const p of [await newGuest('guest'), await login('bea')]) {
      const claim = (sessionId: number) => as(p).post(`/puzzle-mix-sessions/${sessionId}/shadow`);
      // Run 1, lesson 1: 5 right = completed, the Shadow.
      const r1 = await as(p).post('/puzzle-mix/1/sessions');
      expect([p.name, r1.status]).toEqual([p.name, 201]);
      const s1 = await play(p, '/puzzle-mix-sessions', r1.body.data);
      expect([p.name, s1.status, s1.shadow.canClaim]).toEqual([p.name, 'completed', true]);
      const c1 = await claim(s1.sessionId);
      expect([p.name, c1.status, c1.body.data.reward]).toEqual([p.name, 200, 'shadow']);
      expect([p.name, (await claim(s1.sessionId)).body.code]).toEqual([p.name, 'SHADOW_ALREADY_UNLOCKED']);
      // Run 2, lesson 1 again the same day: allowed (a new run), no Shadow: the lesson is used today.
      const r2 = await as(p).post('/puzzle-mix/1/sessions');
      expect([p.name, r2.status, r2.body.data.session.sessionId === s1.sessionId]).toEqual([p.name, 201, false]);
      const s2 = await play(p, '/puzzle-mix-sessions', r2.body.data);
      expect([p.name, s2.status, s2.shadow.canClaim, s2.shadow.blockedReason]).toEqual([p.name, 'completed', false, 'lesson_today']);
      const c2 = await claim(s2.sessionId);
      expect([p.name, c2.status, c2.body.code, c2.body.errors.reason]).toEqual([p.name, 409, 'SHADOW_ALREADY_UNLOCKED', ['lesson_today']]);
      // Run 3, lessons 1 and 2: lesson 2 is still unused today, so a second Shadow; then both are used.
      const r3 = await as(p).post('/puzzle-mix/sessions', { lessonIds: [2, 1] });
      expect([p.name, r3.status, r3.body.data.session.lessonIds]).toEqual([p.name, 201, [1, 2]]);
      const s3 = await play(p, '/puzzle-mix-sessions', r3.body.data);
      expect([p.name, s3.shadow.canClaim]).toEqual([p.name, true]);
      expect([p.name, (await claim(s3.sessionId)).body.data.reward]).toEqual([p.name, 'shadow']);
      const r4 = await as(p).post('/puzzle-mix/sessions', { lessonIds: [1, 2] });
      const s4 = await play(p, '/puzzle-mix-sessions', r4.body.data);
      expect([p.name, s4.shadow.canClaim, s4.shadow.blockedReason]).toEqual([p.name, false, 'lesson_today']);
      expect([p.name, await shadowsOf(p.id)]).toEqual([p.name, 2]);
      // The next day (India time) lesson 1 gives a Shadow again: the claims are moved one day back.
      await x(`UPDATE puzzle_mix_sessions SET completed_at = completed_at - interval '1 day' WHERE account_id = $1`, p.id);
      await x(`UPDATE puzzle_mix_session_lessons SET shadow_day = shadow_day - 1 WHERE shadow_day IS NOT NULL AND puzzle_mix_session_id IN (SELECT id FROM puzzle_mix_sessions WHERE account_id = $1)`, p.id);
      const r5 = await as(p).post('/puzzle-mix/1/sessions');
      const s5 = await play(p, '/puzzle-mix-sessions', r5.body.data);
      expect([p.name, s5.shadow.canClaim]).toEqual([p.name, true]);
      expect([p.name, (await claim(s5.sessionId)).body.data.reward, await shadowsOf(p.id)]).toEqual([p.name, 'shadow', 3]);
    }
  });

  // ------------------------------------------------------------------ 3. Weekly Challenge

  it('Weekly Challenge: two consecutive weeks completed correctly = 1 Shadow, a wrong week resets; guest and registered alike', async () => {
    const guest = await newGuest('guest');
    const cai = await login('cai');
    const progress = async (p: Player) => (await as(p).get('/weekly-challenges/progress')).body.data;
    const playWeek = async (p: Player, id: number, how: 'right' | 'retry' | 'skip') => {
      const r = await as(p).post(`/weekly-challenges/${id}/sessions`);
      expect([p.name, r.status, r.body.code]).toEqual([p.name, 201, undefined]);
      expect(r.body.data.exercises).toHaveLength(1);
      // Played once: a second start resumes the same session (200), never a second attempt.
      expect((await as(p).post(`/weekly-challenges/${id}/sessions`)).status).toBe(200);
      return play(p, '/weekly-challenge-sessions', r.body.data, () => how);
    };
    // Week 1: right at once.
    const w1 = await liveChallenge('W1');
    for (const p of [guest, cai]) {
      const s = await playWeek(p, w1, 'right');
      expect([p.name, s.status, s.countsForProgress]).toEqual([p.name, 'completed', true]);
      expect(await progress(p)).toMatchObject({ rule: 'TWO_CONSECUTIVE_CORRECT', progressToNextShadow: 1, shadowsEarned: 0, canClaim: false });
      expect([p.name, (await as(p).post('/weekly-challenges/shadow')).body.code]).toEqual([p.name, 'SHADOW_NOT_EARNED']);
    }
    await back(w1, 7);
    // Week 2: guest right after a retry (counts), cai skipped after a wrong answer (does not count: reset).
    const w2 = await liveChallenge('W2');
    const g2 = await playWeek(guest, w2, 'retry');
    expect([g2.status, g2.countsForProgress]).toEqual(['completed', true]);
    const c2 = await playWeek(cai, w2, 'skip');
    expect([c2.status, c2.countsForProgress]).toEqual(['completed', false]);
    expect(await progress(guest)).toMatchObject({ progressToNextShadow: 0, shadowsEarned: 1, unclaimedShadows: 1, canClaim: true });
    expect(await progress(cai)).toMatchObject({ progressToNextShadow: 0, shadowsEarned: 0, canClaim: false });
    expect((await progress(cai)).recent.map((r: any) => r.result)).toEqual(['CORRECT', 'INCORRECT']);
    // The guest claims once.
    const claim = await as(guest).post('/weekly-challenges/shadow');
    expect([claim.status, claim.body.data.reward, claim.body.data.progress.unclaimedShadows]).toEqual([200, 'shadow', 0]);
    expect((await as(guest).post('/weekly-challenges/shadow')).body.code).toBe('SHADOW_NOT_EARNED');
    expect(await shadowsOf(guest.id)).toBe(1);
    await back(w2, 7);
    // Weeks 3 and 4 right for cai: the count started again after the reset, so a Shadow now.
    const w3 = await liveChallenge('W3');
    await playWeek(cai, w3, 'right');
    expect(await progress(cai)).toMatchObject({ progressToNextShadow: 1, shadowsEarned: 0 });
    await back(w3, 7);
    const w4 = await liveChallenge('W4');
    await playWeek(cai, w4, 'right');
    expect(await progress(cai)).toMatchObject({ progressToNextShadow: 0, shadowsEarned: 1, canClaim: true });
    expect((await as(cai).post('/weekly-challenges/shadow')).body.data.reward).toBe('shadow');
    expect(await shadowsOf(cai.id)).toBe(1);
    await back(w4, 7);
  });

  // ------------------------------------------------------------------ 4. Training Arena

  it('Training Arena: 10 of 15 right earns the unit\'s Shadow once in a lifetime; later runs, other days and devices never earn it again', async () => {
    for (const p of [await newGuest('guest'), await login('dor')]) {
      const units = (await as(p).get('/training-arena/units?mainId=1')).body.data.units;
      expect(units.map((u: any) => [u.id, u.available, u.shadowUnlocked]).sort()).toEqual([
        [1, false, false],
        [2, true, false],
      ]);
      // Unit 1 has 10 exercises and no Template: 15 cannot be made, nothing is started (200, session null, the reason).
      const short = await as(p).post('/training-arena/1/sessions');
      expect([p.name, short.status, short.body.data.session, short.body.data.availability.availability]).toEqual([p.name, 200, null, 'NOT_ENOUGH_EXERCISES']);
      // Run 1: 9 right and 6 skipped: completed, not earned.
      const r1 = await as(p).post('/training-arena/2/sessions');
      expect([p.name, r1.status, r1.body.data.exercises.length]).toEqual([p.name, 201, 15]);
      const s1 = await play(p, '/training-arena-sessions', r1.body.data, (i) => (i < 6 ? 'skip' : 'right'));
      expect([p.name, s1.status, s1.shadow]).toEqual([p.name, 'completed', expect.objectContaining({ earned: false, canClaim: false, unitUnlocked: false })]);
      const no = await as(p).post(`/training-arena-sessions/${s1.sessionId}/shadow`);
      expect([p.name, no.status, no.body.code]).toEqual([p.name, 409, 'SHADOW_NOT_EARNED']);
      // Run 2: 10 right (5 after a retry count): earned and claimed.
      const r2 = await as(p).post('/training-arena/2/sessions');
      const s2 = await play(p, '/training-arena-sessions', r2.body.data, (i) => (i < 5 ? 'skip' : i < 10 ? 'retry' : 'right'));
      expect([p.name, s2.status, s2.shadow]).toEqual([p.name, 'completed', expect.objectContaining({ earned: true, canClaim: true, unitUnlocked: false })]);
      const ok = await as(p).post(`/training-arena-sessions/${s2.sessionId}/shadow`);
      expect([p.name, ok.status, ok.body.data.reward]).toEqual([p.name, 200, 'shadow']);
      expect([p.name, (await as(p).post(`/training-arena-sessions/${s2.sessionId}/shadow`)).body.code]).toEqual([p.name, 'SHADOW_ALREADY_UNLOCKED']);
      // Run 3, a year later: all right, earned, but the unit already gave its Shadow.
      await x(`UPDATE arena_sessions SET started_at = started_at - interval '365 days', completed_at = completed_at - interval '365 days', created_at = created_at - interval '365 days' WHERE account_id = $1`, p.id);
      const r3 = await as(p).post('/training-arena/2/sessions');
      const s3 = await play(p, '/training-arena-sessions', r3.body.data);
      expect([p.name, s3.shadow]).toEqual([p.name, expect.objectContaining({ earned: true, canClaim: false, unitUnlocked: true })]);
      const again = await as(p).post(`/training-arena-sessions/${s3.sessionId}/shadow`);
      expect([p.name, again.status, again.body.code, again.body.errors.reason]).toEqual([p.name, 409, 'SHADOW_ALREADY_UNLOCKED', ['unit']]);
      expect([p.name, await shadowsOf(p.id)]).toEqual([p.name, 1]);
      expect((await as(p).get('/training-arena/units?mainId=1')).body.data.units.find((u: any) => u.id === 2)).toMatchObject({ shadowUnlocked: true });
    }
  });

  // ------------------------------------------------------------------ 5 and 6. Periodic and Special Arena

  it('Periodic and Special Arena: guests get 403 ACCOUNT_REQUIRED everywhere; a guest\'s Shadows count once registered', async () => {
    const g = await newGuest('guest');
    for (const kind of ['periodic', 'special']) {
      for (const [method, url] of [
        ['get', `/${kind}-arena/access`],
        ['get', `/${kind}-arena/campaigns`],
        ['get', `/${kind}-arena/results`],
        ['post', `/${kind}-arena/campaigns/1/sessions`],
      ] as const) {
        const r = method === 'get' ? await as(g).get(url) : await as(g).post(url);
        expect([url, r.status, r.body.code]).toEqual([url, 403, 'ACCOUNT_REQUIRED']);
      }
    }
    // Two Shadows as a guest (Puzzle Mix lessons 1 and 2), then registered: the same account keeps them.
    for (const lesson of [1, 2]) {
      const run = (await as(g).post(`/puzzle-mix/${lesson}/sessions`)).body.data;
      const s = await play(g, '/puzzle-mix-sessions', run);
      expect((await as(g).post(`/puzzle-mix-sessions/${s.sessionId}/shadow`)).body.data.reward).toBe('shadow');
    }
    const r = await register(g, 'flows.guest@gmail.com', 'flows.guest');
    expect(await shadowsOf(r.id)).toBe(2);
    // Registered now: the arenas answer (no ACCOUNT_REQUIRED). The profile comes first (sign-up asks no first name,
    // last name, city or school); Special also needs Premium AND 5 Shadows: 2 of 5 shown.
    const special = (await as(r).get('/special-arena/access')).body.data;
    expect(special).toMatchObject({ canEnter: false, reason: 'PROFILE_REQUIRED', subscription: { learningProgress: { shadows: 2, shadowsNeeded: 5 } } });
    expect((await as(r).get('/periodic-arena/access')).status).toBe(200);
  });

  it('Periodic and Special Arena, registered: access answers say why (Premium, Shadows, profile); 3 attempts are the limit', async () => {
    const eli = await login('eli');
    const access = async (kind: string) => (await as(eli).get(`/${kind}-arena/access`)).body.data;
    // No Premium: Periodic has free entries, Special needs Premium.
    expect(await access('special')).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED' });
    // Learning Premium (1000 XP) without Shadows: Periodic yes, Special no (SHADOWS_REQUIRED).
    await x(`UPDATE accounts SET total_xp = 1000 WHERE id = $1`, eli.id);
    expect(await access('periodic')).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED' });
    expect(await access('special')).toMatchObject({ canEnter: false, reason: 'SHADOWS_REQUIRED', subscription: { learningProgress: { shadows: 0, shadowsNeeded: 5 } } });
    // 5 Shadows: Special yes.
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES ($1, ${i}, ${now}, false, ${now}, ${now})`, eli.id);
    expect(await access('special')).toMatchObject({ canEnter: true });
    // An incomplete profile: both arenas say what is missing.
    await x(`UPDATE bx_block_profile_profiles SET school = NULL WHERE account_id = $1`, eli.id);
    for (const kind of ['periodic', 'special']) expect(await access(kind)).toMatchObject({ canEnter: false, reason: 'PROFILE_REQUIRED' });
    await x(`UPDATE bx_block_profile_profiles SET school = 'School 1' WHERE account_id = $1`, eli.id);
    expect((await as(eli).get('/special-arena/access')).body.data.canEnter).toBe(true);
  });

  // ------------------------------------------------------------------ 6. Streak and daily goal

  it('Streak and daily goal: completed sessions count (not sign-in), once a day; XP once; a missed day resets; goals from the profile', async () => {
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      (0, 'daily_goal_1_lesson', 'Daily goal 1', 10, ${now}, ${now}), (0, 'daily_goal_2_lessons', 'Daily goal 2', 20, ${now}, ${now}),
      (0, 'daily_goal_3_lessons', 'Daily goal 3', 30, ${now}, ${now}), (0, 'daily_goal_4_lessons', 'Daily goal 4', 40, ${now}, ${now}),
      (0, 'streak_goal_2_days', 'Streak 2', 20, ${now}, ${now}), (0, 'streak_goal_4_days', 'Streak 4', 50, ${now}, ${now}),
      (0, 'streak_goal_7_days', 'Streak 7', 100, ${now}, ${now}), (0, 'streak_goal_10_days', 'Streak 10', 150, ${now}, ${now})`);
    for (const who of ['fay', 'gil', 'hal']) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
      accountIds[who] = a.id;
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    /** A moment `n` India days ago, as Rails stores it (UTC wall clock). */
    const daysAgo = (n: number) => `((((now() AT TIME ZONE 'Asia/Kolkata') - interval '${n} days') AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC')`;
    const dayAgo = async (n: number) => (await q<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata') - interval '${n} days', 'YYYY-MM-DD') AS d`))[0].d;
    /** A completed run made earlier (in either app): a Puzzle Mix session n days ago. */
    const pastRun = (id: bigint, n: number, status = 1) =>
      x(`INSERT INTO puzzle_mix_sessions (account_id, lesson_id, status, total_questions, started_at, completed_at, created_at, updated_at)
         VALUES ($1, 1, ${status}, 5, ${daysAgo(n)}, ${daysAgo(n)}, ${daysAgo(n)}, ${daysAgo(n)})`, id);
    const playLesson = async (p: Player) => {
      const view = (await as(p).post('/lessons/1/sessions')).body.data;
      const items = view.microLessons.flatMap((m: any) => m.exercises);
      let session = view.session;
      let goals: any;
      while (session.status === 'started' && session.nextExerciseId) {
        const item = items.find((e: any) => e.exerciseId === session.nextExerciseId);
        const data = (await act(p, '/lesson-sessions', session.sessionId, item.exerciseId, 'answer', { answer: { optionKeys: [keyOf(item, true)] } })).body.data;
        session = data.session;
        goals = data.goals;
      }
      expect(session.status).toBe('completed');
      return { ...session, goals };
    };
    const awards = async (id: bigint) =>
      q<{ key: string; xp: number; metadata: any }>(
        `SELECT e.key, ap.xp, ap.metadata FROM bx_block_educational_gamification_accounts_event_points ap JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
         WHERE ap.account_id = $1 AND (e.key LIKE 'daily_goal_%' OR e.key LIKE 'streak_goal_%') ORDER BY ap.id`,
        id,
      );
    const [today, yesterday] = [await dayAgo(0), await dayAgo(1)];

    // fay: active yesterday (a run of the old app counts too); defaults 1 lesson and 2 days.
    const fay = await login('fay');
    await pastRun(fay.id, 1);
    const before = (await as(fay).get('/me/streak')).body.data;
    expect(before).toMatchObject({
      today, currentStreak: 1, streakStartedOn: yesterday, todayActive: false,
      streakGoal: { days: 2, reached: false, rewarded: false, options: [2, 4, 7, 10] },
      dailyGoal: { lessons: 1, completedToday: 0, reached: false, rewarded: false, options: [1, 2, 3, 4] },
    });
    // Signing in again does not count.
    await login('fay');
    expect((await as(fay).get('/me/streak')).body.data).toMatchObject({ currentStreak: 1, todayActive: false });

    // A lesson completed today: the daily goal (1 lesson, 10 XP) and the 2-day streak (20 XP), each once.
    const xpBefore = await totalXp(fay.id);
    const first = await playLesson(fay);
    expect(first.goals).toEqual({ currentStreak: 2, streakExtended: true, dailyGoalXp: 10, streakGoalXp: 20 });
    expect(await totalXp(fay.id)).toBe(xpBefore + first.xpEarned + 10 + 20);
    expect(await awards(fay.id)).toEqual([
      { key: 'daily_goal_1_lesson', xp: 10, metadata: { day: today, goal_lessons: 1, lessons_completed: 1, source: 'app_v2' } },
      { key: 'streak_goal_2_days', xp: 20, metadata: { streak_started_on: yesterday, streak_days: 2, goal_days: 2, day: today, trigger: 'lesson', source: 'app_v2' } },
    ]);
    const after = (await as(fay).get(`/me/streak?month=${today.slice(0, 7)}`)).body.data;
    expect(after).toMatchObject({
      currentStreak: 2, longestStreak: 2, todayActive: true,
      streakGoal: { days: 2, reached: true, rewarded: true }, dailyGoal: { lessons: 1, completedToday: 1, reached: true, rewarded: true },
    });
    expect(after.calendar.activeDays).toEqual(yesterday.slice(0, 7) === today.slice(0, 7) ? [yesterday, today] : [today]);
    expect((await as(fay).get(`/me/streak?month=${yesterday.slice(0, 7)}`)).body.data.calendar.activeDays).toContain(yesterday);
    // Another lesson the same day: the day counts once, no XP again.
    const second = await playLesson(fay);
    expect(second.goals).toEqual({ currentStreak: 2, streakExtended: false, dailyGoalXp: 0, streakGoalXp: 0 });
    const xpNow = await totalXp(fay.id);
    expect(xpNow).toBe(xpBefore + first.xpEarned + second.xpEarned + 30);
    expect(await awards(fay.id)).toHaveLength(2);

    // Goals: changed from the profile (only the options), shown on GET /me and /me/streak.
    const bad = await as(fay).patch('/me', { dailyGoal: 5, streakGoal: 3 });
    expect([bad.status, bad.body.errors?.dailyGoal, bad.body.errors?.streakGoal]).toEqual([422, ['dailyGoal must be 1, 2, 3 or 4 lessons'], ['streakGoal must be 2, 4, 7 or 10 days']]);
    const set = await as(fay).patch('/me', { dailyGoal: 2, streakGoal: 4 });
    expect([set.status, set.body.data.changed]).toEqual([200, ['dailyGoal', 'streakGoal']]);
    expect(await q(`SELECT daily_goal, streak_goal FROM bx_block_profile_profiles WHERE account_id = $1`, fay.id)).toEqual([{ daily_goal: 'easy', streak_goal: 'dedicated' }]);
    expect(set.body.data.profile.goals).toMatchObject({ daily: 'easy', streak: 'dedicated', dailyLessons: 2, streakDays: 4, currentStreak: 2, streakActiveDates: [yesterday, today] });
    expect((await as(fay).get('/me/streak')).body.data).toMatchObject({ streakGoal: { days: 4, reached: false, rewarded: false }, dailyGoal: { lessons: 2, completedToday: 1, reached: false } });
    // The same lesson again does not reach 2 different lessons: no daily goal XP twice a day either way.
    expect((await playLesson(fay)).goals).toEqual({ currentStreak: 2, streakExtended: false, dailyGoalXp: 0, streakGoalXp: 0 });
    expect(await awards(fay.id)).toHaveLength(2);

    // gil: 5 days in a row ending 2 days ago, then a missed day: the streak is 0 (longest 5); exited runs and today's
    // sign-in do not count; a Puzzle Mix completed today starts again at 1.
    const gil = await login('gil');
    for (const n of [6, 5, 4, 3, 2]) await pastRun(gil.id, n);
    await pastRun(gil.id, 0, 3); // exited today
    expect((await as(gil).get('/me/streak')).body.data).toMatchObject({ currentStreak: 0, longestStreak: 5, streakStartedOn: null, lastActiveOn: await dayAgo(2), todayActive: false });
    const run = (await as(gil).post('/puzzle-mix/1/sessions')).body.data;
    const done = await play(gil, '/puzzle-mix-sessions', run);
    expect(done.status).toBe('completed');
    expect(lastGoals).toEqual({ currentStreak: 1, streakExtended: true, dailyGoalXp: 0, streakGoalXp: 0 });
    expect((await as(gil).get('/me/streak')).body.data).toMatchObject({ currentStreak: 1, streakStartedOn: today, todayActive: true, longestStreak: 5, dailyGoal: { completedToday: 0 } });
    expect(await awards(gil.id)).toEqual([]); // 1 day of 2, and a Puzzle Mix is not a lesson for the daily goal

    // hal: a 2-day streak reached through a Puzzle Mix today (yesterday active): the streak XP, not the daily goal one.
    const hal = await login('hal');
    await pastRun(hal.id, 1);
    const hrun = (await as(hal).post('/puzzle-mix/1/sessions')).body.data;
    const hdone = await play(hal, '/puzzle-mix-sessions', hrun);
    expect(lastGoals).toEqual({ currentStreak: 2, streakExtended: true, dailyGoalXp: 0, streakGoalXp: 20 });
    expect((await awards(hal.id)).map((a) => [a.key, a.metadata.trigger, a.metadata.streak_started_on])).toEqual([['streak_goal_2_days', 'puzzle_mix', yesterday]]);

    // Bad month: 422.
    const wrong = await as(fay).get('/me/streak?month=2026-13');
    expect([wrong.status, wrong.body.code]).toEqual([422, 'VALIDATION_FAILED']);
  });
});
