/**
 * End-to-end tests of the monthly rewards job (db change 025) against a real Postgres: thresholds and order set in Admin,
 * a Preview that saves nothing, the job processing last month once (India time boundaries, eligible students only,
 * Periodic/Special Arena attempts not counted, one reward per student, strict caps, titles without thresholds skipped),
 * a failure saved as a failed run and retried, two runs at once giving the month once, the copy of the month's settings
 * shown by the app, and XP still collected through XpService. Dates are relative to today (India time).
 * Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Ym, ymAt, ymIndex, ymOf } from '../src/app-api/achievements/monthly-achievements.rules';
import { CRITERIA } from '../src/app-api/achievements/monthly-job.rules';
import { MonthlyJobService } from '../src/app-api/achievements/monthly-job.service';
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

describeDb('Monthly rewards job (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let job: MonthlyJobService;
  let adminToken = '';
  let giftId = 0;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const configs: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const admin = {
    get: (url: string) => http().get(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`),
    put: (url: string, body: object) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
    post: (url: string, body: object = {}) => http().post(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
  };
  const me = (who: string) => ({
    get: (url = '') => http().get(`/api/v1/me/achievements/monthly${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string) => http().post(`/api/v1/me/achievements/monthly${url}`).set('Authorization', `Bearer ${tokens[who]}`).send({}),
  });
  const now = "(now() AT TIME ZONE 'UTC')";
  const cur: Ym = ymAt(new Date());
  const due: Ym = ymOf(ymIndex(cur) - 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  /** Day d of last month at hh:mm India time, as Rails stores it (UTC wall clock). */
  const at = (d: number, hh = 11, mm = 30, p: Ym = due) => `(('${p.year}-${pad(p.month)}-${pad(d)} ${pad(hh)}:${pad(mm)}'::timestamp AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC')`;
  const proposed = (k: keyof typeof CRITERIA) => Object.fromEntries(CRITERIA[k].map((d) => [d.key, d.proposed]));
  const titleOf = (res: any, key: string) => (res.body ?? res).data.titles.find((t: any) => t.metricKey === key);
  let seq = 1;

  async function lesson(who: string, when: string, xp: number, lessonId = seq++) {
    const [s] = await q<{ id: bigint }>(`INSERT INTO lesson_sessions (account_id, lesson_id, status, completed_at, created_at, updated_at) VALUES (${ids[who]}, ${lessonId}, 1, ${when}, ${now}, ${now}) RETURNING id`);
    await x(`INSERT INTO lesson_attempts (lesson_session_id, xp_earned, is_retry, time_taken_in_seconds, created_at, updated_at) VALUES (${s.id}, ${xp}, false, 30, ${now}, ${now})`);
  }
  async function puzzle(who: string, when: string, xp: number) {
    const [s] = await q<{ id: bigint }>(`INSERT INTO puzzle_mix_sessions (account_id, lesson_id, status, completed_at, created_at, updated_at) VALUES (${ids[who]}, ${seq++}, 1, ${when}, ${now}, ${now}) RETURNING id`);
    await x(`INSERT INTO puzzle_mix_attempts (puzzle_mix_session_id, xp_earned, is_retry, time_taken_in_seconds, created_at, updated_at) VALUES (${s.id}, ${xp}, false, 40, ${now}, ${now})`);
  }
  async function arena(who: string, when: string, xp: number, campaign: number | null) {
    const [s] = await q<{ id: bigint }>(`INSERT INTO arena_sessions (account_id, arena_type, campaign_id, unit_id, status, completed_at, created_at, updated_at)
      VALUES (${ids[who]}, ${campaign ? 1 : 0}, ${campaign ?? 'NULL'}, ${seq++}, 1, ${when}, ${now}, ${now}) RETURNING id`);
    await x(`INSERT INTO arena_attempts (arena_session_id, xp_earned, is_retry, time_taken_in_seconds, created_at, updated_at) VALUES (${s.id}, ${xp}, false, 20, ${now}, ${now})`);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
    delete process.env.MONTHLY_REWARDS_ENABLED;
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now}), (3, 'Teacher', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${now}, ${now})`);
    const [g] = await q<{ id: bigint }>(`INSERT INTO reward_gifts (name, description, created_at, updated_at) VALUES ('Skateboard', 'A board', ${now}, ${now}) RETURNING id`);
    giftId = Number(g.id);
    const [blob] = await q<{ id: bigint }>(`INSERT INTO active_storage_blobs (key, filename, content_type, byte_size, checksum, created_at, service_name)
      VALUES ('gift-key', 'board.png', 'image/png', 10, 'x', ${now}, 'memory') RETURNING id`);
    await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) VALUES ('image', 'BxBlockEducationalGamification::RewardGift', ${giftId}, ${blob.id}, ${now})`);
    // Students (created a year ago). eve: blacklisted; gus: a teacher; ivy: suspended until next week.
    const people: Record<string, string> = { ana: '', ben: '', cid: '', dan: '', fay: '', hal: '', eve: 'is_blacklisted', gus: 'teacher', ivy: 'suspended' };
    for (const [who, flag] of Object.entries(people)) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, is_blacklisted, suspend_until, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', ${flag === 'teacher' ? 3 : 2}, 1, 0, 500, ${flag === 'is_blacklisted'}, ${flag === 'suspended' ? "CURRENT_DATE + 7" : 'NULL'},
          ${now} - interval '1 year', ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    // Last month's activity.
    for (const d of [2, 5, 9, 14]) await lesson('ana', at(d), 100); // 400 XP, 4 days, 4 distinct lessons: Best Achiever
    for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9]) await lesson('ben', at(d), 10, 900); // 9 active days (one lesson): Most Consistent
    for (const d of [3, 4, 5]) await puzzle('cid', at(d), 60); // 3 runs, 180 XP: Best Puzzle Mixer
    for (const d of [3, 4, 6]) await lesson('fay', at(d), 70); // 3 distinct lessons, 210 XP: Performer
    for (const d of [2, 3, 4, 5]) await arena('hal', at(d), 40, null); // 4 training runs, 160 XP: Training Champion
    for (const c of [1, 2, 3]) await arena('hal', at(10 + c), 900, c); // Periodic Arena attempts: not counted
    for (const who of ['eve', 'gus', 'ivy']) for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) await lesson(who, at(d), 500); // not eligible
    // dan: 3 Shadows last month, one this month (not counted).
    for (const [i, d] of [[1, 3], [2, 4], [3, 5]] as const) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, created_at, updated_at) VALUES (${ids.dan}, ${i}, ${at(d)}, ${now}, ${now})`);
    await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, created_at, updated_at) VALUES (${ids.dan}, 4, ${now}, ${now}, ${now})`);
    // India-time edges: 00:10 on the 1st of this month is not last month (it is the last day of last month in UTC)...
    await puzzle('ana', at(1, 0, 10, cur), 5000);
    // ... and 00:10 on the 1st of last month is (it is the month before in UTC).
    await lesson('dan', at(1, 0, 10), 15);

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    // The configs (created after 025, as Admin would: each one goes to the end of the order).
    const add = async (key: string, metric: number, prize: 'xp' | 'gift', xp: number | null, winners: number, active = true) => {
      const [c] = await q<{ id: bigint }>(`INSERT INTO monthly_reward_configs (metric_type, prize_type, xp_amount, reward_gift_id, winner_count, active, created_at, updated_at)
        VALUES (${metric}, ${prize === 'gift' ? 0 : 1}, ${xp ?? 'NULL'}, ${prize === 'gift' ? giftId : 'NULL'}, ${winners}, ${active}, ${now}, ${now}) RETURNING id`);
      configs[key] = Number(c.id);
    };
    await add('best_achiever', 7, 'xp', 100, 3);
    await add('training_champion', 4, 'xp', 70, 3);
    await add('finest_weekly_challenger', 2, 'xp', 40, 1);
    await add('best_puzzle_mixer', 3, 'xp', 50, 3);
    await add('performer_of_month', 6, 'xp', 80, 3);
    await add('best_focused_student', 0, 'xp', 90, 1, false);
    await add('challenger_of_month', 5, 'gift', null, 1);
    await add('best_shadow_finder', 8, 'xp', 30, 1);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    job = app.get(MonthlyJobService);
    adminToken = (await http().post('/admin/api/auth/login').send({ email: 'admin@tedix.test', password: 'secret123' })).body.data.token;
    for (const who of ['ana', 'ben', 'cid', 'hal']) {
      const r = await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!r.body.data?.accessToken) throw new Error(`app login failed for ${who}: ${r.status} ${JSON.stringify(r.body)}`);
      tokens[who] = r.body.data.accessToken;
    }
  }, 180_000);

  afterAll(async () => {
    delete process.env.MONTHLY_REWARDS_ENABLED;
    await app?.close();
    await prisma?.$disconnect();
  });

  it('admin: the titles in order, without thresholds; thresholds are validated and saved', async () => {
    const o = (await admin.get('/monthly_reward_job')).body.data;
    expect(o).toMatchObject({ enabled: false, ready: true, dueMonth: due, dueRun: null });
    expect(o.titles.map((t: any) => t.metricKey)).toEqual(['best_achiever', 'training_champion', 'finest_weekly_challenger', 'best_puzzle_mixer', 'performer_of_month', 'best_focused_student', 'challenger_of_month', 'best_shadow_finder']);
    expect(o.titles.every((t: any) => t.criteria === null && t.criteriaReady === false)).toBe(true);
    expect(o.titles.find((t: any) => t.metricKey === 'best_focused_student')).toMatchObject({ provisional: true, active: false });

    const bad = await admin.put(`/monthly_reward_job/configs/${configs.best_achiever}/criteria`, { criteria: { minXp: 0, other: 1 } });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.errors).sort()).toEqual(['criteria.minActiveDays', 'criteria.minXp', 'criteria.other']);
    expect((await admin.put('/monthly_reward_job/configs/999999/criteria', { criteria: {} })).status).toBe(404);
    // Thresholds for every title but the Weekly Challenge (left unset: it must be skipped).
    for (const k of ['best_achiever', 'training_champion', 'best_puzzle_mixer', 'performer_of_month', 'best_focused_student', 'challenger_of_month', 'best_shadow_finder'] as const) {
      const r = await admin.put(`/monthly_reward_job/configs/${configs[k]}/criteria`, { criteria: proposed(k) });
      expect([r.status, r.body.errors]).toEqual([200, undefined]);
    }
    expect((await q(`SELECT criteria FROM monthly_reward_configs WHERE id = ${configs.best_achiever}`))[0].criteria).toEqual({ minXp: 300, minActiveDays: 4 });
  });

  it('admin: the order is saved for every title at once', async () => {
    const order = (await admin.get('/monthly_reward_job')).body.data.titles.map((t: any) => t.configId);
    expect((await admin.put('/monthly_reward_job/order', { configIds: order.slice(1) })).status).toBe(422);
    expect((await admin.put('/monthly_reward_job/order', { configIds: [order[0], ...order] })).status).toBe(422);
    const reversed = [...order].reverse();
    const r = await admin.put('/monthly_reward_job/order', { configIds: reversed });
    expect(r.body.data.titles.map((t: any) => t.configId)).toEqual(reversed);
    expect(r.body.data.titles.map((t: any) => t.priority)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect((await admin.put('/monthly_reward_job/order', { configIds: order })).body.data.titles.map((t: any) => t.configId)).toEqual(order);
  });

  it('preview: the expected winners, nothing saved', async () => {
    const p = (await admin.get(`/monthly_reward_job/preview?year=${due.year}&month=${due.month}`)).body.data;
    const winners = Object.fromEntries(p.titles.map((t: any) => [t.metricKey, t.winners.map((w: any) => [w.student, w.value])]));
    expect(winners).toEqual({
      best_achiever: [['ana', 400]],
      training_champion: [['hal', 160]],
      finest_weekly_challenger: [],
      best_puzzle_mixer: [['cid', 180]],
      performer_of_month: [['fay', 210]],
      best_focused_student: [],
      challenger_of_month: [['ben', 9]],
      best_shadow_finder: [['dan', 3]],
    });
    const skipped = Object.fromEntries(p.titles.map((t: any) => [t.metricKey, t.skipped]));
    expect(skipped).toMatchObject({ finest_weekly_challenger: 'no_thresholds', best_focused_student: 'inactive', best_achiever: null });
    // ana is eligible for Performer too, but already has Best Achiever.
    expect(p.titles.find((t: any) => t.metricKey === 'performer_of_month')).toMatchObject({ eligible: 2, alreadyRewarded: 1 });
    expect(await q('SELECT id FROM monthly_reward_allocations')).toEqual([]);
    expect(await q('SELECT id FROM monthly_reward_runs')).toEqual([]);
    expect((await admin.get('/monthly_reward_job/preview?year=2030&month=1')).status).toBe(422);
  });

  it('off by default: nothing processed; Process now refused', async () => {
    expect(await job.tick()).toEqual({ status: 'skipped', ...due, reason: 'disabled' });
    expect((await admin.post('/monthly_reward_job/process')).status).toBe(409);
    expect(await q('SELECT id FROM monthly_reward_runs')).toEqual([]);
  });

  it('a failure saves nothing, is recorded, and is tried again', async () => {
    process.env.MONTHLY_REWARDS_ENABLED = 'true';
    await x('ALTER TABLE account_shadows RENAME TO account_shadows_away');
    try {
      expect(await job.tick()).toBeNull();
    } finally {
      await x('ALTER TABLE account_shadows_away RENAME TO account_shadows');
    }
    expect(await q(`SELECT status, attempts, last_error IS NOT NULL AS e FROM monthly_reward_runs WHERE year = ${due.year} AND month = ${due.month}`)).toEqual([{ status: 'failed', attempts: 1, e: true }]);
    expect(await q('SELECT id FROM monthly_reward_allocations')).toEqual([]);
  });

  it('the job gives last month once: two at once, then again', async () => {
    const xpBefore = await q('SELECT id, total_xp FROM accounts ORDER BY id');
    const [a, b] = await Promise.all([job.process(due, { manual: false }), job.process(due, { manual: false })]);
    const outcomes = [a, b].map((o) => o.status).sort();
    expect(outcomes).toEqual(['completed', 'skipped']);
    const done = (a.status === 'completed' ? a : b) as any;
    expect(done.winners).toBe(6);

    const rows = await q(`SELECT account_id::int AS a, metric_type AS m, prize_type AS p, xp_amount AS xp, reward_gift_name AS g, rank, metric_value::float AS v, status, run_id::int AS run
      FROM monthly_reward_allocations ORDER BY metric_type`);
    const run = Number(done.runId);
    expect(rows).toEqual([
      { a: ids.cid, m: 3, p: 1, xp: 50, g: null, rank: 1, v: 180, status: 0, run },
      { a: ids.hal, m: 4, p: 1, xp: 70, g: null, rank: 1, v: 160, status: 0, run },
      { a: ids.ben, m: 5, p: 0, xp: null, g: 'Skateboard', rank: 1, v: 9, status: 0, run },
      { a: ids.fay, m: 6, p: 1, xp: 80, g: null, rank: 1, v: 210, status: 0, run },
      { a: ids.ana, m: 7, p: 1, xp: 100, g: null, rank: 1, v: 400, status: 0, run },
      { a: ids.dan, m: 8, p: 1, xp: 30, g: null, rank: 1, v: 3, status: 0, run },
    ]);
    // The run: completed on its second attempt, with the settings used.
    const [r] = await q(`SELECT source, status, attempts, last_error, configs, stats FROM monthly_reward_runs WHERE id = ${run}`);
    expect(r).toMatchObject({ source: 'node', status: 'completed', attempts: 2, last_error: null });
    expect(r.configs.find((c: any) => c.metricKey === 'training_champion')).toMatchObject({ active: true, prizeType: 'xp', xpAmount: 70, winnerCount: 3, criteria: { minRuns: 4, minXp: 150 } });
    expect(r.configs.find((c: any) => c.metricKey === 'finest_weekly_challenger')).toMatchObject({ active: true, criteria: null });
    expect(r.stats).toMatchObject({ winners: 6 });
    // The gift's image is kept with the reward; the popup is on for the winners only; no XP credited yet.
    expect(await q(`SELECT COUNT(*)::int AS n FROM active_storage_attachments WHERE record_type = 'BxBlockEducationalGamification::MonthlyRewardAllocation' AND name = 'reward_gift_image'`)).toEqual([{ n: 1 }]);
    const popup = (await q<{ email: string }>('SELECT email FROM accounts WHERE show_monthly_reward_popup IS TRUE ORDER BY email')).map((p) => p.email.split('@')[0]);
    expect(popup).toEqual(['ana', 'ben', 'cid', 'dan', 'fay', 'hal']);
    expect(await q('SELECT id, total_xp FROM accounts ORDER BY id')).toEqual(xpBefore);
    expect(await q(`SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points`)).toEqual([{ n: 0 }]);
    expect((await q(`SELECT DISTINCT last_processed_month AS m FROM monthly_reward_configs WHERE active`))).toEqual([{ m: due.month }]);

    // Again: nothing more.
    expect(await job.tick()).toEqual({ status: 'skipped', ...due, reason: 'already_processed' });
    expect((await admin.post('/monthly_reward_job/process')).body.data.outcome).toMatchObject({ status: 'skipped', reason: 'already_processed' });
    expect(await q('SELECT COUNT(*)::int AS n FROM monthly_reward_allocations')).toEqual([{ n: 6 }]);
    // Only last month: never an older or the current one.
    await expect(job.process(cur, { manual: true })).rejects.toThrow(/Only last month/);
  });

  it('the app shows the month with the settings the job used, even after they change', async () => {
    await x(`UPDATE monthly_reward_configs SET xp_amount = 999 WHERE id = ${configs.training_champion}`);
    const d = await me('ana').get();
    expect(d.body.data.period).toMatchObject({ ...due, status: 'completed' });
    expect(titleOf(d, 'best_achiever')).toMatchObject({ earned: true, highlight: true, offered: true, prize: { type: 'xp', xp: 100 }, criteria: { minXp: 300, minActiveDays: 4 } });
    expect(titleOf(d, 'best_achiever').reward).toMatchObject({ status: 'ready_to_collect', canCollect: true });
    // Not won: the month's prize and thresholds as the job used them (70 XP, not today's 999).
    expect(titleOf(d, 'training_champion')).toMatchObject({ earned: false, highlight: false, offered: true, prize: { type: 'xp', xp: 70 }, criteria: { minRuns: 4, minXp: 150 } });
    expect(titleOf(d, 'challenger_of_month')).toMatchObject({ offered: true, prize: { type: 'gift', gift: { id: giftId, name: 'Skateboard' } } });
    expect(titleOf(d, 'best_focused_student')).toMatchObject({ offered: false, prize: null, criteria: null });
    expect(titleOf(d, 'improver_of_month')).toMatchObject({ offered: false, prize: null });
    expect(titleOf(d, 'finest_weekly_challenger')).toMatchObject({ offered: true, criteria: null });
    // The current month: today's settings.
    expect(titleOf(await me('ana').get(`?year=${cur.year}&month=${cur.month}`), 'training_champion')).toMatchObject({ offered: true, prize: { xp: 999 }, criteria: { minRuns: 4, minXp: 150 } });
    // The gift's image comes with ben's reward.
    expect(titleOf(await me('ben').get(), 'challenger_of_month').reward).toMatchObject({ type: 'gift', status: 'claim_required', canClaim: true });
  });

  it('XP is collected through XpService: one history row, once', async () => {
    const before = Number((await q(`SELECT total_xp FROM accounts WHERE id = ${ids.ana}`))[0].total_xp);
    const r = await me('ana').post(`/${titleOf(await me('ana').get(), 'best_achiever').reward.allocationId}/collect`);
    expect(r.status).toBe(200);
    expect(r.body.data.collected).toEqual({ xp: 100, totalXp: before + 100 });
    expect(await q(`SELECT ap.xp, e.key FROM bx_block_educational_gamification_accounts_event_points ap JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE ap.account_id = ${ids.ana}`)).toEqual([{ xp: 100, key: 'monthly_reward_xp' }]);
  });

  it('admin: the runs and the month in the overview', async () => {
    const o = (await admin.get('/monthly_reward_job')).body.data;
    expect(o.enabled).toBe(true);
    expect(o.dueRun).toMatchObject({ ...due, source: 'node', status: 'completed', attempts: 2 });
    expect(o.runs[0].stats.winners).toBe(6);
    // The Preview now counts the given rewards: nobody gets a second one.
    const p = (await admin.get(`/monthly_reward_job/preview?year=${due.year}&month=${due.month}`)).body.data;
    expect(p.alreadyRewarded).toBe(6);
    expect(p.titles.every((t: any) => t.winners.length === 0)).toBe(true);
  });
});
