/**
 * End-to-end tests of Periodic Arena and Special Arena against a real Postgres: the admin builds campaigns (lesson
 * eligibility, the 20 questions with Templates, publishing, closing early), the app lists, enters, resumes and plays them
 * (entry rules, two clocks, 3 attempts, league, XP, Rails rows, leaderboard), the sponsors shown, and the API closes them
 * (official leaderboard, winners, prizes, the gift claim). Needs TEST_DATABASE_URL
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
import { PremiumGrantsService } from '../src/app-api/entitlements/premium-grants.service';
import { XpService } from '../src/app-api/xp/xp.service';
import { CampaignResultsService } from '../src/app-api/campaign-arena/campaign-results.service';
import { AppModule } from '../src/app.module';
import { APP_ENV } from '../src/config/env.module';
import { NotificationsService } from '../src/notifications/notifications.service';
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
    for (const [who, country, grade] of [['ana', 1, 1], ['ben', 1, 1], ['cid', 1, 1], ['pay', 1, 1], ['learn', 1, 1], ['g7', 1, 2], ['hu', 2, 1],
      ['dan', 1, 1], ['eva', 1, 1], ['fay', 1, 1], ['gus', 1, 1], ['hal', 1, 1], ['ivy', 1, 1]] as const) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${NOW}, ${NOW}) RETURNING id`);
      accountIds[who] = Number(a.id);
      // A complete profile (first name, last name, city, school): both arenas need it.
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, first_name, last_name, city, school, category_id, country_id, created_at, updated_at)
        VALUES (${a.id}, '${who}', 'First ${who}', 'Last ${who}', 'Cluj-Napoca', 'School 1', ${grade}, ${country}, ${NOW}, ${NOW})`);
    }
    await x(`UPDATE accounts SET payment_premium = true WHERE id = ${accountIds.pay}`);
    await x(`UPDATE accounts SET total_xp = 1200, learning_premium = true WHERE id = ${accountIds.learn}`);
    // As a claim saves them: active = false (only the old app's "activate", here on the first one, set it to true).
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES (${accountIds.learn}, ${i}, ${NOW}, ${i === 1}, ${NOW}, ${NOW})`);
    // The Special Arena players of the later tests have the 5 Shadows it needs besides Premium.
    for (const who of ['dan', 'eva', 'fay', 'gus', 'hal', 'ivy']) {
      for (let i = 1; i <= 5; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES (${accountIds[who]}, ${i}, ${NOW}, false, ${NOW}, ${NOW})`);
    }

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

  it('plays to the end: XP per answer, Rails attempt rows, completed; played once; the leaderboard only after the end, answers XP then time', async () => {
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
    // While it is live the leaderboard is not shown (each student sees their own score and league).
    const early = await appApi('ben').get(`/periodic-arena/campaigns/${p1}/leaderboard`);
    expect([early.status, early.body.code, early.body.errors.endsAt.length]).toEqual([409, 'LEADERBOARD_NOT_READY', 1]);
    await x(`UPDATE campaigns SET to_date = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE id = ${p1}`);
    const board = (await appApi('ben').get(`/periodic-arena/campaigns/${p1}/leaderboard`)).body.data;
    expect(board).toMatchObject({ state: 'ended', participants: 2 });
    expect(board.entries.map((e: any) => [e.rank, e.userName ?? e.displayName, e.xp])).toEqual([[1, expect.anything(), 200], [2, expect.anything(), 10]]);
    expect(board.me).toMatchObject({ rank: 2, xp: 10, me: true });
  });

  it('Periodic: after 3 free competitions Premium is needed (402, nothing used); Paid and Learning Premium (1000 XP, no Shadows) enter without free entries', async () => {
    const p2 = await liveCampaign('Arena 2', 'periodic', [1, 2]);
    await x(`UPDATE accounts SET freemium_arena_attempts_count = 3 WHERE id = ${accountIds.cid}`);
    const paywall = await periodic.start('cid', p2);
    expect(paywall.status).toBe(402);
    expect(paywall.body).toMatchObject({ code: 'PAYMENT_REQUIRED', errors: { reason: ['FREE_ENTRIES_USED'], freeEntriesUsed: ['3'] } });
    expect(await q(`SELECT 1 FROM arena_sessions WHERE account_id = ${accountIds.cid}`)).toEqual([]);
    expect((await appApi('cid').get('/periodic-arena/access')).body.data).toMatchObject({ canEnter: false, reason: 'FREE_ENTRIES_USED' });
    // 1000 XP is Learning Premium, with no Shadow at all.
    await x(`UPDATE accounts SET total_xp = 1000 WHERE id = ${accountIds.cid}`);
    expect((await appApi('cid').get('/periodic-arena/access')).body.data).toMatchObject({ canEnter: true, reason: 'SUBSCRIBED', subscription: { learning: true, learningProgress: { shadows: 0, shadowsNeeded: 0 } } });
    for (const who of ['pay', 'learn', 'cid']) {
      expect((await periodic.start(who, p2)).status).toBe(201);
      const [a] = await q(`SELECT freemium_arena_attempts_count AS n FROM accounts WHERE id = ${accountIds[who]}`);
      expect(a.n).toBe(who === 'cid' ? 3 : 0);
    }
    await x(`UPDATE accounts SET total_xp = 0 WHERE id = ${accountIds.cid}`);
  });

  it('Special: Premium AND 5 Shadows (no free entry); Paid and Learning Premium count the same', async () => {
    const sp = await liveCampaign('Special Arena 1', 'special', [1, 2]);
    expect((await appApi('cid').get('/special-arena/access')).body.data).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED', freeEntries: { limit: 0 } });
    const nope = await special.start('ana', sp);
    expect(nope.status).toBe(402);
    expect(nope.body.errors.reason).toEqual(['SUBSCRIPTION_REQUIRED']);
    // A Periodic campaign is not reachable through Special routes (and the other way round).
    expect((await special.start('pay', p1)).status).toBe(404);
    // Paid Premium without the 5 Shadows: refused, nothing created.
    expect((await appApi('pay').get('/special-arena/access')).body.data).toMatchObject({ canEnter: false, reason: 'SHADOWS_REQUIRED', subscription: { active: true, learningProgress: { shadows: 0, shadowsNeeded: 5 } } });
    const few = await special.start('pay', sp);
    expect([few.status, few.body.code, few.body.errors]).toEqual([403, 'SHADOWS_REQUIRED', { reason: ['SHADOWS_REQUIRED'], shadows: ['0'], shadowsNeeded: ['5'] }]);
    expect(await q(`SELECT 1 FROM arena_sessions WHERE account_id = ${accountIds.pay} AND campaign_id = ${sp}`)).toEqual([]);
    for (let i = 1; i <= 5; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES (${accountIds.pay}, ${i}, ${NOW}, false, ${NOW}, ${NOW})`);
    const paid = await special.start('pay', sp);
    expect(paid.status).toBe(201);
    expect(paid.body.data.session.xp.entry).toBe(50);
    expect((await special.start('learn', sp)).status).toBe(201);
    expect((await periodic.view('pay', paid.body.data.session.sessionId)).status).toBe(404);
  });

  it('Premium comes from the grants (db change 030): a gift opens both arenas and ends on time; what was started stays playable', async () => {
    const grants = app.get(PremiumGrantsService);
    const id = BigInt(accountIds.hal);
    const access = async (kind: string) => (await appApi('hal').get(`/${kind}-arena/access`)).body.data;
    const p = await liveCampaign('Gift Periodic', 'periodic', [1, 2]);
    const s = await liveCampaign('Gift Special', 'special', [1, 2]);
    await x(`UPDATE accounts SET freemium_arena_attempts_count = 3 WHERE id = ${id}`);
    // Freemium with 5 Shadows and no free competition left: neither arena.
    expect([(await access('periodic')).reason, (await access('special')).reason]).toEqual(['FREE_ENTRIES_USED', 'SUBSCRIPTION_REQUIRED']);
    expect([(await periodic.start('hal', p)).status, (await special.start('hal', s)).status]).toEqual([402, 402]);

    await prisma.$transaction((tx) => grants.give(tx, { accountId: id, source: 'gift', endsAt: new Date(Date.now() + 3_600_000), actor: { type: 'system' } }));
    expect([(await access('periodic')).reason, (await access('special')).reason]).toEqual(['SUBSCRIBED', 'SUBSCRIBED']);
    const sp = await special.start('hal', s);
    const pe = await periodic.start('hal', p);
    expect([sp.status, pe.status]).toEqual([201, 201]);
    expect((await q(`SELECT freemium_arena_attempts_count AS n FROM accounts WHERE id = ${id}`))[0].n).toBe(3);

    // The gift runs out. payment_premium still says true (no job ran): the arenas do not trust it.
    await x(`UPDATE premium_grants SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' WHERE account_id = ${id}`);
    expect((await q(`SELECT payment_premium FROM accounts WHERE id = ${id}`))[0].payment_premium).toBe(true);
    expect([(await access('periodic')).reason, (await access('special')).reason]).toEqual(['FREE_ENTRIES_USED', 'SUBSCRIPTION_REQUIRED']);
    // The entry was taken with attempt 1: the attempt goes on and the 2nd one can still be started; another competition cannot.
    expect((await answer('special', 'hal', sp.body.data.session.sessionId)).status).toBe(200);
    expect((await appApi('hal').post(`/periodic-arena-sessions/${pe.body.data.session.sessionId}/exit`)).status).toBeLessThan(300);
    expect((await appApi('hal').post(`/periodic-arena/campaigns/${p}/sessions`, { attemptNumber: 2 })).status).toBe(201);
    const other = await liveCampaign('After the gift', 'periodic', [1, 2]);
    expect((await periodic.start('hal', other)).body.code).toBe('PAYMENT_REQUIRED');

    // Learning Premium alone, with the 5 Shadows.
    await x(`UPDATE accounts SET total_xp = 1000 WHERE id = ${id}`);
    expect([(await access('periodic')).reason, (await access('special')).reason]).toEqual(['SUBSCRIBED', 'SUBSCRIBED']);

    // Back to what the later tests expect of this student.
    for (const sid of [sp.body.data.session.sessionId]) await appApi('hal').post(`/special-arena-sessions/${sid}/exit`);
    await x(`DELETE FROM premium_grants WHERE account_id = ${id}`);
    await x(`UPDATE accounts SET payment_premium = NULL, total_xp = 0, freemium_arena_attempts_count = 0 WHERE id = ${id}`);
  });

  it('both arenas need first name, last name, city and school, for every new attempt (403, nothing used)', async () => {
    const p = await liveCampaign('Profile check', 'periodic', [1, 2]);
    const sp = await liveCampaign('Profile check special', 'special', [1, 2]);
    await x(`UPDATE bx_block_profile_profiles SET last_name = ' ', city = NULL, city_id = NULL, school = '' WHERE account_id = ${accountIds.learn}`);
    for (const [kind, id] of [['periodic', p], ['special', sp]] as const) {
      expect((await appApi('learn').get(`/${kind}-arena/access`)).body.data).toMatchObject({ canEnter: false, reason: 'PROFILE_REQUIRED', profile: { complete: false, missing: ['lastName', 'city', 'school'] } });
      const r = await arena(kind).start('learn', id);
      expect([r.status, r.body.code, r.body.errors]).toEqual([403, 'PROFILE_REQUIRED', { missing: ['lastName', 'city', 'school'] }]);
    }
    expect(await q(`SELECT 1 FROM arena_sessions WHERE account_id = ${accountIds.learn} AND campaign_id IN (${p}, ${sp})`)).toEqual([]);
    // Completed (a city and school picked from the lists count too): it enters.
    await x(`UPDATE bx_block_profile_profiles SET last_name = 'Pop', city_id = 1, school_id = 1 WHERE account_id = ${accountIds.learn}`);
    const first = await periodic.start('learn', p);
    expect(first.status).toBe(201);
    // Attempt 2 checks it again.
    await appApi('learn').post(`/periodic-arena-sessions/${first.body.data.session.sessionId}/exit`);
    await x(`UPDATE bx_block_profile_profiles SET first_name = NULL WHERE account_id = ${accountIds.learn}`);
    await x(`UPDATE accounts SET first_name = NULL WHERE id = ${accountIds.learn}`);
    const second = await startNo('periodic', 'learn', p, 2);
    expect([second.status, second.body.code, second.body.errors?.missing]).toEqual([403, 'PROFILE_REQUIRED', ['firstName']]);
    await x(`UPDATE bx_block_profile_profiles SET first_name = 'First learn', city = 'Cluj-Napoca', school = 'School 1', city_id = NULL, school_id = NULL WHERE account_id = ${accountIds.learn}`);
  });

  it('clocks: 5 minutes of active time, used up the session ends (time_limit); exit is final', async () => {
    const p3 = await liveCampaign('Arena 3', 'periodic', [1, 2]);
    const s = (await periodic.start('pay', p3)).body.data.session.sessionId;
    await answer('periodic', 'pay', s);
    // 6 minutes on the second question, then the app pauses: the 5 minutes are used up.
    await x(`UPDATE arena_sessions SET last_activity_at = last_activity_at - interval '6 minutes' WHERE id = ${s}`);
    expect((await appApi('pay').post(`/periodic-arena-sessions/${s}/pause`)).body.data).toMatchObject({ status: 'timeout', endedReason: 'time_limit' });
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

  // ------------------------------------------------------------------ 3 attempts, leagues, results (change 018)

  const results = () => app.get(CampaignResultsService);
  const startNo = (kind: string, who: string, id: number, attemptNumber?: number) => appApi(who).post(`/${kind}-arena/campaigns/${id}/sessions`, attemptNumber ? { attemptNumber } : {});
  const item = async (kind: string, who: string, id: number) => (await appApi(who).get(`/${kind}-arena/campaigns/${id}`)).body.data;
  const account = async (who: string) => (await q(`SELECT total_xp, freemium_arena_attempts_count AS free FROM accounts WHERE id = ${accountIds[who]}`))[0];
  const endNow = (id: number) => x(`UPDATE campaigns SET to_date = ${NOW} WHERE id = ${id}`);
  /** Starts an attempt, answers `right` questions right the first time, then leaves it (or finishes it: the rest answered right after a wrong answer). */
  async function play(kind: 'periodic' | 'special', who: string, id: number, attemptNumber: number, right: number, finish = false, seconds?: number) {
    const started = await startNo(kind, who, id, attemptNumber);
    expect([who, started.status, started.body.code]).toEqual([who, 201, undefined]);
    const sid = started.body.data.session.sessionId as number;
    let last: any = null;
    for (let i = 0; i < right; i++) last = (await answer(kind, who, sid)).body.data;
    if (finish) {
      for (let i = right; i < 20; i++) {
        await answer(kind, who, sid, false);
        last = (await answer(kind, who, sid)).body.data;
      }
    } else if (right < 20) last = { session: (await appApi(who).post(`/${kind}-arena-sessions/${sid}/exit`)).body.data };
    // The answer that completes the attempt says what it did to the streak (an arena is no Lesson: no daily goal XP).
    if (last.session.status === 'completed') expect(last.goals).toMatchObject({ currentStreak: expect.any(Number), streakExtended: expect.any(Boolean), dailyGoalXp: 0, streakGoalXp: expect.any(Number) });
    if (seconds != null) await x(`UPDATE arena_sessions SET score_seconds = ${seconds} WHERE id = ${sid}`);
    return { sid, session: last.session, exercises: started.body.data.exercises as any[] };
  }

  it.each(['periodic', 'special'] as const)('%s: 3 attempts, the best one counts; league at once; XP only for what improves the best score; a 4th is refused', async (kind) => {
    await x(`UPDATE sponsors SET status = true WHERE id = 1`);
    await x(`UPDATE accounts SET payment_premium = true WHERE id IN (${['eva', 'fay', 'gus', 'hal', 'ivy'].map((w) => accountIds[w]).join(',')})`);
    if (kind === 'special') await x(`UPDATE accounts SET payment_premium = true WHERE id = ${accountIds.dan}`);
    const id = await liveCampaign(`Three ${kind}`, kind, [1, 2]);
    const xp0 = await account('dan');

    const first = await play(kind, 'dan', id, 1, 9);
    expect(first.session).toMatchObject({ attemptNumber: 1, attemptsLeft: 2, score: 90, bestScore: 90, xp: { entry: 50, answers: 90, credited: 90, total: 140 }, league: { name: 'CHALLENGER', official: false, next: 'ELITE', pointsToNext: 10 } });
    let c = await item(kind, 'dan', id);
    expect(c).toMatchObject({ state: 'live', attempts: { max: 3, used: 1, left: 2, next: 2, nextSeconds: 300 }, resultStatus: 'PROVISIONAL', canStart: true, canResume: false, bestAttempt: { attemptNumber: 1, score: 90 } });

    // Without the number (an old client, a repeated call) or with a wrong one nothing is started.
    for (const n of [undefined, 1, 3]) {
      const r = await startNo(kind, 'dan', id, n);
      expect([r.status, r.body.code, r.body.errors.nextAttempt, r.body.errors.attemptsLeft]).toEqual([409, 'ALREADY_ATTEMPTED', ['2'], ['2']]);
    }
    expect((await startNo(kind, 'dan', id, 4)).status).toBe(422);

    const second = await play(kind, 'dan', id, 2, 14);
    expect(second.session).toMatchObject({ attemptNumber: 2, attemptsLeft: 1, score: 140, bestScore: 140, xpEarned: 50, xp: { entry: 0, answers: 140, credited: 50, total: 50 }, league: { name: 'ELITE', next: 'LEGEND', pointsToNext: 20 } });
    const third = await play(kind, 'dan', id, 3, 12);
    expect(third.session).toMatchObject({ attemptNumber: 3, attemptsLeft: 0, score: 120, bestScore: 140, xp: { credited: 0 }, league: { name: 'ELITE' } });

    // 50 joining + 140 (the best score), not 50 x 3 + 350; one entry.
    const xp1 = await account('dan');
    expect(xp1.total_xp - xp0.total_xp).toBe(190);
    expect(xp1.free - xp0.free).toBe(kind === 'periodic' ? 1 : 0);

    // Three records, the same exercises in the same order, other Template values each time.
    const rows = await q(`SELECT attempt_number, score_xp, free_arena_pass FROM arena_sessions WHERE campaign_id = ${id} AND account_id = ${accountIds.dan} ORDER BY id`);
    expect(rows).toEqual([1, 2, 3].map((n, i) => ({ attempt_number: n, score_xp: [90, 140, 120][i], free_arena_pass: kind === 'periodic' && n === 1 })));
    const runs = [first, second, third].map((r) => r.exercises);
    for (const r of runs) expect(r.map((e) => e.exerciseId)).toEqual(runs[0].map((e) => e.exerciseId));
    const questions = runs.flatMap((r) => r.filter((e) => e.template).map((e) => e.content.question));
    expect([questions.length, new Set(questions).size]).toEqual([6, 6]);

    // The subject tier: from the first attempt only.
    const sids = await q(`SELECT id, attempt_number FROM arena_sessions WHERE campaign_id = ${id} AND account_id = ${accountIds.dan} ORDER BY id`);
    const tiers = await q(`SELECT source_id FROM tier_histories WHERE source_id IN (${sids.map((s: any) => s.id).join(',')})`);
    expect(tiers.map((t: any) => t.source_id)).toEqual([sids[0].id]);

    const fourth = await startNo(kind, 'dan', id, 3);
    expect([fourth.status, fourth.body.code, fourth.body.errors.attemptsLeft]).toEqual([409, 'ALREADY_ATTEMPTED', ['0']]);
    c = await item(kind, 'dan', id);
    expect(c).toMatchObject({ attempts: { used: 3, left: 0, next: null, nextSeconds: null }, attempt: { attemptNumber: 3, score: 120 }, bestAttempt: { attemptNumber: 2, score: 140 }, league: { name: 'ELITE' }, resultStatus: 'WAITING', result: null, canStart: false });
    expect(c.attempts.list.map((a: any) => [a.attemptNumber, a.score, a.best])).toEqual([[1, 90, false], [2, 140, true], [3, 120, false]]);
    // The leaderboard waits for the end; then one row per student, with the best attempt.
    expect((await appApi('dan').get(`/${kind}-arena/campaigns/${id}/leaderboard`)).body.code).toBe('LEADERBOARD_NOT_READY');
    await endNow(id);
    const board = (await appApi('dan').get(`/${kind}-arena/campaigns/${id}/leaderboard`)).body.data;
    expect(board.entries.map((e: any) => [e.xp, e.league, e.me])).toEqual([[140, 'ELITE', true]]);
  });

  it('an answer that only partly improves the best score credits that part', async () => {
    const id = await liveCampaign('Partial', 'periodic', [1, 2]);
    await play('periodic', 'eva', id, 1, 1);
    const sid = (await startNo('periodic', 'eva', id, 2)).body.data.session.sessionId;
    await answer('periodic', 'eva', sid, false);
    const half = (await answer('periodic', 'eva', sid)).body.data;
    expect([half.xpAwarded, half.xpCredited]).toEqual([5, 0]);
    const next = (await answer('periodic', 'eva', sid)).body.data;
    expect([next.xpAwarded, next.xpCredited, next.session.score, next.session.league]).toEqual([10, 5, 15, null]);
    const [s] = await q(`SELECT score_xp, (SELECT SUM(xp_earned)::int FROM arena_attempts WHERE arena_session_id = ${sid}) AS rails FROM arena_sessions WHERE id = ${sid}`);
    expect(s).toEqual({ score_xp: 15, rails: 15 });
  });

  it('time limits: an attempt started 2 minutes before the end has 2 minutes; the real end is saved; none can start after it', async () => {
    const id = await liveCampaign('Last minutes', 'periodic', [1, 2]);
    await x(`UPDATE campaigns SET to_date = ${NOW} + interval '2 minutes' WHERE id = ${id}`);
    expect((await item('periodic', 'fay', id)).attempts.nextSeconds).toBeLessThanOrEqual(120);
    const started = (await startNo('periodic', 'fay', id)).body.data.session;
    expect(started.remainingSeconds).toBeGreaterThan(110);
    expect(started.remainingSeconds).toBeLessThanOrEqual(120);
    expect(started.endsAt).toBe(started.campaignEndsAt);
    await answer('periodic', 'fay', started.sessionId);
    // The campaign's end passed 30 seconds ago, the student never came back in between.
    await x(`UPDATE campaigns SET to_date = ${NOW} - interval '30 seconds' WHERE id = ${id}`);
    await x(`UPDATE arena_sessions SET last_activity_at = ${NOW} - interval '150 seconds' WHERE id = ${started.sessionId}`);
    const late = await answer('periodic', 'fay', started.sessionId).catch(() => null);
    expect(late).toBeNull(); // the view already ended it: no current question
    const view = (await periodic.view('fay', started.sessionId)).body.data.session;
    expect(view).toMatchObject({ status: 'timeout', endedReason: 'campaign_ended', score: 10, attemptsLeft: 0 });
    const [s] = await q(`SELECT s.completed_at = c.to_date AS real_end FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id WHERE s.id = ${started.sessionId}`);
    expect(s.real_end).toBe(true);
    for (const [who, n] of [['fay', 2], ['gus', undefined]] as const) {
      const r = await startNo('periodic', who, id, n);
      expect([r.status, r.body.code, r.body.errors.reason]).toEqual([409, 'CAMPAIGN_NOT_AVAILABLE', ['ended']]);
    }
    expect((await q(`SELECT COUNT(*)::int AS n FROM arena_sessions WHERE campaign_id = ${id}`))[0].n).toBe(1);
  });

  it('time limits: an action sent after the limit is not taken; a repeated one gets its first answer; exactly 5 minutes are counted', async () => {
    const id = await liveCampaign('Too late', 'periodic', [1, 2]);
    const { session, exercises } = (await startNo('periodic', 'fay', id)).body.data;
    const first = exercises[0];
    const body = { requestId: randomUUID(), answer: { optionKeys: [first.content.options.find((o: any) => o.text === 'Yes').key] } };
    const url = `/periodic-arena-sessions/${session.sessionId}/exercises/${first.exerciseId}/answer`;
    const ok = (await appApi('fay').post(url, body)).body.data;
    expect(ok.result).toBe('correct');
    // 8 minutes on the second question (a stretch counts 5 minutes at most): the time runs out before the answer.
    await x(`UPDATE arena_sessions SET last_activity_at = ${NOW} - interval '8 minutes' WHERE id = ${session.sessionId}`);
    const second = exercises[1];
    const late = (await appApi('fay').post(`/periodic-arena-sessions/${session.sessionId}/exercises/${second.exerciseId}/answer`, { requestId: randomUUID(), answer: { optionKeys: [second.content.options[0].key] } })).body.data;
    expect(late).toMatchObject({ result: 'time_up', xpAwarded: 0, xpCredited: 0, session: { status: 'timeout', endedReason: 'time_limit', score: 10 } });
    expect((await appApi('fay').post(url, body)).body.data).toEqual(ok);
    const [s] = await q(`SELECT (SELECT SUM(time_spent_seconds)::int FROM arena_session_items WHERE arena_session_id = ${session.sessionId}) AS seconds, score_xp FROM arena_sessions WHERE id = ${session.sessionId}`);
    expect(s).toEqual({ seconds: 300, score_xp: 10 });
  });

  it('ranking time is active time: paused time never counts, and the attempt resumes with its time', async () => {
    const id = await liveCampaign('Pauses', 'periodic', [1, 2]);
    const sid = (await startNo('periodic', 'fay', id)).body.data.session.sessionId;
    // 30 s on screen, then paused for 100 s.
    await x(`UPDATE arena_sessions SET last_activity_at = last_activity_at - interval '30 seconds' WHERE id = ${sid}`);
    const paused = (await appApi('fay').post(`/periodic-arena-sessions/${sid}/pause`)).body.data;
    await x(`UPDATE arena_sessions SET started_at = started_at - interval '100 seconds', last_activity_at = last_activity_at - interval '100 seconds', paused_at = paused_at - interval '100 seconds' WHERE id = ${sid}`);
    const resumed = await startNo('periodic', 'fay', id);
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.session.remainingSeconds).toBe(paused.remainingSeconds);
    await answer('periodic', 'fay', sid);
    const [s] = await q(`SELECT score_seconds, (SELECT SUM(time_spent_seconds)::int FROM arena_session_items WHERE arena_session_id = ${sid}) AS active FROM arena_sessions WHERE id = ${sid}`);
    expect(s.score_seconds).toBe(s.active);
    expect(s.score_seconds).toBeGreaterThanOrEqual(30);
    expect(s.score_seconds).toBeLessThan(40);
  });

  it('two taps or two devices start attempt 2 together: one attempt, the other call resumes it', async () => {
    const id = await liveCampaign('Together', 'special', [1, 2]);
    await play('special', 'gus', id, 1, 1);
    const both = await Promise.all([1, 2, 3].map(() => startNo('special', 'gus', id, 2)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(both.map((r) => r.body.data.session.sessionId)).size).toBe(1);
    expect((await q(`SELECT COUNT(*)::int AS n FROM arena_sessions WHERE campaign_id = ${id}`))[0].n).toBe(2);
    // The database refuses a second open attempt and a 4th one, whatever the code does.
    const insert = (n: number, status: number) => x(`INSERT INTO arena_sessions (account_id, campaign_id, arena_type, status, flow_version, attempt_number, created_at, updated_at) VALUES (${accountIds.gus}, ${id}, 2, ${status}, 2, ${n}, ${NOW}, ${NOW})`);
    await expect(insert(3, 0)).rejects.toThrow(/23505/);
    await expect(insert(2, 1)).rejects.toThrow(/23505/);
    await expect(insert(4, 1)).rejects.toThrow(/attempt_number/);
  });

  it('a start during the closing waits for it, and is refused: nothing created', async () => {
    const id = await liveCampaign('Closing', 'periodic', [1, 2]);
    let started: Promise<any> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('campaign-results:${id}'))::text`);
      started = startNo('periodic', 'gus', id).then((r) => r);
      await new Promise((r) => setTimeout(r, 400));
      await tx.$executeRawUnsafe(`UPDATE campaigns SET status = 2 WHERE id = ${id}`);
    });
    const r = await started;
    expect([r.status, r.body.code, r.body.errors.reason]).toEqual([409, 'CAMPAIGN_NOT_AVAILABLE', ['closed']]);
    expect(await q(`SELECT 1 FROM arena_sessions WHERE campaign_id = ${id}`)).toEqual([]);
  });

  it('closing: the official leaderboard from the best attempts, winners passed on, XP pending until claimed, all of it once', async () => {
    await x(`INSERT INTO reward_gifts (id, name, description, created_at, updated_at) VALUES (1, 'Headphones', 'd', ${NOW}, ${NOW})`);
    await x(`INSERT INTO active_storage_blobs (id, key, filename, content_type, byte_size, checksum, service_name, created_at) VALUES (901, 'gift-key', 'gift.png', 'image/png', 10, 'x', 'local', ${NOW})`);
    await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) VALUES ('image', 'BxBlockEducationalGamification::RewardGift', 1, 901, ${NOW})`);
    const id = await liveCampaign('Finals', 'periodic', [1, 2]);
    await x(`UPDATE campaign_rewards SET prize_type = 0, reward_gift_id = 1, xp_amount = NULL WHERE campaign_id = ${id} AND reward_type = 0`);
    await x(`UPDATE campaign_rewards SET xp_amount = 40 WHERE campaign_id = ${id} AND reward_type <> 0`);

    await play('periodic', 'eva', id, 1, 3);
    await play('periodic', 'eva', id, 2, 20, false, 150); // all right: 200, first on XP, Quick Solver, streak and rate
    await play('periodic', 'fay', id, 1, 20, false, 170); // also all right, slower
    await play('periodic', 'gus', id, 1, 8, true, 280); // 8 right the first time, the rest after a wrong answer: 140, streak 8
    await play('periodic', 'hal', id, 1, 4, true, 290); // 4 right the first time: 120
    await play('periodic', 'pay', id, 1, 19); // 190, left: no completed prize, but a deleted account below would rank
    const open = (await startNo('periodic', 'ivy', id)).body.data.session.sessionId; // opened, never answered, never closed
    const open2 = (await startNo('periodic', 'fay', id, 2)).body.data.session.sessionId; // a worse 2nd attempt, the app closed
    await answer('periodic', 'fay', open2);
    await results().run(); // the campaigns of the tests above; this one is still live
    expect((await q(`SELECT status, leaderboard_finalized AS f FROM campaigns WHERE id = ${id}`))[0]).toEqual({ status: 1, f: false });
    const xp = Object.fromEntries(await Promise.all(['eva', 'fay', 'gus', 'hal', 'pay', 'ivy'].map(async (w) => [w, (await account(w)).total_xp])));
    await endNow(id);
    expect(await item('periodic', 'eva', id)).toMatchObject({ state: 'ended', resultStatus: 'CALCULATING', result: null, league: { official: false }, attempts: { left: 0 }, canStart: false });
    // Two servers at once, then once more: built once.
    const other = new CampaignResultsService(prisma as any, app.get(XpService), app.get(NotificationsService), app.get(APP_ENV));
    const built = await Promise.all([results().build(BigInt(id)), other.build(BigInt(id))]);
    expect(built.filter(Boolean)).toHaveLength(1);
    expect(await results().build(BigInt(id))).toBe(false);

    expect((await q(`SELECT status, leaderboard_finalized FROM campaigns WHERE id = ${id}`))[0]).toEqual({ status: 2, leaderboard_finalized: true });
    expect(await q(`SELECT id, status FROM arena_sessions WHERE id IN (${open}, ${open2}) ORDER BY id`)).toEqual([{ id: BigInt(open), status: 2 }, { id: BigInt(open2), status: 2 }]);
    const nameOf = Object.fromEntries(Object.entries(accountIds).map(([k, v]) => [String(v), k]));
    const lb = await q(`SELECT account_id, xp, ranking, league, time_seconds, attempts_used, arena_type FROM campaign_leaderboards WHERE campaign_id = ${id} ORDER BY ranking`);
    expect(lb.map((l: any) => [nameOf[String(l.account_id)], l.ranking, l.xp, l.league, l.attempts_used])).toEqual([
      ['eva', 1, 200, 'legend', 2], ['fay', 2, 200, 'legend', 2], ['pay', 3, 190, 'legend', 1], ['gus', 4, 140, 'elite', 1], ['hal', 5, 120, 'elite', 1],
    ]);
    expect(lb[0]).toMatchObject({ time_seconds: 150, arena_type: 'periodic' });
    const prizes = await q(`SELECT account_id, reward_type, prize_type, status, xp_amount, rank, reward_gift_name FROM campaign_reward_allocations WHERE campaign_id = ${id} ORDER BY reward_type`);
    expect(prizes.map((p: any) => [nameOf[String(p.account_id)], p.reward_type, p.prize_type, p.status, p.xp_amount, p.reward_gift_name])).toEqual([
      ['eva', 0, 0, 0, null, 'Headphones'], // the gift waits for the address
      ['fay', 1, 1, 0, 40, null], // Quick Solver: eva is faster but has a prize
      ['gus', 2, 1, 0, 40, null], // the longest streak of those left
      ['hal', 3, 1, 0, 40, null],
    ]);
    // XP prizes are pending (db change 026): nothing is credited until each winner claims it.
    for (const w of ['eva', 'fay', 'gus', 'hal', 'pay', 'ivy']) expect([w, (await account(w)).total_xp - xp[w]]).toEqual([w, 0]);
    expect((await item('periodic', 'gus', id)).result.prize).toMatchObject({ rewardType: 'FIVE_IN_A_ROW', type: 'XP', xpAmount: 40, status: 'pending', canClaim: true });
    for (const w of ['fay', 'gus', 'hal']) {
      const prizeId = (await item('periodic', w, id)).result.prize.prizeId;
      expect([w, (await appApi(w).post(`/me/competition-prizes/${prizeId}/claim`, {})).status]).toEqual([w, 200]);
    }
    for (const [w, plus] of [['eva', 0], ['fay', 40], ['gus', 40], ['hal', 40], ['pay', 0], ['ivy', 0]] as const) expect([w, (await account(w)).total_xp - xp[w]]).toEqual([w, plus]);
    // Each XP prize has its XP history row (the allocation as source), never multiplied; the gift has none.
    const prizeXp = await q(`SELECT ap.account_id, ap.xp, ap.accounts_booster_id, ap.metadata FROM bx_block_educational_gamification_accounts_event_points ap
       JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
      WHERE e.key = 'campaign_reward_xp' AND (ap.metadata->>'campaign_id')::int = ${id} ORDER BY ap.id`);
    const allocations = await q(`SELECT id, account_id, reward_type FROM campaign_reward_allocations WHERE campaign_id = ${id} AND prize_type = 1 ORDER BY account_id`);
    expect(prizeXp.map((p: any) => [Number(p.account_id), p.xp, p.accounts_booster_id, p.metadata.source_type, p.metadata.source_id, p.metadata.base_xp]).sort())
      .toEqual(allocations.map((a: any) => [Number(a.account_id), 40, null, 'CampaignRewardAllocation', Number(a.id), 40]).sort());

    // What each student sees.
    const eva = await item('periodic', 'eva', id);
    expect(eva).toMatchObject({ resultStatus: 'FINAL', league: { name: 'LEGEND', official: true, next: null }, result: { rank: 1, participants: 5, league: 'LEGEND', score: 200, timeSeconds: 150, attemptsUsed: 2, bestAttemptNumber: 2, prize: { rewardType: 'XP_RANKING', type: 'PHYSICAL', name: 'Headphones', status: 'pending', canClaim: true } } });
    expect((await item('periodic', 'gus', id)).result.prize).toMatchObject({ rewardType: 'FIVE_IN_A_ROW', type: 'XP', xpAmount: 40, status: 'credited', canClaim: false });
    expect((await item('periodic', 'pay', id)).result).toMatchObject({ rank: 3, league: 'LEGEND', prize: null });
    expect(await item('periodic', 'ivy', id)).toMatchObject({ resultStatus: 'FINAL', league: { name: 'CHALLENGER' }, result: { rank: null, score: 0, prize: null } });
    const board = (await appApi('fay').get(`/periodic-arena/campaigns/${id}/leaderboard`)).body.data;
    expect(board).toMatchObject({ state: 'ended', finalized: true, participants: 5, me: { rank: 2, xp: 200, league: 'LEGEND' } });

    // The gift: claimed once with an address, then shipped by the admin as before.
    const address = { fullName: 'Eva Pop', email: 'p@example.com', phone: '+40722123456', addressLine1: 'Str. 1', city: 'Cluj-Napoca', country: 'Romania', postalCode: '400114' };
    const claim = (who: string, b: object = address) => appApi(who).post(`/periodic-arena/campaigns/${id}/prize/claim`, b);
    expect((await claim('eva', { fullName: 'Eva Pop' })).status).toBe(422);
    const claimed = await claim('eva');
    expect([claimed.status, claimed.body.data.result.prize.status, claimed.body.data.result.prize.canClaim]).toEqual([200, 'claimed', false]);
    expect([(await claim('eva')).body.code, (await claim('gus')).body.code, (await claim('pay')).status]).toEqual(['REWARD_NOT_CLAIMABLE', 'REWARD_NOT_CLAIMABLE', 404]);
    expect((await appApi('eva').post(`/special-arena/campaigns/${id}/prize/claim`, address)).status).toBe(404);
    const [gift] = await q(`SELECT id FROM campaign_reward_allocations WHERE campaign_id = ${id} AND reward_type = 0`);
    expect((await q(`SELECT blob_id FROM active_storage_attachments WHERE record_type = 'BxBlockEducationalGamification::CampaignRewardAllocation' AND record_id = ${gift.id}`))).toEqual([{ blob_id: 901n }]);
    // A physical prize waits for a parent.
    const early = await admin.post(`/campaigns/${id}/rewards/${gift.id}/ship`, { trackingNumber: 'RO123' });
    expect([early.status, early.body.message]).toEqual([422, 'The student has not asked a parent to confirm yet.']);
    await x(`INSERT INTO parent_consents (account_id, parent_email, status, requested_at, decided_at, created_at, updated_at) SELECT account_id, 'mum@tedix.test', 'accepted', now(), now(), now(), now() FROM campaign_reward_allocations WHERE id = ${gift.id}`);
    const ship = await admin.post(`/campaigns/${id}/rewards/${gift.id}/ship`, { trackingNumber: 'RO123' });
    expect([200, 201]).toContain(ship.status);
    expect((await item('periodic', 'eva', id)).result.prize).toMatchObject({ status: 'shipped', trackingNumber: 'RO123' });
  }, 60_000);

  it('XP prizes are allocated pending (no XP, no history row) and credited once when claimed', async () => {
    {
      const id = await liveCampaign('Claim mode', 'periodic', [1, 2]);
      await x(`UPDATE campaign_rewards SET xp_amount = 35 WHERE campaign_id = ${id}`);
      await play('periodic', 'eva', id, 1, 20, false, 150);
      await play('periodic', 'fay', id, 1, 10, true, 200);
      const xp0 = Object.fromEntries(await Promise.all(['eva', 'fay'].map(async (w) => [w, (await account(w)).total_xp])));
      await endNow(id);
      expect(await results().build(BigInt(id))).toBe(true);
      const prizes = await q(`SELECT id, account_id, prize_type, status, xp_amount, credited_at FROM campaign_reward_allocations WHERE campaign_id = ${id} ORDER BY id`);
      expect(prizes.length).toBe(2);
      expect(prizes.map((p: any) => [p.prize_type, p.status, p.xp_amount, p.credited_at])).toEqual([[1, 0, 35, null], [1, 0, 35, null]]);
      const history = () => q(`SELECT ap.account_id, ap.xp, ap.metadata FROM bx_block_educational_gamification_accounts_event_points ap
         JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE e.key = 'campaign_reward_xp' AND (ap.metadata->>'campaign_id')::int = ${id}`);
      expect(await history()).toEqual([]);
      for (const w of ['eva', 'fay']) expect([w, (await account(w)).total_xp]).toEqual([w, xp0[w]]);

      // The competition shows it waiting, with its id in Competition Prizes; the arena's address claim refuses XP.
      const evaPrize = prizes.find((p: any) => Number(p.account_id) === accountIds.eva);
      const shown = (await item('periodic', 'eva', id)).result.prize;
      expect(shown).toMatchObject({ prizeId: `periodic-${evaPrize.id}`, type: 'XP', xpAmount: 35, status: 'pending', canClaim: true });
      const address = { fullName: 'Eva Pop', email: 'p@example.com', phone: '+40722123456', addressLine1: 'Str. 1', city: 'Cluj-Napoca', country: 'Romania', postalCode: '400114' };
      expect((await appApi('eva').post(`/periodic-arena/campaigns/${id}/prize/claim`, address)).body.code).toBe('REWARD_NOT_CLAIMABLE');

      // Claimed (two taps at once): credited once, with one history row.
      const taps = await Promise.all([1, 2].map(() => appApi('eva').post(`/me/competition-prizes/${shown.prizeId}/claim`, {})));
      expect(taps.map((t) => t.status).sort()).toEqual([200, 409]);
      expect((await account('eva')).total_xp - xp0.eva).toBe(35);
      expect((await history()).map((h: any) => [Number(h.account_id), h.xp, h.metadata.source_id])).toEqual([[accountIds.eva, 35, Number(evaPrize.id)]]);
      expect((await item('periodic', 'eva', id)).result.prize).toMatchObject({ status: 'credited', canClaim: false });
      expect((await account('fay')).total_xp).toBe(xp0.fay); // fay has not claimed hers
    }
  }, 60_000);

  it('closing: a deleted account wins nothing; a campaign Rails closed, one ended by the admin and one nobody played are all built', async () => {
    const railsClosed = await liveCampaign('Closed by Rails', 'special', [1, 2]);
    await play('special', 'hal', railsClosed, 1, 6);
    await play('special', 'ivy', railsClosed, 1, 5);
    await x(`UPDATE accounts SET status = 2 WHERE id = ${accountIds.hal}`);
    await x(`UPDATE campaigns SET status = 2 WHERE id = ${railsClosed}`);
    const byAdmin = await liveCampaign('Ended by the admin', 'special', [1, 2]);
    const sid = (await startNo('special', 'ivy', byAdmin)).body.data.session.sessionId;
    await answer('special', 'ivy', sid);
    expect((await admin.put(`/campaigns/${byAdmin}`, { status: 2 })).status).toBe(200);
    const empty = await liveCampaign('Nobody', 'special', [1, 2]);
    await endNow(empty);

    expect(await results().run()).toBeGreaterThanOrEqual(3);
    for (const id of [railsClosed, byAdmin, empty]) expect((await q(`SELECT status, leaderboard_finalized AS f FROM campaigns WHERE id = ${id}`))[0]).toEqual({ status: 2, f: true });
    expect(await q(`SELECT account_id, rank FROM campaign_reward_allocations WHERE campaign_id = ${railsClosed}`)).toEqual([{ account_id: BigInt(accountIds.ivy), rank: 2 }]);
    expect(await item('special', 'ivy', byAdmin)).toMatchObject({ resultStatus: 'FINAL', attempt: { endedReason: 'campaign_closed', score: 10 }, result: { rank: 1, prize: { type: 'XP', status: 'pending', canClaim: true } } });
    expect(await q(`SELECT 1 FROM campaign_leaderboards WHERE campaign_id = ${empty}`)).toEqual([]);
    expect(await results().run()).toBe(0);
  });

  it('a campaign that ended before change 018 is left as it is; its students see it without a result', async () => {
    await x(`INSERT INTO campaigns (id, name, arena_type, from_date, to_date, country_ids, grade_ids, lesson_selection_mode, status, lesson_ids, results_version, created_at, updated_at)
             VALUES (950, 'Old Rails', 'periodic', ${NOW} - interval '20 days', ${NOW} - interval '10 days', '{1}', '{1}', 'manual', 2, '{1,2}', NULL, ${NOW}, ${NOW})`);
    const [s] = await q(`INSERT INTO arena_sessions (account_id, campaign_id, arena_type, status, started_at, completed_at, created_at, updated_at) VALUES (${accountIds.eva}, 950, 1, 1, ${NOW} - interval '11 days', ${NOW} - interval '11 days', ${NOW}, ${NOW}) RETURNING id`);
    await x(`INSERT INTO arena_attempts (arena_session_id, time_taken_in_seconds, status, is_retry, retry_count, xp_earned, created_at, updated_at) VALUES (${s.id}, 20, 0, false, 0, 110, ${NOW} - interval '11 days' + interval '60 seconds', ${NOW})`);
    expect(await results().run()).toBe(0);
    expect(await item('periodic', 'eva', 950)).toMatchObject({ state: 'ended', resultStatus: 'NONE', result: null, attempt: { score: 110, timeSeconds: 60 }, league: { name: 'ELITE', official: false } });
  });

  it('a live campaign already played in the old app: that was attempt 1, two more are left, and it counts if it is the best', async () => {
    const id = await liveCampaign('From Rails', 'periodic', [1, 2]);
    const [s] = await q(`INSERT INTO arena_sessions (account_id, campaign_id, arena_type, status, started_at, completed_at, created_at, updated_at) VALUES (${accountIds.fay}, ${id}, 1, 1, ${NOW}, ${NOW}, ${NOW}, ${NOW}) RETURNING id`);
    await x(`INSERT INTO arena_attempts (arena_session_id, time_taken_in_seconds, status, is_retry, retry_count, xp_earned, created_at, updated_at) VALUES (${s.id}, 20, 0, false, 0, 30, ${NOW}, ${NOW})`);
    expect((await startNo('periodic', 'fay', id)).body).toMatchObject({ code: 'ALREADY_ATTEMPTED', errors: { nextAttempt: ['2'] } });
    const second = await play('periodic', 'fay', id, 2, 2);
    expect(second.session).toMatchObject({ attemptNumber: 2, bestScore: 30, xp: { entry: 0, answers: 20, credited: 0 } });
    await endNow(id);
    expect(await results().build(BigInt(id))).toBe(true);
    expect((await q(`SELECT xp, attempts_used, arena_session_id FROM campaign_leaderboards WHERE campaign_id = ${id}`))[0]).toEqual({ xp: 30, attempts_used: 2, arena_session_id: s.id });
  });

  it.each(['periodic', 'special'] as const)('%s: the list by section, one shape for every campaign and for both arenas; drafts never shown; results paged', async (kind) => {
    await x(`UPDATE campaigns SET to_date = ${NOW} - interval '1 day', status = 2 WHERE arena_type = '${kind}' AND status = 1 AND to_date > ${NOW}`);
    const soon = await liveCampaign(`${kind} played soon`, kind, [1, 2]);
    const later = await liveCampaign(`${kind} not played`, kind, [1, 2]);
    await x(`UPDATE campaigns SET to_date = ${NOW} + interval '1 day' WHERE id = ${soon}`);
    const draft = await admin.post('/campaigns', { name: `${kind} draft`, arenaType: kind, fromDate: inMinutes(120), toDate: inMinutes(1440), status: 0, ...base, lessonIds: [1, 2] });
    expect(draft.status).toBe(201);
    const next = await liveCampaign(`${kind} next`, kind, [1, 2]);
    await x(`UPDATE campaigns SET from_date = ${NOW} + interval '2 hours' WHERE id = ${next}`);
    await play(kind, 'eva', soon, 1, 2);

    const list = (await appApi('eva').get(`/${kind}-arena/campaigns`)).body.data;
    const ids = (l: any[]) => l.map((c) => c.id);
    expect(ids(list.sections.liveNotAttempted)).toEqual([later]);
    expect(ids(list.sections.liveAttempted)).toEqual([soon]);
    expect(ids(list.sections.upcoming)).toEqual([next]);
    expect(ids(list.campaigns)).toEqual([soon, later, next]);
    expect(list.featuredCampaignId).toBe(soon);
    expect(list.sections.upcoming[0]).toMatchObject({ state: 'upcoming', canStart: false, attempts: { used: 0, left: 3, next: 1, nextSeconds: null }, resultStatus: 'NONE' });
    const all = Object.values(list.sections).flat() as any[];
    expect(all.map((c) => c.name)).not.toContain(`${kind} draft`);
    expect((await appApi('eva').get(`/${kind}-arena/campaigns/${draft.body.data.id}`)).status).toBe(404);
    const shape = Object.keys(all[0]).sort();
    expect(shape).toEqual(['attempt', 'attempts', 'bestAttempt', 'canResume', 'canStart', 'fromDate', 'id', 'league', 'name', 'questionCount', 'result', 'resultStatus', 'sponsors', 'startsInSeconds', 'state', 'timeLimitSeconds', 'toDate', 'windowRemainingSeconds']);
    for (const c of all) expect(Object.keys(c).sort()).toEqual(shape);

    // Closed ones: the ones the student played only, all of them in /results.
    const page = (await appApi('eva').get(`/${kind}-arena/results?perPage=2`)).body.data;
    expect([page.page, page.perPage, page.total]).toEqual([1, 2, list.closedTotal]);
    expect(page.results.every((c: any) => c.state === 'ended' && c.attempts.used > 0)).toBe(true);
    expect((await appApi('eva').get(`/${kind}-arena/results?perPage=99`)).status).toBe(422);
    // Not reachable through the other arena.
    const other = kind === 'periodic' ? 'special' : 'periodic';
    expect((await appApi('eva').get(`/${other}-arena/campaigns/${soon}`)).status).toBe(404);
  });
});
