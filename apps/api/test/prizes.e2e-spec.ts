/**
 * End-to-end tests of Competition Prizes and Monthly Prizes (Profile › Achievements) against a real Postgres: the two
 * separate lists (filters, paging, prizes waiting first, the summary), the standard claim (XP credited once on the claim
 * with exactly one XP history row, two taps at once credit once; a physical prize claimed with the delivery details),
 * prizes not shown before results are out, other students' prizes, XP already credited before claims existed, the older
 * claim endpoints, and the Monthly Titles list left as it is by claims. Allocations are written as the results build /
 * TIP finalize / the monthly job write them (campaign-arena, tip-competitions and monthly-job suites cover those).
 * Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ymAt, ymIndex, ymOf } from '../src/app-api/achievements/monthly-achievements.rules';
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

describeDb('Competition Prizes and Monthly Prizes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let giftId = 0;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const comp: Record<string, number> = {};
  const a: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const api = (who: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body?: object) => {
      const r = http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
      return body === undefined ? r : r.send(body);
    },
  });
  const now = "(now() AT TIME ZONE 'UTC')";
  const cur = ymAt(new Date());
  const back = (n: number) => ymOf(ymIndex(cur) - n);
  const xpOf = async (who: string) => (await q<{ xp: number }>(`SELECT total_xp AS xp FROM accounts WHERE id = ${ids[who]}`))[0].xp;
  const history = (who: string, key: string) =>
    q(`SELECT ap.id::int AS id, ap.xp, ap.accounts_booster_id, ap.metadata::jsonb AS m FROM bx_block_educational_gamification_accounts_event_points ap
       JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE ap.account_id = ${ids[who]} AND e.key = '${key}' ORDER BY ap.id`);
  const address = { fullName: 'Maria Popescu', email: 'parent@example.com', phone: '+40722123456', addressLine1: 'Str. Memorandumului 28', city: 'Cluj-Napoca', country: 'Romania', postalCode: '400114' };

  async function campaign(name: string, arena: 'periodic' | 'special', finalized: boolean) {
    const [r] = await q<{ id: bigint }>(`INSERT INTO campaigns (name, arena_type, from_date, to_date, lesson_selection_mode, status, leaderboard_finalized, created_at, updated_at)
      VALUES ('${name}', '${arena}', ${now} - interval '10 days', ${now} - interval '3 days', 'manual', 2, ${finalized}, ${now}, ${now}) RETURNING id`);
    return Number(r.id);
  }
  async function tip(title: string, finalized: boolean) {
    const [r] = await q<{ id: bigint }>(`INSERT INTO tip_competitions (title, start_date, end_date, status, content_type, rewards_finalized, created_at, updated_at)
      VALUES ('${title}', ${now} - interval '10 days', ${now} - interval '3 days', 2, 0, ${finalized}, ${now}, ${now}) RETURNING id`);
    return Number(r.id);
  }
  /** As the results build writes it: XP 4 credited (before claims) or 0 pending (claims on); a gift 0 waiting. */
  async function campaignPrize(who: string, campaignId: number, prize: 'xp' | 'gift', status: number, xp: number | null, ageDays: number) {
    const [r] = await q<{ id: bigint }>(`INSERT INTO campaign_reward_allocations (campaign_id, campaign_reward_id, account_id, reward_type, prize_type, reward_gift_id, reward_gift_name, xp_amount, rank, metric_value, status, created_at, updated_at)
      VALUES (${campaignId}, 1, ${ids[who]}, 0, ${prize === 'gift' ? 0 : 1}, ${prize === 'gift' ? giftId : 'NULL'}, ${prize === 'gift' ? "'Skateboard'" : 'NULL'}, ${xp ?? 'NULL'}, 1, 200, ${status},
              ${now} - interval '${ageDays} days', ${now}) RETURNING id`);
    return Number(r.id);
  }
  async function tipPrize(who: string, tipId: number, prize: 'xp' | 'gift', status: number, xp: number | null, ageDays: number) {
    const [r] = await q<{ id: bigint }>(`INSERT INTO tip_competition_reward_allocations (tip_competition_id, tip_submission_id, account_id, prize_type, reward_gift_id, reward_gift_name, xp_amount, rank, status, created_at, updated_at)
      VALUES (${tipId}, 1, ${ids[who]}, ${prize === 'gift' ? 0 : 1}, ${prize === 'gift' ? giftId : 'NULL'}, ${prize === 'gift' ? "'Skateboard'" : 'NULL'}, ${xp ?? 'NULL'}, 2, ${status},
              ${now} - interval '${ageDays} days', ${now}) RETURNING id`);
    return Number(r.id);
  }
  async function monthlyPrize(who: string, monthsBack: number, metric: number, prize: 'xp' | 'gift', status: number, xp: number | null = null) {
    const p = back(monthsBack);
    const [r] = await q<{ id: bigint }>(`INSERT INTO monthly_reward_allocations (account_id, month, year, metric_type, prize_type, xp_amount, reward_gift_id, reward_gift_name, rank, metric_value, status, created_at, updated_at)
      VALUES (${ids[who]}, ${p.month}, ${p.year}, ${metric}, ${prize === 'gift' ? 0 : 1}, ${xp ?? 'NULL'}, ${prize === 'gift' ? giftId : 'NULL'}, ${prize === 'gift' ? "'Skateboard'" : 'NULL'}, 1, 42, ${status}, ${now}, ${now}) RETURNING id`);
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
    for (const who of ['ana', 'ben']) {
      const [r] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 990, ${now} - interval '200 days', ${now}) RETURNING id`);
      ids[who] = Number(r.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${r.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }

    comp.p1 = await campaign('November Main Stage', 'periodic', true);
    comp.s1 = await campaign('Special Cup', 'special', true);
    comp.p2 = await campaign('Still building', 'periodic', false);
    comp.t1 = await tip('Best study tip', true);
    comp.t2 = await tip('In review', false);
    // ana: an XP prize waiting (claims on), XP credited when results were built (before claims), a gift waiting,
    // TIP XP waiting and a TIP gift already claimed; prizes of competitions without results are not shown.
    a.cXp = await campaignPrize('ana', comp.p1, 'xp', 0, 40, 1);
    a.cOld = await campaignPrize('ana', comp.s1, 'xp', 4, 30, 5);
    a.cGift = await campaignPrize('ana', comp.s1, 'gift', 0, null, 4);
    a.cHidden = await campaignPrize('ana', comp.p2, 'xp', 0, 25, 0);
    a.tXp = await tipPrize('ana', comp.t1, 'xp', 0, 50, 2);
    a.tGift = await tipPrize('ana', comp.t1, 'gift', 1, null, 3);
    a.tHidden = await tipPrize('ana', comp.t2, 'xp', 0, 60, 0);
    a.benXp = await campaignPrize('ben', comp.p1, 'xp', 0, 40, 1);
    // ana's monthly prizes: 200 XP waiting (the 2.0 job), a gift waiting, an old Rails XP prize (marked credited, no XP).
    a.mXp = await monthlyPrize('ana', 1, 3, 'xp', 0, 200);
    a.mGift = await monthlyPrize('ana', 1, 4, 'gift', 0);
    a.mLegacy = await monthlyPrize('ana', 3, 7, 'xp', 2, 150);
    a.mOld = await monthlyPrize('ana', 2, 5, 'xp', 0, 70);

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

  it('need an account', async () => {
    for (const url of ['/api/v1/me/competition-prizes', '/api/v1/me/monthly-prizes']) expect((await http().get(url)).status).toBe(401);
  });

  it('competition prizes: arenas and TIP in one list once results are out, waiting ones first, with a summary', async () => {
    const r = await api('ana').get('/me/competition-prizes');
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d.summary).toEqual({ toClaim: 3, xpToClaim: 90, giftsToClaim: 1 });
    expect([d.total, d.hasMore, d.page, d.perPage]).toEqual([5, false, 1, 10]);
    // Waiting first (newest first), then the others (newest first). Nothing of competitions without results; no monthly prize.
    expect(d.prizes.map((p: any) => [p.prizeId, p.status, p.canClaim])).toEqual([
      [`periodic-${a.cXp}`, 'to_claim', true],
      [`tip-${a.tXp}`, 'to_claim', true],
      [`special-${a.cGift}`, 'to_claim', true],
      [`tip-${a.tGift}`, 'claimed', false],
      [`special-${a.cOld}`, 'credited', false],
    ]);
    expect(d.prizes[0]).toMatchObject({ source: 'periodic', competition: { id: comp.p1, name: 'November Main Stage' }, rank: 1, rewardType: 'XP_RANKING', opened: null, type: 'xp', xp: 40, gift: null, parentConsent: null, creditedAt: null });
    expect(d.prizes[1]).toMatchObject({ source: 'tip', competition: { id: comp.t1, name: 'Best study tip' }, rewardType: null, league: null, opened: false });
    expect(d.prizes[2]).toMatchObject({ type: 'gift', xp: null, gift: { id: giftId, name: 'Skateboard' }, parentConsent: 'not_requested', trackingNumber: null });
  });

  it('competition prizes: filters and pages', async () => {
    const ids_ = async (query: string) => (await api('ana').get(`/me/competition-prizes${query}`)).body.data.prizes.map((p: any) => p.prizeId);
    expect(await ids_('?source=tip')).toEqual([`tip-${a.tXp}`, `tip-${a.tGift}`]);
    expect(await ids_('?source=special&type=xp')).toEqual([`special-${a.cOld}`]);
    expect(await ids_('?type=gift')).toEqual([`special-${a.cGift}`, `tip-${a.tGift}`]);
    expect(await ids_('?status=claimed')).toEqual([`tip-${a.tGift}`, `special-${a.cOld}`]);
    expect((await ids_('?status=to_claim')).length).toBe(3);
    const p1 = (await api('ana').get('/me/competition-prizes?perPage=2')).body.data;
    expect([p1.prizes.length, p1.total, p1.hasMore]).toEqual([2, 5, true]);
    const p3 = (await api('ana').get('/me/competition-prizes?perPage=2&page=3')).body.data;
    expect([p3.prizes.map((p: any) => p.prizeId), p3.hasMore, p3.summary.toClaim]).toEqual([[`special-${a.cOld}`], false, 3]);
    for (const bad of ['?perPage=51', '?page=0', '?source=monthly', '?status=open', '?type=cash']) expect([bad, (await api('ana').get(`/me/competition-prizes${bad}`)).status]).toEqual([bad, 422]);
  });

  it('competition prizes: one prize; others\', wrong arena and not-yet-public ones are not found', async () => {
    const one = await api('ana').get(`/me/competition-prizes/periodic-${a.cXp}`);
    expect([one.status, one.body.data.prizeId, one.body.data.xp]).toEqual([200, `periodic-${a.cXp}`, 40]);
    for (const id of [`special-${a.cXp}`, `periodic-${a.cGift}`, `periodic-${a.benXp}`, `periodic-${a.cHidden}`, `tip-${a.tHidden}`, 'periodic-999999']) {
      expect([id, (await api('ana').get(`/me/competition-prizes/${id}`)).status, (await api('ana').post(`/me/competition-prizes/${id}/claim`)).status]).toEqual([id, 404, 404]);
    }
    expect((await api('ana').get('/me/competition-prizes/monthly-1')).status).toBe(422);
  });

  it('claiming competition XP: credited once on the claim, one XP history row, two taps at once credit once', async () => {
    const xp0 = await xpOf('ana');
    expect(await history('ana', 'campaign_reward_xp')).toEqual([]); // allocated pending: no XP, no history row
    const taps = await Promise.all([1, 2, 3].map(() => api('ana').post(`/me/competition-prizes/periodic-${a.cXp}/claim`)));
    const ok = taps.filter((t) => t.status === 200);
    expect(ok).toHaveLength(1);
    expect(taps.filter((t) => t.status === 409).map((t) => t.body.code)).toEqual(['ALREADY_CLAIMED', 'ALREADY_CLAIMED']);
    expect(ok[0].body.data).toMatchObject({ prize: { prizeId: `periodic-${a.cXp}`, status: 'credited', canClaim: false }, credited: { xp: 40, totalXp: xp0 + 40 } });
    expect(ok[0].body.data.prize.creditedAt).toEqual(expect.any(String));
    expect(await xpOf('ana')).toBe(xp0 + 40);
    const h = await history('ana', 'campaign_reward_xp');
    expect(h.map((r: any) => [r.xp, r.accounts_booster_id, r.m.source_type, r.m.source_id, r.m.base_xp, r.m.campaign_id])).toEqual([[40, null, 'CampaignRewardAllocation', a.cXp, 40, comp.p1]]);
    const [row] = await q(`SELECT status, credited_at IS NOT NULL AS credited, accounts_event_point_id::int AS ap FROM campaign_reward_allocations WHERE id = ${a.cXp}`);
    expect(row).toEqual({ status: 4, credited: true, ap: h[0].id });
    // Again later: nothing more.
    const again = await api('ana').post(`/me/competition-prizes/periodic-${a.cXp}/claim`);
    expect([again.status, again.body.code, await xpOf('ana')]).toEqual([409, 'ALREADY_CLAIMED', xp0 + 40]);
    expect((await api('ana').get('/me/competition-prizes?status=to_claim')).body.data.summary).toEqual({ toClaim: 2, xpToClaim: 50, giftsToClaim: 1 });
  });

  it('claiming TIP XP uses its own event; XP credited before claims existed is never credited again', async () => {
    const xp0 = await xpOf('ana');
    const r = await api('ana').post(`/me/competition-prizes/tip-${a.tXp}/claim`, {});
    expect([r.status, r.body.data?.credited]).toEqual([200, { xp: 50, totalXp: xp0 + 50 }]);
    expect((await history('ana', 'tip_reward_xp')).map((h: any) => [h.xp, h.m.source_type, h.m.source_id, h.m.tip_competition_id])).toEqual([[50, 'TipCompetitionRewardAllocation', a.tXp, comp.t1]]);
    const old = await api('ana').post(`/me/competition-prizes/special-${a.cOld}/claim`);
    expect([old.status, old.body.code]).toEqual([409, 'ALREADY_CLAIMED']);
    expect(await xpOf('ana')).toBe(xp0 + 50);
  });

  it('claiming a physical prize: the delivery details, once; the arena\'s own claim agrees', async () => {
    const before = await q(`SELECT status FROM campaign_reward_allocations WHERE id = ${a.cGift}`);
    for (const body of [undefined, {}, { ...address, postalCode: '!' }]) {
      const r = await api('ana').post(`/me/competition-prizes/special-${a.cGift}/claim`, body);
      expect([r.status, r.body.code]).toEqual([422, 'VALIDATION_FAILED']);
    }
    expect(await q(`SELECT status FROM campaign_reward_allocations WHERE id = ${a.cGift}`)).toEqual(before);
    const r = await api('ana').post(`/me/competition-prizes/special-${a.cGift}/claim`, address);
    expect([r.status, r.body.data.prize.status, r.body.data.prize.canClaim, r.body.data.credited]).toEqual([200, 'claimed', false, null]);
    const [row] = await q(`SELECT status, full_name, postal_code, claimed_at IS NOT NULL AS c, credited_at FROM campaign_reward_allocations WHERE id = ${a.cGift}`);
    expect(row).toEqual({ status: 1, full_name: 'Maria Popescu', postal_code: '400114', c: true, credited_at: null });
    expect((await api('ana').post(`/me/competition-prizes/special-${a.cGift}/claim`, address)).body.code).toBe('ALREADY_CLAIMED');
    expect((await api('ana').post(`/special-arena/campaigns/${comp.s1}/prize/claim`, address)).body.code).toBe('REWARD_NOT_CLAIMABLE');
    // An XP prize through the arena's address claim: refused, nothing credited (it is claimed in Competition Prizes).
    const xp0 = await xpOf('ben');
    const viaArena = await api('ben').post(`/periodic-arena/campaigns/${comp.p1}/prize/claim`, address);
    expect([viaArena.status, viaArena.body.code, viaArena.body.message, await xpOf('ben')]).toEqual([409, 'REWARD_NOT_CLAIMABLE', expect.stringMatching(/competition-prizes/), xp0]);
  });

  it('monthly prizes: a separate list with the same rules; competition prizes are not in it', async () => {
    const d = (await api('ana').get('/me/monthly-prizes')).body.data;
    expect(d.summary).toEqual({ toClaim: 3, xpToClaim: 270, giftsToClaim: 1 });
    expect(d.prizes.map((p: any) => [p.prizeId, p.metricKey, p.status, p.canClaim])).toEqual([
      [a.mGift, 'training_champion', 'to_claim', true], // the same month: the newer prize first
      [a.mXp, 'best_puzzle_mixer', 'to_claim', true],
      [a.mOld, expect.any(String), 'to_claim', true],
      [a.mLegacy, expect.any(String), 'not_claimable', false],
    ]);
    expect(d.prizes[1]).toMatchObject({ year: back(1).year, month: back(1).month, type: 'xp', xp: 200, gift: null });
    expect((await api('ana').get('/me/monthly-prizes?status=claimed')).body.data.prizes).toEqual([]);
    expect((await api('ana').get('/me/monthly-prizes?type=gift')).body.data.prizes.map((p: any) => p.prizeId)).toEqual([a.mGift]);
    expect((await api('ben').get('/me/monthly-prizes')).body.data).toMatchObject({ total: 0, prizes: [], summary: { toClaim: 0 } });
    expect((await api('ben').get(`/me/monthly-prizes/${a.mXp}`)).status).toBe(404);
    expect((await api('ana').get('/me/monthly-prizes/abc')).status).toBe(422);
  });

  it('claiming monthly XP: once, one history row; the Monthly Titles list stays as it is', async () => {
    const title = async () => (await api('ana').get(`/me/achievements/monthly?year=${back(1).year}&month=${back(1).month}`)).body.data.titles.find((t: any) => t.metricKey === 'best_puzzle_mixer');
    const before = await title();
    expect([before.earned, before.highlight]).toEqual([true, true]);
    const xp0 = await xpOf('ana');
    const taps = await Promise.all([1, 2].map(() => api('ana').post(`/me/monthly-prizes/${a.mXp}/claim`)));
    expect(taps.map((t) => t.status).sort()).toEqual([200, 409]);
    expect(await xpOf('ana')).toBe(xp0 + 200);
    expect((await history('ana', 'monthly_reward_xp')).map((h: any) => [h.xp, h.m.source_type, h.m.source_id, h.m.metric_type])).toEqual([[200, 'MonthlyRewardAllocation', a.mXp, 'best_puzzle_mixer']]);
    const after = await title();
    expect([after.earned, after.highlight, after.earnedCount]).toEqual([true, true, 1]);
    // The older collect endpoint sees the same claim.
    expect((await api('ana').post(`/me/achievements/monthly/${a.mXp}/collect`)).body.code).toBe('ALREADY_COLLECTED');
    // Collected with the older endpoint first: the new claim refuses it, nothing twice.
    const collected = await api('ana').post(`/me/achievements/monthly/${a.mOld}/collect`);
    expect(collected.status).toBe(200);
    const xp1 = await xpOf('ana');
    expect(xp1).toBe(xp0 + 270);
    expect((await api('ana').post(`/me/monthly-prizes/${a.mOld}/claim`)).body.code).toBe('ALREADY_CLAIMED');
    expect((await history('ana', 'monthly_reward_xp')).length).toBe(2);
    // An old Rails XP prize: nothing to claim.
    const legacy = await api('ana').post(`/me/monthly-prizes/${a.mLegacy}/claim`);
    expect([legacy.status, legacy.body.code, await xpOf('ana')]).toEqual([409, 'REWARD_NOT_CLAIMABLE', xp1]);
    // Someone else's: not found, nothing credited.
    expect((await api('ben').post(`/me/monthly-prizes/${a.mXp}/claim`)).status).toBe(404);
  });

  it('claiming a monthly gift: the delivery details, once', async () => {
    expect((await api('ana').post(`/me/monthly-prizes/${a.mGift}/claim`, { fullName: 'x' })).status).toBe(422);
    const r = await api('ana').post(`/me/monthly-prizes/${a.mGift}/claim`, address);
    expect([r.status, r.body.data.prize.status, r.body.data.prize.parentConsent, r.body.data.credited]).toEqual([200, 'claimed', 'not_requested', null]);
    expect((await api('ana').post(`/me/monthly-prizes/${a.mGift}/claim`, address)).body.code).toBe('ALREADY_CLAIMED');
    expect((await api('ana').post(`/me/achievements/monthly/${a.mGift}/claim`, address)).body.code).toBe('REWARD_NOT_CLAIMABLE');
    const d = (await api('ana').get('/me/monthly-prizes')).body.data;
    expect(d.summary).toEqual({ toClaim: 0, xpToClaim: 0, giftsToClaim: 0 });
    // The competition list was not touched by any monthly claim.
    expect((await api('ana').get('/me/competition-prizes')).body.data.total).toBe(5);
  });
});
