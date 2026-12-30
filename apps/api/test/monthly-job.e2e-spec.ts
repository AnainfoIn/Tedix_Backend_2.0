/**
 * End-to-end tests of the monthly rewards job (db change 025) against a real Postgres: thresholds and order set in Admin,
 * a Preview that saves nothing, the job processing last month once with the nine titles (India time boundaries, eligible
 * students only, runs stopped by the time limit counted, Periodic/Special Arena attempts never counted, several titles for
 * one student, strict caps, titles without thresholds skipped), no switch: the job waits until every active title has
 * thresholds,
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
import { METRIC_KEYS, Ym, ymAt, ymIndex, ymOf } from '../src/app-api/achievements/monthly-achievements.rules';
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

  /** Attempt rows: `first` correct at the first try (10 XP), `retried` correct after a mistake (5 XP), `wrong` Skip. */
  async function answers(table: string, column: string, sessionId: bigint, first: number, retried = 0, wrong = 0) {
    const rows = [
      ...Array.from({ length: first }, () => `(${sessionId}, 0, false, 0, 10, 20, ${now}, ${now})`),
      ...Array.from({ length: retried }, () => `(${sessionId}, 0, true, 1, 5, 20, ${now}, ${now})`),
      ...Array.from({ length: wrong }, () => `(${sessionId}, 3, false, 1, 0, 20, ${now}, ${now})`),
    ];
    if (rows.length) await x(`INSERT INTO ${table} (${column}, status, is_retry, retry_count, xp_earned, time_taken_in_seconds, created_at, updated_at) VALUES ${rows.join(', ')}`);
  }
  async function lesson(who: string, when: string, first: number, wrong = 0, lessonId = seq++) {
    const [s] = await q<{ id: bigint }>(`INSERT INTO lesson_sessions (account_id, lesson_id, status, completed_at, created_at, updated_at) VALUES (${ids[who]}, ${lessonId}, 1, ${when}, ${now}, ${now}) RETURNING id`);
    await answers('lesson_attempts', 'lesson_session_id', s.id, first, 0, wrong);
  }
  async function puzzle(who: string, when: string, first: number, wrong = 0) {
    const [s] = await q<{ id: bigint }>(`INSERT INTO puzzle_mix_sessions (account_id, lesson_id, status, completed_at, created_at, updated_at) VALUES (${ids[who]}, ${seq++}, 1, ${when}, ${now}, ${now}) RETURNING id`);
    await answers('puzzle_mix_attempts', 'puzzle_mix_session_id', s.id, first, 0, wrong);
  }
  /** A Training Arena run (status 1 finished, 2 stopped by the time limit, 3 exited), or a campaign attempt (campaign id). */
  async function arena(who: string, when: string, first: number, wrong: number, status = 1, campaign: number | null = null) {
    const [s] = await q<{ id: bigint }>(`INSERT INTO arena_sessions (account_id, arena_type, campaign_id, unit_id, status, completed_at, created_at, updated_at)
      VALUES (${ids[who]}, ${campaign ? 1 : 0}, ${campaign ?? 'NULL'}, ${seq++}, ${status}, ${when}, ${now}, ${now}) RETURNING id`);
    await answers('arena_attempts', 'arena_session_id', s.id, first, 0, wrong);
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
    const people: Record<string, string> = { ana: '', ben: '', cid: '', dan: '', fay: '', hal: '', jon: '', kim: '', eve: 'is_blacklisted', gus: 'teacher', ivy: 'suspended' };
    for (const [who, flag] of Object.entries(people)) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, is_blacklisted, suspend_until, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', ${flag === 'teacher' ? 3 : 2}, 1, 0, 500, ${flag === 'is_blacklisted'}, ${flag === 'suspended' ? "CURRENT_DATE + 7" : 'NULL'},
          ${now} - interval '1 year', ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    const prev: Ym = ymOf(ymIndex(due) - 1);
    // Last month's activity (one part of the month = days 1–7, 8–14, 15–21, 22–end).
    // ana: 4 lessons, all right at the first try, one in each part: 400 XP, grade 10 → Best Achiever and Performer.
    for (const d of [2, 9, 16, 23]) await lesson('ana', at(d), 10);
    // ben: 9 days over the whole month, always the same lesson: Most Consistent.
    for (const d of [1, 3, 5, 8, 10, 15, 17, 22, 25]) await lesson('ben', at(d), 1, 0, 900);
    // cid: 3 Puzzle Mix runs, 5 right of 6: 150 XP, 83% → Best Puzzle Mixer.
    for (const d of [3, 4, 5]) await puzzle('cid', at(d), 5, 1);
    // fay: 4 lessons of 25 exercises, 20 right at the first try (80%, grade 8): 800 XP → Best Focused Student,
    // Best Achiever and Performer.
    for (const d of [4, 11, 18, 26]) await lesson('fay', at(d), 20, 5);
    // hal: 4 Training Arena runs of 10 (8 right): 2 finished, 2 stopped by the time limit (they count), one exited
    // (does not count), and Periodic Arena attempts with a lot of XP (never counted) → Training Champion (32 correct).
    for (const [d, status] of [[2, 1], [3, 2], [4, 1], [5, 2]] as const) await arena('hal', at(d), 8, 2, status);
    await arena('hal', at(6), 10, 0, 3);
    for (const c of [1, 2, 3]) await arena('hal', at(10 + c), 20, 0, 1, c);
    // jon: 40 exercises at 50% the month before, 40 at 75% now on 3 days → Improver of the Month (+25 points).
    for (const d of [5, 12]) await lesson('jon', at(d, 11, 30, prev), 10, 10);
    for (const d of [6, 13, 20]) await lesson('jon', at(d), 10, 3);
    await lesson('jon', at(21), 0, 1);
    // Not eligible: blacklisted, a teacher, suspended.
    for (const who of ['eve', 'gus', 'ivy']) for (const d of [1, 2, 3, 4, 8, 9, 15, 16, 22, 23]) await lesson(who, at(d), 50);
    // dan: 3 Shadows last month, one this month (not counted).
    for (const [i, d] of [[1, 3], [2, 4], [3, 5]] as const) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, created_at, updated_at) VALUES (${ids.dan}, ${i}, ${at(d)}, ${now}, ${now})`);
    await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, created_at, updated_at) VALUES (${ids.dan}, 4, ${now}, ${now}, ${now})`);
    // India-time edges: 00:10 on the 1st of this month is not last month (it is the last day of last month in UTC)...
    await puzzle('ana', at(1, 0, 10, cur), 500);
    // ... and 00:10 on the 1st of last month is (it is the month before in UTC): dan's lesson counts.
    await lesson('dan', at(1, 0, 10), 1);

    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    // Weekly Challenges: four weeks of last month for grade 1 (one exercise each), one of another grade, one draft.
    const challenge = async (d: number, category = 1, status = 1) => {
      const [w] = await q<{ id: bigint }>(`INSERT INTO weekly_challenges (title, category_id, sub_category_id, course_id, week_start_date, week_end_date, main_id, unit_id, lesson_id, country_id, status, created_at, updated_at)
        VALUES ('Week ${d}/${category}/${status}', ${category}, 1, 1, ${at(d, 0, 0)}, ${at(d, 0, 0)} + interval '7 days', 1, 1, 1, 1, ${status}, ${now}, ${now}) RETURNING id`);
      return w.id;
    };
    const weeks = [await challenge(1), await challenge(8), await challenge(15), await challenge(22)];
    await challenge(1, 2);
    await challenge(28, 1, 0);
    // kim: 3 of the 4 solved (one after a mistake), the last one missed → Finest Weekly Challenger.
    for (const [i, first, retried] of [[0, 1, 0], [1, 1, 0], [2, 0, 1]] as const) {
      const [s] = await q<{ id: bigint }>(`INSERT INTO weekly_challenge_sessions (weekly_challenge_id, account_id, status, completed_at, created_at, updated_at)
        VALUES (${weeks[i]}, ${ids.kim}, 1, ${at(2 + 7 * i)}, ${now}, ${now}) RETURNING id`);
      await answers('weekly_challenge_attempts', 'weekly_challenge_session_id', s.id, first, retried);
    }
    // ben solved only 2 (not enough).
    for (const i of [0, 1]) {
      const [s] = await q<{ id: bigint }>(`INSERT INTO weekly_challenge_sessions (weekly_challenge_id, account_id, status, completed_at, created_at, updated_at)
        VALUES (${weeks[i]}, ${ids.ben}, 1, ${at(3 + 7 * i)}, ${now}, ${now}) RETURNING id`);
      await answers('weekly_challenge_attempts', 'weekly_challenge_session_id', s.id, 1);
    }
    // The configs (created after 025, as Admin would: each one goes to the end of the order), deliberately in another
    // order and with other winner counts than proposed: "Apply proposed settings" fixes both.
    const add = async (key: string, metric: number, prize: 'xp' | 'gift', xp: number | null) => {
      const [c] = await q<{ id: bigint }>(`INSERT INTO monthly_reward_configs (metric_type, prize_type, xp_amount, reward_gift_id, winner_count, active, created_at, updated_at)
        VALUES (${metric}, ${prize === 'gift' ? 0 : 1}, ${xp ?? 'NULL'}, ${prize === 'gift' ? giftId : 'NULL'}, 5, true, ${now}, ${now}) RETURNING id`);
      configs[key] = Number(c.id);
    };
    await add('best_shadow_finder', 8, 'xp', 30);
    await add('challenger_of_month', 5, 'gift', null);
    await add('improver_of_month', 1, 'xp', 60);
    await add('best_focused_student', 0, 'xp', 90);
    await add('performer_of_month', 6, 'xp', 80);
    await add('best_puzzle_mixer', 3, 'xp', 50);
    await add('finest_weekly_challenger', 2, 'xp', 40);
    await add('training_champion', 4, 'xp', 70);
    await add('best_achiever', 7, 'xp', 100);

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
    await app?.close();
    await prisma?.$disconnect();
  });

  const ORDER = ['best_achiever', 'training_champion', 'finest_weekly_challenger', 'best_puzzle_mixer', 'performer_of_month', 'best_focused_student', 'improver_of_month', 'challenger_of_month', 'best_shadow_finder'];
  const EXPECTED: Record<string, Array<[string, number]>> = {
    best_achiever: [['fay', 800], ['ana', 400], ['hal', 320]],
    training_champion: [['hal', 32]],
    finest_weekly_challenger: [['kim', 3]],
    best_puzzle_mixer: [['cid', 150]],
    performer_of_month: [['ana', 10], ['fay', 8]],
    best_focused_student: [['fay', 80]],
    improver_of_month: [['jon', 25]],
    challenger_of_month: [['ben', 9]],
    best_shadow_finder: [['dan', 3]],
  };

  it('admin: without thresholds every title is skipped; thresholds are validated', async () => {
    const o = (await admin.get('/monthly_reward_job')).body.data;
    expect(o).toMatchObject({ ready: true, dueMonth: due, dueRun: null });
    expect(o.titles).toHaveLength(9);
    expect([...o.missingThresholds].sort()).toEqual([...ORDER].sort());
    // No switch: the job waits until every active title has thresholds (nothing given, the month stays open).
    expect(await job.tick()).toEqual({ status: 'skipped', ...due, reason: 'thresholds_missing' });
    const refused = await admin.post('/monthly_reward_job/process');
    expect([refused.status, refused.body.message]).toEqual([409, expect.stringMatching(/thresholds of every active title/)]);
    expect(await q('SELECT id FROM monthly_reward_runs')).toEqual([]);
    expect(o.titles.every((t: any) => t.criteria === null && t.criteriaReady === false)).toBe(true);
    const p = (await admin.get(`/monthly_reward_job/preview?year=${due.year}&month=${due.month}`)).body.data;
    expect(p.titles.every((t: any) => t.skipped === 'no_thresholds' && t.winners.length === 0)).toBe(true);

    const bad = await admin.put(`/monthly_reward_job/configs/${configs.best_achiever}/criteria`, { criteria: { minXp: 0, other: 1 } });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.errors).sort()).toEqual(['criteria.minActiveDays', 'criteria.minXp', 'criteria.other']);
    expect((await admin.put('/monthly_reward_job/configs/999999/criteria', { criteria: {} })).status).toBe(404);
    const grade = await admin.put(`/monthly_reward_job/configs/${configs.performer_of_month}/criteria`, { criteria: { minLessons: 4, minAverageGrade: 7.5 } });
    expect([grade.status, grade.body.errors]).toEqual([200, undefined]);
    // One title set, eight still missing: still waiting.
    expect((await admin.get('/monthly_reward_job')).body.data.missingThresholds).toHaveLength(8);
    expect(await job.tick()).toEqual({ status: 'skipped', ...due, reason: 'thresholds_missing' });
  });

  it('admin: "Apply proposed settings" sets the agreed thresholds, winner counts and order (prizes and Active untouched)', async () => {
    const r = await admin.post('/monthly_reward_job/apply-proposed');
    expect([r.status, r.body.data.missing]).toEqual([200, []]);
    const titles = r.body.data.overview.titles;
    expect(titles.map((t: any) => t.metricKey)).toEqual(ORDER);
    expect(titles.map((t: any) => t.priority)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(titles.map((t: any) => t.winnerCount)).toEqual([3, 3, 3, 3, 3, 1, 1, 3, 1]);
    expect(titles.every((t: any) => t.criteriaReady && t.active)).toBe(true);
    for (const k of ORDER) expect(titles.find((t: any) => t.metricKey === k).criteria).toEqual(proposed(k as keyof typeof CRITERIA));
    expect(titles.find((t: any) => t.metricKey === 'challenger_of_month').prize).toEqual({ type: 'gift', giftName: 'Skateboard', xp: null });
  });

  it('admin: the order is saved for every title at once', async () => {
    const order = (await admin.get('/monthly_reward_job')).body.data.titles.map((t: any) => t.configId);
    expect((await admin.put('/monthly_reward_job/order', { configIds: order.slice(1) })).status).toBe(422);
    expect((await admin.put('/monthly_reward_job/order', { configIds: [order[0], ...order] })).status).toBe(422);
    const reversed = [...order].reverse();
    expect((await admin.put('/monthly_reward_job/order', { configIds: reversed })).body.data.titles.map((t: any) => t.configId)).toEqual(reversed);
    expect((await admin.put('/monthly_reward_job/order', { configIds: order })).body.data.titles.map((t: any) => t.configId)).toEqual(order);
  });

  it('preview: each title with its winners (several titles for one student), nothing saved', async () => {
    const p = (await admin.get(`/monthly_reward_job/preview?year=${due.year}&month=${due.month}`)).body.data;
    const winners = Object.fromEntries(p.titles.map((t: any) => [t.metricKey, t.winners.map((w: any) => [w.student, w.value])]));
    expect(winners).toEqual(EXPECTED);
    // jon also reached Best Achiever (300 XP, 4 days) but the title has 3 winners at most.
    expect(p.titles.find((t: any) => t.metricKey === 'best_achiever')).toMatchObject({ eligible: 4, alreadyRewarded: 0 });
    expect(p.titles.every((t: any) => t.skipped === null)).toBe(true);
    expect(await q('SELECT id FROM monthly_reward_allocations')).toEqual([]);
    expect(await q('SELECT id FROM monthly_reward_runs')).toEqual([]);
    expect((await admin.get('/monthly_reward_job/preview?year=2030&month=1')).status).toBe(422);
  });

  it('a failure saves nothing, is recorded, and is tried again', async () => {
    expect((await admin.get('/monthly_reward_job')).body.data.missingThresholds).toEqual([]);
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
    // Each winner is told once, for all the titles together; an email only when a physical prize is among them.
    expect(await q(`SELECT n.account_id::int AS a, jsonb_array_length(n.data->'titles') AS titles, EXISTS (SELECT 1 FROM notification_emails e WHERE e.dedupe_key = n.dedupe_key) AS email FROM notifications n WHERE n.kind = 'monthly_titles' ORDER BY 1`))
      .toEqual(await q(`SELECT account_id::int AS a, COUNT(*)::int AS titles, bool_or(prize_type = 0) AS email FROM monthly_reward_allocations WHERE year = ${due.year} AND month = ${due.month} GROUP BY 1 ORDER BY 1`));
    expect([a, b].map((o) => o.status).sort()).toEqual(['completed', 'skipped']);
    const done = (a.status === 'completed' ? a : b) as any;
    expect(done.winners).toBe(12);
    const run = Number(done.runId);

    const rows = await q<{ email: string; m: number; rank: number; v: number; p: number; status: number; run: number }>(`
      SELECT split_part(a.email, '@', 1) AS email, r.metric_type AS m, r.rank, r.metric_value::float AS v, r.prize_type AS p, r.status, r.run_id::int AS run
        FROM monthly_reward_allocations r JOIN accounts a ON a.id = r.account_id ORDER BY r.metric_type, r.rank`);
    const given: Record<string, Array<[string, number]>> = {};
    for (const r of rows) (given[METRIC_KEYS[r.m]] ??= []).push([r.email, r.v]);
    expect(given).toEqual(EXPECTED);
    expect(rows.every((r) => r.run === run && r.status === 0)).toBe(true);
    // Several titles for one student: fay has three, ana two.
    expect(rows.filter((r) => r.email === 'fay').length).toBe(3);
    expect(rows.filter((r) => r.email === 'ana').length).toBe(2);
    // Never: the not-eligible students; campaign attempts and the exited run do not count (hal: 32 correct, not 42 or more).
    expect(rows.some((r) => ['eve', 'gus', 'ivy'].includes(r.email))).toBe(false);

    const [r] = await q(`SELECT source, status, attempts, last_error, configs, stats FROM monthly_reward_runs WHERE id = ${run}`);
    expect(r).toMatchObject({ source: 'node', status: 'completed', attempts: 2, last_error: null });
    expect(r.configs.find((c: any) => c.metricKey === 'training_champion')).toMatchObject({ active: true, prizeType: 'xp', xpAmount: 70, winnerCount: 3, criteria: proposed('training_champion') });
    expect(r.stats).toMatchObject({ winners: 12 });
    // The gift's image is kept with the reward; the popup is on for the winners only; no XP credited yet.
    expect(await q(`SELECT COUNT(*)::int AS n FROM active_storage_attachments WHERE record_type = 'BxBlockEducationalGamification::MonthlyRewardAllocation' AND name = 'reward_gift_image'`)).toEqual([{ n: 1 }]);
    const popup = (await q<{ email: string }>('SELECT email FROM accounts WHERE show_monthly_reward_popup IS TRUE ORDER BY email')).map((p) => p.email.split('@')[0]);
    expect(popup).toEqual(['ana', 'ben', 'cid', 'dan', 'fay', 'hal', 'jon', 'kim']);
    expect(await q('SELECT id, total_xp FROM accounts ORDER BY id')).toEqual(xpBefore);
    expect(await q(`SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points`)).toEqual([{ n: 0 }]);
    expect(await q(`SELECT DISTINCT last_processed_month AS m FROM monthly_reward_configs WHERE active`)).toEqual([{ m: due.month }]);

    // Again: nothing more. The same title twice in a month is refused by the database too.
    expect(await job.tick()).toEqual({ status: 'skipped', ...due, reason: 'already_processed' });
    expect((await admin.post('/monthly_reward_job/process')).body.data.outcome).toMatchObject({ status: 'skipped', reason: 'already_processed' });
    expect(await q('SELECT COUNT(*)::int AS n FROM monthly_reward_allocations')).toEqual([{ n: 12 }]);
    await expect(x(`INSERT INTO monthly_reward_allocations (account_id, month, year, metric_type, prize_type, xp_amount, status, created_at, updated_at)
      VALUES (${ids.fay}, ${due.month}, ${due.year}, 7, 1, 100, 0, ${now}, ${now})`)).rejects.toThrow(/23505|already exists/);
    // Only last month: never an older or the current one.
    await expect(job.process(cur, { manual: true })).rejects.toThrow(/Only last month/);
  });

  it('the app shows each title with the settings the job used, even after they change', async () => {
    await x(`UPDATE monthly_reward_configs SET xp_amount = 999 WHERE id = ${configs.training_champion}`);
    const d = await me('ana').get();
    expect(d.body.data.period).toMatchObject({ ...due, status: 'completed' });
    expect(d.body.data.summary).toMatchObject({ earned: 2, rewards: 2 });
    expect(titleOf(d, 'best_achiever')).toMatchObject({ earned: true, highlight: true, offered: true, prize: { type: 'xp', xp: 100 }, criteria: proposed('best_achiever') });
    expect(titleOf(d, 'performer_of_month')).toMatchObject({ earned: true, highlight: true, prize: { type: 'xp', xp: 80 } });
    // Not won: the month's prize and thresholds as the job used them (70 XP, not today's 999).
    expect(titleOf(d, 'training_champion')).toMatchObject({ earned: false, highlight: false, offered: true, prize: { type: 'xp', xp: 70 }, criteria: proposed('training_champion') });
    expect(titleOf(d, 'challenger_of_month')).toMatchObject({ offered: true, prize: { type: 'gift', gift: { id: giftId, name: 'Skateboard' } } });
    // The current month: today's settings.
    expect(titleOf(await me('ana').get(`?year=${cur.year}&month=${cur.month}`), 'training_champion')).toMatchObject({ offered: true, prize: { xp: 999 }, criteria: proposed('training_champion') });
    expect(titleOf(await me('ben').get(), 'challenger_of_month').reward).toMatchObject({ type: 'gift', status: 'claim_required', canClaim: true });
  });

  it('XP is collected through XpService: one history row per title, once each', async () => {
    const before = Number((await q(`SELECT total_xp FROM accounts WHERE id = ${ids.ana}`))[0].total_xp);
    const list = await me('ana').get();
    for (const key of ['best_achiever', 'performer_of_month']) {
      const r = await me('ana').post(`/${titleOf(list, key).reward.allocationId}/collect`);
      expect(r.status).toBe(200);
    }
    expect((await me('ana').post(`/${titleOf(list, 'best_achiever').reward.allocationId}/collect`)).body.code).toBe('ALREADY_COLLECTED');
    expect(Number((await q(`SELECT total_xp FROM accounts WHERE id = ${ids.ana}`))[0].total_xp)).toBe(before + 180);
    expect(await q(`SELECT ap.xp, e.key FROM bx_block_educational_gamification_accounts_event_points ap JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE ap.account_id = ${ids.ana} ORDER BY ap.id`)).toEqual([
      { xp: 100, key: 'monthly_reward_xp' },
      { xp: 80, key: 'monthly_reward_xp' },
    ]);
  });

  it('admin: the runs and the month in the overview; the Preview counts the given titles', async () => {
    const o = (await admin.get('/monthly_reward_job')).body.data;
    expect(o.missingThresholds).toEqual([]);
    expect(o.dueRun).toMatchObject({ ...due, source: 'node', status: 'completed', attempts: 2 });
    expect(o.runs[0].stats.winners).toBe(12);
    const p = (await admin.get(`/monthly_reward_job/preview?year=${due.year}&month=${due.month}`)).body.data;
    expect(p.alreadyRewarded).toBe(8);
    // Nobody gets the same title twice, and the cap counts the titles given: jon (4th for Best Achiever) still gets nothing.
    expect(p.titles.every((t: any) => t.winners.length === 0)).toBe(true);
    expect(p.titles.find((t: any) => t.metricKey === 'best_achiever')).toMatchObject({ eligible: 4, alreadyRewarded: 3 });
  });
});
