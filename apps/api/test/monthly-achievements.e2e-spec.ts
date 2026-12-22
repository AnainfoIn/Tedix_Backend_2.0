/**
 * End-to-end tests of the monthly titles (Profile › Achievements) against a real Postgres: all 9 titles, the month / year
 * filters limited to the account's months, Rails months shown as they were won (never today's settings), the current
 * month with today's prizes, collecting XP through XpService (one history row, no Shield boost, a second tap credits
 * nothing), gift claims with the parent's consent, and the popup. Dates are relative to today (India time).
 * Runs with and without db change 024 (without it, reading works and collecting answers 503 with nothing credited).
 * Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { METRIC_KEYS, Ym, ymAt, ymIndex, ymLabel, ymOf } from '../src/app-api/achievements/monthly-achievements.rules';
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

describeDb('Monthly titles (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let giftId = 0;
  let has024 = false;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const alloc: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const me = (who: string) => ({
    get: (url = '') => http().get(`/api/v1/me/achievements/monthly${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1/me/achievements/monthly${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });
  const now = "(now() AT TIME ZONE 'UTC')";
  const cur: Ym = ymAt(new Date());
  const back = (n: number) => ymOf(ymIndex(cur) - n);
  const q2 = (p: Ym) => `?year=${p.year}&month=${p.month}`;
  const xpOf = async (who: string) => (await q<{ xp: number }>(`SELECT total_xp AS xp FROM accounts WHERE id = ${ids[who]}`))[0].xp;
  const history = (who: string) =>
    q(`SELECT ap.id::int AS id, ap.xp, ap.metadata::jsonb AS m FROM bx_block_educational_gamification_accounts_event_points ap
       JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE ap.account_id = ${ids[who]} AND e.key = 'monthly_reward_xp' ORDER BY ap.id`);
  /** A title of a GET answer (the response, or its body). */
  const titleOf = (res: any, key: string) => (res.body ?? res).data.titles.find((t: any) => t.metricKey === key);
  const address = { fullName: 'Maria Popescu', email: 'parent@example.com', phone: '+40722123456', addressLine1: 'Str. Memorandumului 28', city: 'Cluj-Napoca', country: 'Romania', postalCode: '400114' };

  /** An allocation as Rails stores it (status 0 pending, 1 claimed, 2 credited; prize 0 gift, 1 XP). */
  async function allocation(who: string, p: Ym, metric: number, prize: 'xp' | 'gift', status: number, xp: number | null = null) {
    const [r] = await q<{ id: bigint }>(`INSERT INTO monthly_reward_allocations (account_id, month, year, metric_type, prize_type, xp_amount, reward_gift_id, reward_gift_name, rank, metric_value, status, created_at, updated_at)
      VALUES (${ids[who]}, ${p.month}, ${p.year}, ${metric}, ${prize === 'gift' ? 0 : 1}, ${xp ?? 'NULL'}, ${prize === 'gift' ? giftId : 'NULL'}, ${prize === 'gift' ? "'Skateboard'" : 'NULL'}, 1, 42.5, ${status}, ${now}, ${now}) RETURNING id`);
    return Number(r.id);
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
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    const [g] = await q<{ id: bigint }>(`INSERT INTO reward_gifts (name, description, created_at, updated_at) VALUES ('Skateboard', 'A board', ${now}, ${now}) RETURNING id`);
    giftId = Number(g.id);
    // ana: account created 9 months ago (mid-month, India time); ben: this month; cid: another student.
    const created: Record<string, Ym> = { ana: back(9), ben: cur, cid: back(9) };
    for (const who of ['ana', 'ben', 'cid']) {
      const c = created[who];
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 990, '${c.year}-${String(c.month).padStart(2, '0')}-15 06:00:00', ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    has024 = (await q<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'monthly_reward_allocations' AND column_name = 'collected_at') AS ok`))[0].ok;

    // Today's settings: Puzzle Mixer 200 XP, Training Champion a gift, Best Focused inactive (as the Rails table: one per title).
    await x(`INSERT INTO monthly_reward_configs (metric_type, prize_type, xp_amount, reward_gift_id, winner_count, active, last_processed_month, last_processed_year, created_at, updated_at) VALUES
      (3, 1, 200, NULL, 3, true, ${back(4).month}, ${back(4).year}, ${now}, ${now}),
      (4, 0, NULL, ${giftId}, 3, true, NULL, NULL, ${now}, ${now}),
      (0, 1, 100, NULL, 1, false, NULL, NULL, ${now}, ${now})`);
    // ana's rewards: last month 200 XP to collect (Puzzle Mixer); 2 months ago a gift (Training Champion);
    // 3 months ago an old Rails XP prize marked credited (Best Achiever); 10 months ago (before the account): never shown.
    alloc.xp = await allocation('ana', back(1), 3, 'xp', 0, 200);
    alloc.gift = await allocation('ana', back(2), 4, 'gift', 0);
    alloc.legacy = await allocation('ana', back(3), 7, 'xp', 2, 150);
    alloc.before = await allocation('ana', back(10), 2, 'xp', 0, 300);
    alloc.cid = await allocation('cid', back(1), 6, 'xp', 0, 100);
    alloc.cid2 = await allocation('cid', back(5), 8, 'xp', 0, 120);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    for (const who of Object.keys(ids)) {
      const r = await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      if (!r.body.data?.accessToken) throw new Error(`app login failed for ${who}: ${r.status} ${JSON.stringify(r.body)}`);
      tokens[who] = r.body.data.accessToken;
    }
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('needs an account', async () => {
    expect((await http().get('/api/v1/me/achievements/monthly')).status).toBe(401);
  });

  it('default: last month, all 9 titles in order; the earned one highlighted with the prize actually won', async () => {
    const r = await me('ana').get();
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d.period).toEqual({ type: 'month', year: back(1).year, month: back(1).month, status: 'completed', months: [{ ...back(1), status: 'completed', earned: 1 }] });
    expect(d.availableRange).toEqual({ from: back(9), to: cur });
    expect(d.titles.map((t: any) => t.metricKey)).toEqual([...METRIC_KEYS]);
    expect(d.summary).toEqual({ earned: 1, rewards: 1, titles: 9 });
    const won = titleOf(r.body, 'best_puzzle_mixer');
    expect(won).toMatchObject({ earned: true, highlight: true, earnedCount: 1, offered: null, prize: { type: 'xp', xp: 200, gift: null }, criteria: null });
    expect(won.reward).toMatchObject({
      allocationId: alloc.xp, metricKey: 'best_puzzle_mixer', ...back(1), rank: 1, metricValue: 42.5, type: 'xp', xp: 200, gift: null,
      status: 'ready_to_collect', canCollect: has024, canClaim: false, collectedAt: null, parentConsent: null,
    });
    expect(won.wins).toEqual([won.reward]);
    // Everything else: black and white, no prize shown (past month: no settings history), nothing of another student.
    for (const t of d.titles.filter((t: any) => t.metricKey !== 'best_puzzle_mixer')) {
      expect(t).toEqual({ metricKey: t.metricKey, earned: false, highlight: false, earnedCount: 0, offered: null, prize: null, criteria: null, reward: null, wins: [] });
    }
  });

  it('an old Rails month keeps the prize as it was won, even after today\'s settings change', async () => {
    // Training Champion is a gift today; make it XP: the month two months ago still shows the gift that was won.
    await x(`UPDATE monthly_reward_configs SET prize_type = 1, xp_amount = 999, reward_gift_id = NULL WHERE metric_type = 4`);
    const r = await me('ana').get(q2(back(2)));
    const t = titleOf(r.body, 'training_champion');
    expect(t).toMatchObject({ earned: true, highlight: true, prize: { type: 'gift', xp: null, gift: { id: giftId, name: 'Skateboard' } } });
    expect(t.reward).toMatchObject({ allocationId: alloc.gift, type: 'gift', status: 'claim_required', canClaim: true, canCollect: false, parentConsent: 'not_requested' });
    await x(`UPDATE monthly_reward_configs SET prize_type = 0, xp_amount = NULL, reward_gift_id = ${giftId} WHERE metric_type = 4`);

    // Rails' XP prizes (marked credited, never added to total_xp by Rails): earned, nothing to collect.
    const legacy = titleOf(await me('ana').get(q2(back(3))), 'best_achiever');
    expect(legacy).toMatchObject({ earned: true, highlight: true, prize: { type: 'xp', xp: 150 } });
    expect(legacy.reward).toMatchObject({ status: 'credited_legacy', canCollect: false });

    // Rails processed a month with no reward for ana (last_processed on a config): completed, every title black and white.
    const quiet = (await me('ana').get(q2(back(4)))).body.data;
    expect(quiet.period.status).toBe('completed');
    expect(quiet.titles.every((t: any) => !t.earned && t.prize === null)).toBe(true);
    // A month nobody was rewarded in: not processed.
    expect((await me('ana').get(q2(back(6)))).body.data.period.status).toBe('not_processed');
  });

  it('the current month: in progress, with today\'s active prizes', async () => {
    const d = (await me('ana').get(q2(cur))).body.data;
    expect(d.period.status).toBe('in_progress');
    expect(d.titles.map((t: any) => t.metricKey)).toEqual([...METRIC_KEYS]);
    expect(titleOf({ data: d }, 'best_puzzle_mixer')).toMatchObject({ earned: false, highlight: false, offered: true, prize: { type: 'xp', xp: 200, gift: null }, reward: null });
    expect(titleOf({ data: d }, 'training_champion')).toMatchObject({ offered: true, prize: { type: 'gift', xp: null, gift: { id: giftId, name: 'Skateboard' } } });
    // Inactive or not configured: not offered, no prize.
    for (const k of METRIC_KEYS.filter((k) => !['best_puzzle_mixer', 'training_champion'].includes(k))) {
      expect(titleOf({ data: d }, k)).toMatchObject({ offered: false, prize: null });
    }
  });

  it('never before the account was created: months, years and the error with the allowed range', async () => {
    const before = await me('ana').get(q2(back(10)));
    expect([before.status, before.body.code]).toEqual([422, 'PERIOD_OUT_OF_RANGE']);
    expect(before.body.errors.allowedFrom).toEqual([ymLabel(back(9))]);
    expect(before.body.errors.allowedTo).toEqual([ymLabel(cur)]);
    expect(before.body.message).toContain(ymLabel(back(9)));
    const future = await me('ana').get(q2(ymOf(ymIndex(cur) + 1)));
    expect([future.status, future.body.code]).toEqual([422, 'PERIOD_OUT_OF_RANGE']);
    const year = await me('ana').get(`?year=${back(9).year - 1}`);
    expect([year.status, year.body.code, year.body.errors.allowedFrom]).toEqual([422, 'PERIOD_OUT_OF_RANGE', [ymLabel(back(9))]]);
    expect((await me('ana').get('?month=3')).body.code).toBe('VALIDATION_FAILED');
    expect((await me('ana').get('?year=2026&month=13')).body.code).toBe('VALIDATION_FAILED');
    // The reward of the month before the account (10 months ago) is in no view: the year of the account's first month
    // starts at that month.
    const y = (await me('ana').get(`?year=${back(9).year}`)).body.data;
    expect(y.period.months[0]).toMatchObject(back(9));
    expect(y.titles.flatMap((t: any) => t.wins).map((w: any) => w.allocationId)).not.toContain(alloc.before);
    const detail = await me('ana').get(`/${back(10).year}/${back(10).month}/finest_weekly_challenger`);
    expect([detail.status, detail.body.code]).toEqual([422, 'PERIOD_OUT_OF_RANGE']);
  });

  it('a year: wins per title, months inside the allowed range only', async () => {
    const r = await me('ana').get(`?year=${cur.year}`);
    expect(r.status).toBe(200);
    const d = r.body.data;
    const first = Math.max(ymIndex(back(9)), ymIndex({ year: cur.year, month: 1 }));
    const months = d.period.months.map((m: any) => ymIndex(m));
    expect(months[0]).toBe(first);
    expect(months[months.length - 1]).toBe(ymIndex(cur));
    expect(d.period).toMatchObject({ type: 'year', year: cur.year, month: null, status: null });
    expect(d.titles.map((t: any) => t.metricKey)).toEqual([...METRIC_KEYS]);
    const inYear = [alloc.xp, alloc.gift, alloc.legacy].filter((_, i) => back(i + 1).year === cur.year);
    expect(d.titles.flatMap((t: any) => t.wins).map((w: any) => w.allocationId).sort()).toEqual(inYear.sort());
    for (const t of d.titles) expect([t.prize, t.offered, t.highlight === t.earned, t.earnedCount === t.wins.length]).toEqual([null, null, true, true]);
  });

  it('a new account: the current month by default; last month is out of range', async () => {
    const d = (await me('ben').get()).body.data;
    expect(d.period).toMatchObject({ type: 'month', ...cur, status: 'in_progress' });
    expect(d.availableRange).toEqual({ from: cur, to: cur });
    expect(d.titles).toHaveLength(9);
    expect((await me('ben').get(q2(back(1)))).body.code).toBe('PERIOD_OUT_OF_RANGE');
  });

  it('one title in one month', async () => {
    const r = await me('ana').get(`/${back(1).year}/${back(1).month}/best_puzzle_mixer`);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ period: { ...back(1), status: 'completed' }, availableRange: { from: back(9), to: cur }, title: { metricKey: 'best_puzzle_mixer', earned: true } });
    const none = (await me('ana').get(`/${back(1).year}/${back(1).month}/best_achiever`)).body.data.title;
    expect(none).toMatchObject({ earned: false, prize: null, reward: null });
    expect((await me('ana').get(`/${back(1).year}/${back(1).month}/nope`)).body.code).toBe('VALIDATION_FAILED');
  });

  it('collect: once, through the XP history, never multiplied by a running Shield', async () => {
    const before = await xpOf('ana');
    if (!has024) {
      const r = await me('ana').post(`/${alloc.xp}/collect`);
      expect([r.status, r.body.code]).toEqual([503, 'NEEDS_DB_CHANGE']);
      expect(await xpOf('ana')).toBe(before);
      expect(await history('ana')).toEqual([]);
      return;
    }
    // A Shield boosting ana's XP right now (x2): prizes are not boosted.
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'Focus', 'x', 2, 1, 'days', true, ${now}, ${now})`);
    await x(`INSERT INTO account_shields (account_id, shield_id, unlocked_at, active, activated_at, active_until, created_at, updated_at)
      VALUES (${ids.ana}, 1, ${now}, true, ${now}, ${now} + interval '1 day', ${now}, ${now})`);

    // Two taps at once: one credit.
    const [a, b] = await Promise.all([me('ana').post(`/${alloc.xp}/collect`), me('ana').post(`/${alloc.xp}/collect`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const ok = a.status === 200 ? a : b;
    expect((a.status === 409 ? a : b).body.code).toBe('ALREADY_COLLECTED');
    expect(ok.body.data.collected).toEqual({ xp: 200, totalXp: before + 200 });
    expect(ok.body.data.title.reward).toMatchObject({ status: 'collected', canCollect: false });
    expect(ok.body.data.title.reward.collectedAt).toEqual(expect.any(String));
    expect(await xpOf('ana')).toBe(before + 200);
    const h = await history('ana');
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ xp: 200, m: { source_type: 'MonthlyRewardAllocation', source_id: alloc.xp, base_xp: 200, metric_type: 'best_puzzle_mixer', year: back(1).year, month: back(1).month } });
    expect(h[0].m.boost).toBeUndefined();
    expect(await q(`SELECT status, accounts_event_point_id::int AS h, collected_at IS NOT NULL AS c FROM monthly_reward_allocations WHERE id = ${alloc.xp}`)).toEqual([{ status: 2, h: h[0].id, c: true }]);

    // Again later: nothing more.
    const again = await me('ana').post(`/${alloc.xp}/collect`);
    expect([again.status, again.body.code]).toEqual([409, 'ALREADY_COLLECTED']);
    expect(await xpOf('ana')).toBe(before + 200);
    expect(await history('ana')).toHaveLength(1);
    // The list shows it collected.
    expect(titleOf(await me('ana').get(), 'best_puzzle_mixer').reward).toMatchObject({ status: 'collected', canCollect: false });
  });

  it('collect refuses old Rails XP, gifts and other students\' rewards; nothing credited', async () => {
    const before = await xpOf('ana');
    const rows = (await history('ana')).length;
    const legacy = await me('ana').post(`/${alloc.legacy}/collect`);
    const gift = await me('ana').post(`/${alloc.gift}/collect`);
    const other = await me('ana').post(`/${alloc.cid}/collect`);
    if (has024) {
      expect([legacy.status, legacy.body.code]).toEqual([409, 'REWARD_NOT_CLAIMABLE']);
      expect([gift.status, gift.body.code]).toEqual([409, 'REWARD_NOT_CLAIMABLE']);
      expect([other.status, other.body.code]).toEqual([404, 'NOT_FOUND']);
    } else {
      for (const r of [legacy, gift, other]) expect(r.status).toBe(503);
    }
    expect(await xpOf('ana')).toBe(before);
    expect(await history('ana')).toHaveLength(rows);
    expect((await me('ana').post('/abc/collect')).body.code).toBe('VALIDATION_FAILED');
  });

  it('gift claim: the address, then claimed; the parent\'s consent shown; XP and second claims refused', async () => {
    const bad = await me('ana').post(`/${alloc.gift}/claim`, { ...address, postalCode: '' });
    expect([bad.status, bad.body.code]).toEqual([422, 'VALIDATION_FAILED']);
    const r = await me('ana').post(`/${alloc.gift}/claim`, address);
    expect(r.status).toBe(200);
    expect(r.body.data.title.reward).toMatchObject({ allocationId: alloc.gift, status: 'claimed', canClaim: false, parentConsent: 'not_requested' });
    expect(await q(`SELECT status, full_name, city, claimed_at IS NOT NULL AS c FROM monthly_reward_allocations WHERE id = ${alloc.gift}`)).toEqual([
      { status: 1, full_name: 'Maria Popescu', city: 'Cluj-Napoca', c: true },
    ]);
    expect((await me('ana').post(`/${alloc.gift}/claim`, address)).body.code).toBe('REWARD_NOT_CLAIMABLE');
    expect((await me('ana').post(`/${alloc.legacy}/claim`, address)).body.code).toBe('REWARD_NOT_CLAIMABLE');
    expect((await me('ana').post(`/${alloc.cid}/claim`, address)).status).toBe(404);
    // Admin ships it: the app follows.
    await x(`UPDATE monthly_reward_allocations SET shipped_at = ${now}, tracking_number = 'RO123' WHERE id = ${alloc.gift}`);
    expect(titleOf(await me('ana').get(q2(back(2))), 'training_champion').reward).toMatchObject({ status: 'shipped', trackingNumber: 'RO123' });
  });

  it('popup: shown, then hidden; nothing else changes', async () => {
    await x(`UPDATE accounts SET show_monthly_reward_popup = true WHERE id = ${ids.ana}`);
    const before = (await me('ana').get()).body.data;
    expect(before.showPopup).toBe(true);
    const allocations = await q(`SELECT * FROM monthly_reward_allocations ORDER BY id`);
    const r = await me('ana').post('/popup/seen');
    expect([r.status, r.body.data]).toEqual([200, { showPopup: false }]);
    const after = (await me('ana').get()).body.data;
    expect(after.showPopup).toBe(false);
    expect(after.titles).toEqual(before.titles);
    expect(after.summary).toEqual(before.summary);
    expect(await q(`SELECT * FROM monthly_reward_allocations ORDER BY id`)).toEqual(allocations);
    // Only ana's flag.
    await x(`UPDATE accounts SET show_monthly_reward_popup = true WHERE id = ${ids.cid}`);
    await me('ana').post('/popup/seen');
    expect((await me('cid').get()).body.data.showPopup).toBe(true);
  });

  it('only the student\'s own rewards', async () => {
    const d = (await me('cid').get()).body.data;
    expect(titleOf({ data: d }, 'performer_of_month').reward.allocationId).toBe(alloc.cid);
    expect(titleOf({ data: d }, 'best_puzzle_mixer').earned).toBe(false);
    expect((await me('cid').get(`/${back(1).year}/${back(1).month}/best_puzzle_mixer`)).body.data.title.reward).toBeNull();
  });
});
