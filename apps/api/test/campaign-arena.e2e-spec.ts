/**
 * End-to-end tests of Periodic Arena and Special Arena against a real Postgres: the admin builds campaigns (lesson
 * eligibility, the 20 questions with Templates, publishing, closing early), the app lists, enters, resumes and plays them
 * (entry rules, two clocks, one attempt, XP, Rails rows, leaderboard), and the sponsors shown. Needs TEST_DATABASE_URL
 * pointing at a throwaway database: the Rails tables are recreated from db/rails-full-schema.sql and every
 * db/changes/<nnn>/up.sql is applied.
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

describeDb('Periodic and Special Arena (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken = '';
  const tokens: Record<string, string> = {};
  const accountIds: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const appApi = (who: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });
  const admin = {
    get: (url: string) => http().get(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`),
    post: (url: string, body: object) => http().post(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
    put: (url: string, body: object) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
  };
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const NOW = "(now() AT TIME ZONE 'UTC')";
  const base = { audience: ['Students'], countryIds: [1], gradeIds: [1], subjectIds: [1], lessonSelectionMode: 'auto', sponsorIds: [1] };

  /** A Draft campaign made with the admin API (the 4 rewards added), published, its start moved to the past. */
  async function liveCampaign(name: string, arenaType: 'periodic' | 'special', lessonIds: number[], extra: object = {}) {
    const r = await admin.post('/campaigns', { name, arenaType, fromDate: inMinutes(1), toDate: inMinutes(7 * 1440), status: 0, ...base, lessonIds, ...extra });
    expect([r.status, r.body.errors]).toEqual([201, undefined]);
    const id = r.body.data.id as number;
    // Sponsors 2 and 3 linked as if they had been active when added, then switched off / ended: the app must hide them.
    await x(`INSERT INTO sponsor_campaigns (sponsor_id, campaign_id, created_at, updated_at) VALUES (2, ${id}, ${NOW}, ${NOW}), (3, ${id}, ${NOW}, ${NOW})`);
    for (const rewardType of [0, 1, 2, 3]) {
      const rw = await admin.post('/campaign_rewards', { campaignId: id, rewardType, prizeType: 1, xpAmount: 10, winnerCount: 1 });
      expect([rw.status, rw.body.errors]).toEqual([201, undefined]);
    }
    const pub = await admin.put(`/campaigns/${id}`, { status: 1 });
    expect([pub.status, pub.body.errors]).toEqual([200, undefined]);
    await x(`UPDATE campaigns SET from_date = ${NOW} - interval '1 minute' WHERE id = ${id}`);
    return id;
  }
  const arena = (kind: string) => ({
    start: (who: string, id: number) => appApi(who).post(`/${kind}-arena/campaigns/${id}/sessions`),
    view: (who: string, sid: number) => appApi(who).get(`/${kind}-arena-sessions/${sid}`),
    act: (who: string, sid: number, exerciseId: number, action: string, body: object = {}) =>
      appApi(who).post(`/${kind}-arena-sessions/${sid}/exercises/${exerciseId}/${action}`, { requestId: randomUUID(), ...body }),
  });
  const periodic = arena('periodic');
  const special = arena('special');
  /** The right answer of the current question (true/false: "Yes" is right). */
  async function answer(kind: 'periodic' | 'special', who: string, sid: number, right = true) {
    const a = arena(kind);
    const view = (await a.view(who, sid)).body.data;
    const item = view.exercises.find((e: any) => e.exerciseId === view.session.nextExerciseId && !['correct', 'solution', 'skipped'].includes(e.state));
    return a.act(who, sid, item.exerciseId, 'answer', { answer: { optionKeys: [item.content.options.find((o: any) => (o.text === 'Yes') === right).key] } });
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

    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${NOW}, ${NOW}), (2, 'Hungary', 'HU', 'HUN', '36', ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${NOW}, ${NOW})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${NOW}, ${NOW}), (2, 'Grade 7', 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Math', 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Math 6', 1, 1, 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Number', 1, 1, 1, 1, ${NOW}, ${NOW})`);
    await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Fractions', 1, 1, 1, 1, 1, ${NOW}, ${NOW})`);
    // Lessons: 1 = 15 Challenge exercises; 2 = 3 Challenge + 1 Template (a + b, 81 questions); 3 = no Challenge exercise; 4 = 5 Challenge, no Template.
    for (const [id, name] of [[1, 'Adding fractions'], [2, 'Mixed numbers'], [3, 'Only practice'], [4, 'Short lesson']] as const) {
      await x(`INSERT INTO bx_block_profile_lessons (id, name, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
               VALUES (${id}, '${name}', 1, 1, 1, 1, 1, 1, now(), now(), ${NOW}, ${NOW})`);
      await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
               VALUES (${id}, 'ML ${id}', ${id}, 1, 1, 1, 1, 1, 1, 1, ${NOW}, ${NOW})`);
    }
    let n = 0;
    const add = async (lesson: number, category: number, template = false) => {
      n++;
      const [{ id }] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
        VALUES ('${template ? 'Tpl' : 'Ex'} ${n}', ${lesson}, ${lesson}, ${category}, 1, 1, 1, 1, 1, 1, ${NOW}, ${NOW}) RETURNING id`);
      const [qb] = await q<{ id: bigint }>(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
        VALUES (${id}, '${template ? 'Is {{a}} + {{b}} equal to {{c}}?' : `Is exercise ${n} right?`}', 'Yes it is', 'Think', 2, '${template ? 'template' : 'regular'}', ${NOW}, ${NOW}) RETURNING id`);
      const [g] = await q<{ id: bigint }>(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${NOW}, ${NOW}) RETURNING id`);
      await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
               VALUES (${g.id}, 'Yes', true, 1, ${NOW}, ${NOW}), (${g.id}, 'No', false, 2, ${NOW}, ${NOW})`);
      if (template) {
        await x(`INSERT INTO bx_block_assessmenttest_variables (questionbank_id, name, value_type, min_val, max_val, formula, created_at, updated_at)
                 VALUES (${qb.id}, 'a', 'integer', 1, 9, NULL, ${NOW}, ${NOW}), (${qb.id}, 'b', 'integer', 1, 9, NULL, ${NOW}, ${NOW}), (${qb.id}, 'c', 'integer', NULL, NULL, 'a + b', ${NOW}, ${NOW})`);
      }
      return Number(id);
    };
    for (let i = 0; i < 15; i++) await add(1, 1);
    for (let i = 0; i < 3; i++) await add(2, 2);
    await add(2, 1, true);
    for (let i = 0; i < 4; i++) await add(3, 0);
    for (let i = 0; i < 5; i++) await add(4, 1);

    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      (0, 'competition_question_correct_first_attempt', 'Correct', 10, ${NOW}, ${NOW}), (0, 'competition_question_correct_after_retry', 'Correct after retry', 5, ${NOW}, ${NOW}),
      (0, 'main_stage_competition_joined', 'Joined Periodic', 50, ${NOW}, ${NOW}), (0, 'special_arena_competition_joined', 'Joined Special', 50, ${NOW}, ${NOW})`);
    // Sponsors: 1 active; 2 switched off; 3 contract ended.
    await x(`INSERT INTO sponsors (id, name, from_date_of_contract, to_date_of_contract, type_of_sponsor, status, country_id, periodic_arena, created_at, updated_at) VALUES
      (1, 'Acme', CURRENT_DATE - 30, CURRENT_DATE + 300, 'Corporate', true, 1, true, ${NOW}, ${NOW}),
      (2, 'Off Corp', CURRENT_DATE - 30, CURRENT_DATE + 300, 'SMB', false, 1, true, ${NOW}, ${NOW}),
      (3, 'Expired', CURRENT_DATE - 300, CURRENT_DATE - 2, 'SMB', true, 1, true, ${NOW}, ${NOW})`);
    // Shadows for the Learning subscription.
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 0, true, ${NOW}, ${NOW})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Speed', 1, ${NOW}, ${NOW})`);
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${i}, 1, 'S${i}', 't', 'c', ${NOW}, ${NOW})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${NOW}, ${NOW}), (2, 'Student', ${NOW}, ${NOW})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${NOW}, ${NOW})`);
    for (const [who, country, grade] of [['ana', 1, 1], ['ben', 1, 1], ['cid', 1, 1], ['pay', 1, 1], ['learn', 1, 1], ['g7', 1, 2], ['hu', 2, 1]] as const) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${NOW}, ${NOW}) RETURNING id`);
      accountIds[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', ${grade}, ${country}, ${NOW}, ${NOW})`);
    }
    await x(`UPDATE accounts SET payment_premium = true WHERE id = ${accountIds.pay}`);
    await x(`UPDATE accounts SET total_xp = 1200, learning_premium = true WHERE id = ${accountIds.learn}`);
    // As a claim saves them: active = false (only the old app's "activate", here on the first one, set it to true).
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES (${accountIds.learn}, ${i}, ${NOW}, ${i === 1}, ${NOW}, ${NOW})`);

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }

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

  // ------------------------------------------------------------------ admin: lessons and the 20 questions

  it('admin: lesson eligibility, the 20-question breakdown, and invalid selections refused (drafts included)', async () => {
    const lessons = (await admin.get('/campaign-plan/lessons?unitIds=1')).body;
    expect(lessons.map((l: any) => [l.id, l.challengeExercises, l.eligible])).toEqual([[1, 15, true], [2, 4, true], [3, 0, false], [4, 5, true]]);

    const good = (await admin.post('/campaign-plan/preview', { lessonIds: [1, 2] })).body;
    expect(good).toMatchObject({ ok: true, count: 20, totals: { challengeExercises: 19, fromChallenge: 19, fromTemplates: 1 } });
    expect(good.slots).toHaveLength(20);
    expect(good.templates).toEqual([expect.objectContaining({ possible: 20, questions: 2, extra: 1 })]);
    expect(good.lessons.map((l: any) => l.questions)).toEqual([15, 5]);

    const ineligible = (await admin.post('/campaign-plan/preview', { lessonIds: [1, 3] })).body;
    expect(ineligible.ok).toBe(false);
    expect(ineligible.problems[0]).toMatch(/“Only practice” has no Challenge exercise, so it is not eligible/);
    const short = (await admin.post('/campaign-plan/preview', { lessonIds: [4] })).body;
    expect(short.problems[0]).toMatch(/Only 5 of the 20 questions can be made: 5 usable Challenge exercises, and there is no Template/);

    const refused = await admin.post('/campaigns', { name: 'Bad', arenaType: 'periodic', fromDate: inMinutes(5), toDate: inMinutes(1440), status: 0, ...base, lessonIds: [4] });
    expect(refused.status).toBe(422);
    expect(refused.body.errors.lessonIds[0]).toMatch(/Only 5 of the 20/);
    const refused2 = await admin.post('/campaigns', { name: 'Bad 2', arenaType: 'periodic', fromDate: inMinutes(5), toDate: inMinutes(1440), status: 0, ...base, lessonIds: [3] });
    expect(refused2.body.errors.lessonIds[0]).toMatch(/not eligible/);

    // Only sponsors shown in the app now can be added: Active and inside their contract.
    const badSponsors = await admin.post('/campaigns', { name: 'Bad sponsors', arenaType: 'periodic', fromDate: inMinutes(5), toDate: inMinutes(1440), status: 0, ...base, sponsorIds: [1, 2, 3], lessonIds: [1, 2] });
    expect(badSponsors.status).toBe(422);
    expect(badSponsors.body.errors.sponsorIds[0]).toMatch(/“Off Corp”, “Expired” are inactive or outside the contract/);
    const ok = await admin.post('/campaigns', { name: 'Draft ok', arenaType: 'periodic', fromDate: inMinutes(5), toDate: inMinutes(1440), status: 0, ...base, lessonIds: [1, 2] });
    expect(ok.status).toBe(201);
    const stored = (await admin.get(`/campaign-plan/${ok.body.data.id}`)).body;
    expect(stored.plan.slots).toHaveLength(20);
    expect(stored.plan.slots.filter((s: any) => s.source === 'template')).toHaveLength(1);
    expect(stored.plan.slots[0]).toEqual(expect.objectContaining({ position: 1, exerciseName: expect.any(String), lessonName: expect.any(String) }));
  });

  // ------------------------------------------------------------------ app: list, entry, play

  let p1 = 0;
  let upcoming = 0;
  it('lists live and upcoming competitions of the student\'s audience, with ACTIVE sponsors only and the countdown', async () => {
    p1 = await liveCampaign('December Arena', 'periodic', [1, 2]);
    const u = await admin.post('/campaigns', { name: 'Next Arena', arenaType: 'periodic', fromDate: inMinutes(120), toDate: inMinutes(1440), status: 0, ...base, lessonIds: [1, 2] });
    expect([u.status, u.body.errors]).toEqual([201, undefined]);
    upcoming = u.body.data.id;
    for (const rewardType of [0, 1, 2, 3]) await admin.post('/campaign_rewards', { campaignId: upcoming, rewardType, prizeType: 1, xpAmount: 5, winnerCount: 1 });
    expect((await admin.put(`/campaigns/${upcoming}`, { status: 1 })).status).toBe(200);
    await liveCampaign('Grade 7 only', 'periodic', [1, 2], { gradeIds: [2] });

    const list = (await appApi('ana').get('/periodic-arena/campaigns')).body.data;
    expect(list.access).toMatchObject({ canEnter: true, reason: 'FREE_ENTRY', freeEntries: { limit: 3, used: 0, left: 3 } });
    expect(list.campaigns.map((c: any) => [c.name, c.state])).toEqual([['December Arena', 'live'], ['Next Arena', 'upcoming']]);
    const [live, next] = list.campaigns;
    expect(live).toMatchObject({ questionCount: 20, startsInSeconds: 0, canStart: true, attempt: null });
    expect(live.sponsors.map((s: any) => s.name)).toEqual(['Acme']);
    expect(next.startsInSeconds).toBeGreaterThan(7000);
    expect(next.canStart).toBe(false);
    expect((await appApi('g7').get('/periodic-arena/campaigns')).body.data.campaigns.map((c: any) => c.name)).toEqual(['Grade 7 only']);
    expect((await appApi('hu').get('/periodic-arena/campaigns')).body.data.campaigns).toEqual([]);
    // Not started yet: the countdown, nothing created or used.
    const early = await periodic.start('ana', upcoming);
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'CAMPAIGN_NOT_AVAILABLE', errors: { reason: ['not_started'] } });
    expect(Number(early.body.errors.startsInSeconds[0])).toBeGreaterThan(7000);
  });

  let s1 = 0;
  it('the first start enters (free entry, joining XP once), the same 20 questions for everyone; a second start resumes', async () => {
    const r = await periodic.start('ana', p1);
    expect(r.status).toBe(201);
    const { session, exercises } = r.body.data;
    s1 = session.sessionId;
    expect(session).toMatchObject({ status: 'started', campaignName: 'December Arena', timeLimitSeconds: 300, xp: { entry: 50, answers: 0, total: 50 } });
    expect(exercises).toHaveLength(20);
    const [acc] = await q(`SELECT freemium_arena_attempts_count AS n, total_xp FROM accounts WHERE id = ${accountIds.ana}`);
    expect([acc.n, acc.total_xp]).toEqual([1, 50]);
    // Templates: 2 slots of the same Template, two different questions.
    const tpl = exercises.filter((e: any) => e.template);
    expect(tpl).toHaveLength(2);
    expect(tpl[0].content.question).not.toEqual(tpl[1].content.question);
    // Same questions and order for another student.
    const other = (await periodic.start('ben', p1)).body.data.exercises;
    expect(other.map((e: any) => e.exerciseId)).toEqual(exercises.map((e: any) => e.exerciseId));
    // Resume: 200, no new entry.
    const again = await periodic.start('ana', p1);
    expect(again.status).toBe(200);
    expect(again.body.data.session).toMatchObject({ sessionId: s1, resumed: true });
    const [acc2] = await q(`SELECT freemium_arena_attempts_count AS n, total_xp FROM accounts WHERE id = ${accountIds.ana}`);
    expect([acc2.n, acc2.total_xp]).toEqual([1, 50]);
    const [row] = await q(`SELECT arena_type, campaign_id, free_arena_pass, flow_version FROM arena_sessions WHERE id = ${s1}`);
    expect(row).toEqual({ arena_type: 1, campaign_id: BigInt(p1), free_arena_pass: true, flow_version: 2 });
  });

  it('plays to the end: XP per answer, Rails attempt rows, completed; played once; leaderboard ranks answers XP then time', async () => {
    let last: any;
    for (let i = 0; i < 20; i++) last = (await answer('periodic', 'ana', s1)).body.data;
    expect(last.session).toMatchObject({ status: 'completed', endedReason: 'completed', xp: { entry: 50, answers: 200, total: 250 } });
    const [att] = await q(`SELECT COUNT(*)::int AS n, SUM(xp_earned)::int AS xp FROM arena_attempts WHERE arena_session_id = ${s1}`);
    expect(att).toEqual({ n: 20, xp: 200 });
    const xpEvents = await q(`SELECT e.key, COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points ap JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE ap.account_id = ${accountIds.ana} GROUP BY e.key ORDER BY e.key`);
    expect(xpEvents).toEqual([{ key: 'competition_question_correct_first_attempt', n: 20 }, { key: 'main_stage_competition_joined', n: 1 }]);
    // The subject tier, as Rails SessionTierUpdateService: 20 first-try answers of subject 1 = 100 % = tier 1, once per session.
    const tiers = await q(`SELECT tier FROM student_subject_tiers WHERE account_id = ${accountIds.ana} AND sub_category_id = 1`);
    expect(tiers).toEqual([{ tier: 1 }]);
    const hist = await q(`SELECT source_type, old_tier, new_tier, change_type, session_questions, percentage::float AS percentage FROM tier_histories WHERE source_id = ${s1}`);
    expect(hist).toEqual([{ source_type: 'BxBlockEducationalGamification::ArenaSession', old_tier: 3, new_tier: 1, change_type: 'promoted', session_questions: 20, percentage: 100 }]);
    const done = await periodic.start('ana', p1);
    expect(done.status).toBe(409);
    expect(done.body).toMatchObject({ code: 'ALREADY_ATTEMPTED', errors: { endedReason: ['completed'] } });

    await answer('periodic', 'ben', (await periodic.start('ben', p1)).body.data.session.sessionId);
    const board = (await appApi('ben').get(`/periodic-arena/campaigns/${p1}/leaderboard`)).body.data;
    expect(board).toMatchObject({ state: 'live', finalized: false, participants: 2 });
    expect(board.entries.map((e: any) => [e.rank, e.userName ?? e.displayName, e.xp])).toEqual([[1, expect.anything(), 200], [2, expect.anything(), 10]]);
    expect(board.me).toMatchObject({ rank: 2, xp: 10, me: true });
  });

  it('Periodic: after 3 free entries a subscription is needed (402, nothing used); Paid and Learning subscribers enter without using free entries', async () => {
    const p2 = await liveCampaign('Arena 2', 'periodic', [1, 2]);
    await x(`UPDATE accounts SET freemium_arena_attempts_count = 3 WHERE id = ${accountIds.cid}`);
    const paywall = await periodic.start('cid', p2);
    expect(paywall.status).toBe(402);
    expect(paywall.body).toMatchObject({ code: 'PAYMENT_REQUIRED', errors: { reason: ['FREE_ENTRIES_USED'], freeEntriesUsed: ['3'] } });
    expect(await q(`SELECT 1 FROM arena_sessions WHERE account_id = ${accountIds.cid}`)).toEqual([]);
    expect((await appApi('cid').get('/periodic-arena/access')).body.data).toMatchObject({ canEnter: false, reason: 'FREE_ENTRIES_USED' });
    for (const who of ['pay', 'learn']) {
      expect((await periodic.start(who, p2)).status).toBe(201);
      const [a] = await q(`SELECT freemium_arena_attempts_count AS n FROM accounts WHERE id = ${accountIds[who]}`);
      expect(a.n).toBe(0);
    }
  });

  it('Special: a subscription only (no free entry); Paid and Learning count the same', async () => {
    const sp = await liveCampaign('Special Arena 1', 'special', [1, 2]);
    expect((await appApi('cid').get('/special-arena/access')).body.data).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED', freeEntries: { limit: 0 } });
    const nope = await special.start('ana', sp);
    expect(nope.status).toBe(402);
    expect(nope.body.errors.reason).toEqual(['SUBSCRIPTION_REQUIRED']);
    // A Periodic campaign is not reachable through Special routes (and the other way round).
    expect((await special.start('pay', p1)).status).toBe(404);
    const paid = await special.start('pay', sp);
    expect(paid.status).toBe(201);
    expect(paid.body.data.session.xp.entry).toBe(50);
    expect((await special.start('learn', sp)).status).toBe(201);
    expect((await periodic.view('pay', paid.body.data.session.sessionId)).status).toBe(404);
  });

  it('clocks: past the 5 minutes the action is not taken (time_up); exit is final', async () => {
    const p3 = await liveCampaign('Arena 3', 'periodic', [1, 2]);
    const s = (await periodic.start('pay', p3)).body.data.session.sessionId;
    await answer('periodic', 'pay', s);
    await x(`UPDATE arena_sessions SET started_at = started_at - interval '6 minutes' WHERE id = ${s}`);
    const view = (await periodic.view('pay', s)).body.data;
    expect(view.session).toMatchObject({ status: 'timeout', endedReason: 'time_limit', remainingSeconds: 0 });
    expect(view.session.progress.correct).toBe(1);

    const p4 = await liveCampaign('Arena 4', 'periodic', [1, 2]);
    const s4 = (await periodic.start('learn', p4)).body.data.session.sessionId;
    const out = await appApi('learn').post(`/periodic-arena-sessions/${s4}/exit`);
    expect(out.body.data).toMatchObject({ status: 'exited', endedReason: 'exited' });
    expect((await periodic.start('learn', p4)).body.code).toBe('ALREADY_ATTEMPTED');
  });

  it('admin closes a live campaign early: it ends now (end date now, status left for the Rails auto-close), sessions in progress end, nobody can start', async () => {
    const p5 = await liveCampaign('Arena 5', 'periodic', [1, 2]);
    const s = (await periodic.start('pay', p5)).body.data.session.sessionId;
    await answer('periodic', 'pay', s);
    const close = await admin.put(`/campaigns/${p5}`, { status: 2 });
    expect([close.status, close.body.errors]).toEqual([200, undefined]);
    const [c] = await q(`SELECT status, to_date <= ${NOW} AS ended FROM campaigns WHERE id = ${p5}`);
    expect(c).toEqual({ status: 1, ended: true });
    const [sess] = await q(`SELECT status, ended_reason FROM arena_sessions WHERE id = ${s}`);
    expect(sess).toEqual({ status: 2, ended_reason: 'campaign_closed' });
    expect((await appApi('pay').get('/periodic-arena/campaigns')).body.data.campaigns.map((x: any) => x.id)).not.toContain(p5);
    expect((await periodic.start('learn', p5)).body).toMatchObject({ code: 'CAMPAIGN_NOT_AVAILABLE', errors: { reason: ['ended'] } });
    // The answer kept, and its XP.
    const [att] = await q(`SELECT COUNT(*)::int AS n FROM arena_attempts WHERE arena_session_id = ${s}`);
    expect(att.n).toBe(1);
    // A published campaign that has not started is simply closed.
    expect((await admin.put(`/campaigns/${upcoming}`, { status: 2 })).status).toBe(200);
    expect((await q(`SELECT status FROM campaigns WHERE id = ${upcoming}`))[0].status).toBe(2);
  });

  it('a session Rails finalized (auto-close, no reason written) shows why it ended; its tier is left to Rails', async () => {
    const p6 = await liveCampaign('Arena 6', 'periodic', [1, 2]);
    const s = (await periodic.start('learn', p6)).body.data.session.sessionId;
    await answer('periodic', 'learn', s);
    // Rails: an admin closed it in the old admin, then FinalizeStaleSessionsWorker ended the session as timeout.
    await x(`UPDATE campaigns SET status = 2 WHERE id = ${p6}`);
    await x(`UPDATE arena_sessions SET status = 2, completed_at = ${NOW} WHERE id = ${s}`);
    const view = (await periodic.view('learn', s)).body.data.session;
    expect(view).toMatchObject({ status: 'timeout', endedReason: 'campaign_closed', remainingSeconds: 0 });
    expect(await q(`SELECT 1 FROM tier_histories WHERE source_id = ${s}`)).toEqual([]);
    const list = (await appApi('learn').get('/periodic-arena/campaigns')).body.data.campaigns;
    expect(list.map((c: any) => c.id)).not.toContain(p6);
  });

  it('a campaign published by Rails (no frozen questions) gets them at the first start, the same for everyone after', async () => {
    await x(`INSERT INTO campaigns (id, name, arena_type, from_date, to_date, country_ids, grade_ids, lesson_selection_mode, status, lesson_ids, created_at, updated_at)
             VALUES (900, 'Rails campaign', 'periodic', ${NOW} - interval '1 hour', ${NOW} + interval '2 days', '{1}', '{1}', 'manual', 1, '{1,2}', ${NOW}, ${NOW})`);
    const a = (await periodic.start('learn', 900)).body.data.exercises.map((e: any) => e.exerciseId);
    const [c] = await q(`SELECT jsonb_array_length(question_plan->'slots') AS n FROM campaigns WHERE id = 900`);
    expect(c.n).toBe(20);
    const b = (await periodic.start('pay', 900)).body.data.exercises.map((e: any) => e.exerciseId);
    expect(b).toEqual(a);
    // A Rails campaign whose lessons cannot make 20: NO_QUESTIONS, nothing created or used.
    await x(`INSERT INTO campaigns (id, name, arena_type, from_date, to_date, country_ids, grade_ids, lesson_selection_mode, status, lesson_ids, created_at, updated_at)
             VALUES (901, 'Rails short', 'periodic', ${NOW} - interval '1 hour', ${NOW} + interval '2 days', '{1}', '{1}', 'manual', 1, '{4}', ${NOW}, ${NOW})`);
    const short = await periodic.start('cid', 901);
    expect([short.status, short.body.data.availability.availability, short.body.data.session]).toEqual([200, 'NO_QUESTIONS', null]);
  });

  it('sponsors: only active ones (Active switch on and inside the contract); switching one off hides it at once', async () => {
    const list = (await appApi('ana').get('/sponsors?placement=periodic_arena')).body.data.sponsors;
    expect(list.map((s: any) => s.name)).toEqual(['Acme']);
    expect(list[0]).toMatchObject({ typeOfSponsor: 'Corporate', placements: expect.objectContaining({ periodic_arena: true }) });
    await x(`UPDATE sponsors SET status = false WHERE id = 1`);
    expect((await appApi('ana').get('/sponsors')).body.data.sponsors).toEqual([]);
    const live = (await appApi('ana').get('/periodic-arena/campaigns')).body.data.campaigns;
    expect(live.flatMap((c: any) => c.sponsors)).toEqual([]);
    expect((await appApi('ana').get('/sponsors?placement=nowhere')).status).toBe(422);
  });
});
