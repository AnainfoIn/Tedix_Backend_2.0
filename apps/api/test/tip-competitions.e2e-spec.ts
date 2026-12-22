/**
 * End-to-end tests of TIP competitions against a real Postgres: the admin creates, publishes and (only) ends a live
 * competition early; students see it, send one entry (image or video), see others' entries only after submitting or
 * once submissions end; the admin rewards, ranks and finalizes; students see the results and claim gifts.
 * Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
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
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(64, 1)]);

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

describeDb('TIP competitions (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken = '';
  const tokens: Record<string, string> = {};
  const accountIds: Record<string, number> = {};
  let giftId = 0;
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const student = (who: string) => ({
    get: (url: string) => http().get(`/api/v1/tip-competitions${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1/tip-competitions${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
    submit: (id: number, description: string | null, file?: { buffer: Buffer; name: string; type: string }) => {
      const r = http().post(`/api/v1/tip-competitions/${id}/submission`).set('Authorization', `Bearer ${tokens[who]}`);
      if (description !== null) r.field('description', description);
      return file ? r.attach('file', file.buffer, { filename: file.name, contentType: file.type }) : r;
    },
  });
  const image = { buffer: JPEG, name: 'trick.jpg', type: 'image/jpeg' };
  const video = { buffer: MP4, name: 'trick.mp4', type: 'video/mp4' };
  const admin = {
    get: (url: string) => http().get(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`),
    post: (url: string, body: object = {}) => http().post(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
    put: (url: string, body: object) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
  };
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  /** Blobs not used by any attachment: a refused upload must not leave one behind. */
  const orphanBlobs = async () =>
    (await q<{ n: number }>('SELECT COUNT(*)::int AS n FROM active_storage_blobs b WHERE NOT EXISTS (SELECT 1 FROM active_storage_attachments a WHERE a.blob_id = b.id)'))[0].n;

  /**
   * Creates a Draft (text content) through the admin API; `publish` publishes it; `live` moves its start to the past.
   * These are old competitions (reviewed by the admin, no vote): the voting window the form requires since db change
   * 022 is removed, as on competitions created before it (tip-voting.e2e-spec.ts covers the voting ones). The suite
   * also passes on a database without 022.
   */
  async function competition(title: string, opts: { publish?: boolean; live?: boolean; endMinutes?: number } = {}) {
    const end = opts.endMinutes ?? 2 * 1440;
    const r = await admin.post('/tip_competitions', {
      title, description: `About ${title}`, contentType: 0, contentText: '<p>Show us</p>', startDate: inMinutes(2), endDate: inMinutes(end), status: 0,
      votingStartDate: inMinutes(end), votingEndDate: inMinutes(end + 1440),
    });
    expect([r.status, r.body.errors]).toEqual([201, undefined]);
    const id = r.body.data.id as number;
    // Before 022 the window fields are ignored (no columns): the same old competition.
    if ((await q<{ ok: boolean }>("SELECT to_regclass('tip_votes') IS NOT NULL AS ok"))[0].ok) {
      await x(`UPDATE tip_competitions SET voting_start_date = NULL, voting_end_date = NULL WHERE id = ${id}`);
    }
    if (opts.publish || opts.live) expect((await admin.put(`/tip_competitions/${id}`, { status: 1 })).status).toBe(200);
    if (opts.live) await x(`UPDATE tip_competitions SET start_date = (now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE id = ${id}`);
    return id;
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
    // The Rails indexes these tests rely on (the schema file has tables only).
    await x('CREATE UNIQUE INDEX index_tip_submissions_on_tip_competition_id_and_account_id ON tip_submissions (tip_competition_id, account_id)');
    await x('CREATE UNIQUE INDEX index_tip_competitions_on_title ON tip_competitions (title)');

    const now = "(now() AT TIME ZONE 'UTC')";
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${now}, ${now})`);
    const [g] = await q<{ id: bigint }>(`INSERT INTO reward_gifts (name, description, created_at, updated_at) VALUES ('Skateboard', 'A board', ${now}, ${now}) RETURNING id`);
    giftId = Number(g.id);
    for (const who of ['ana', 'ben', 'cid', 'dan']) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 990, ${now}, ${now}) RETURNING id`);
      accountIds[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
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

  it('drafts and scheduled competitions stay hidden; a scheduled one refuses entries as not started', async () => {
    const draft = await competition('Hidden draft');
    const scheduled = await competition('Scheduled one', { publish: true });
    const list = await student('ana').get('');
    expect(list.status).toBe(200);
    expect(list.body.data.competitions.map((c: any) => c.id)).not.toEqual(expect.arrayContaining([draft]));
    expect(list.body.data.competitions.map((c: any) => c.id)).not.toContain(scheduled);
    expect((await student('ana').get(`/${draft}`)).status).toBe(404);
    expect((await student('ana').get(`/${scheduled}`)).status).toBe(404);
    const early = await student('ana').submit(scheduled, 'Too early', image);
    expect([early.status, early.body.code, early.body.errors?.reason?.[0]]).toEqual([409, 'TIP_COMPETITION_NOT_OPEN', 'not_started']);
    // End now: only for a live competition.
    expect((await admin.post(`/tip_competitions/${scheduled}/rewards/close`)).body.message).toMatch(/not started yet/);
    expect((await admin.post(`/tip_competitions/${draft}/rewards/close`)).body.message).toMatch(/Only a published competition/);
    expect(await orphanBlobs()).toBe(0);
  });

  it('full flow: live lock, one entry each, hidden entries, End now, review, ranking, finalize, results and claims', async () => {
    const id = await competition('Best trick', { live: true });

    // Live: listed first with a countdown; nothing can be edited.
    const list = (await student('ana').get('?filter=live')).body.data;
    expect(list.competitions[0]).toMatchObject({ id, state: 'live', canSubmit: true, submitted: false, participants: 0 });
    expect(list.competitions[0].remainingSeconds).toBeGreaterThan(0);
    for (const change of [{ endDate: inMinutes(5 * 1440) }, { description: 'Changed' }, { status: 2 }, { title: 'Renamed' }]) {
      const r = await admin.put(`/tip_competitions/${id}`, change);
      expect(r.status).toBe(422);
      expect(JSON.stringify(r.body.errors)).toMatch(/once the TIP competition is live/);
    }

    // Entry checks: a file and a description are required, renamed files are refused, nothing is left behind.
    expect((await student('ana').submit(id, 'No file')).status).toBe(422);
    expect((await student('ana').submit(id, null, image)).status).toBe(422);
    const fake = await student('ana').submit(id, 'Fake', { buffer: Buffer.from('not an image at all'), name: 'x.jpg', type: 'image/jpeg' });
    expect([fake.status, fake.body.errors?.file?.[0]]).toEqual([422, expect.stringMatching(/not a valid JPEG or PNG/)]);
    expect((await student('ana').submit(id, 'Pdf', { buffer: JPEG, name: 'x.pdf', type: 'application/pdf' })).status).toBe(422);

    // Before submitting, ben cannot see others' entries.
    const ana = await student('ana').submit(id, '  My kickflip  ', image);
    expect(ana.status).toBe(201);
    expect(ana.body.data).toMatchObject({ id, submitted: true, canSubmit: false, othersVisible: true, mySubmission: { description: 'My kickflip', media: { type: 'image' } } });
    const again = await student('ana').submit(id, 'Second try', video);
    expect([again.status, again.body.code]).toEqual([409, 'ALREADY_SUBMITTED']);
    const hidden = await student('ben').get(`/${id}/submissions`);
    expect([hidden.status, hidden.body.code]).toEqual([403, 'TIP_ENTRIES_HIDDEN']);
    expect((await student('ana').get(`/${id}/submissions`)).body.data.total).toBe(0); // never their own
    expect((await student('ben').submit(id, 'Ollie video', video)).body.data.mySubmission.media.type).toBe('video');
    const seen = (await student('ana').get(`/${id}/submissions`)).body.data;
    expect([seen.total, seen.submissions[0].userName, seen.submissions[0].media.type]).toEqual([1, 'ben', 'video']);
    expect((await student('ana').get('?filter=mine')).body.data.competitions.map((c: any) => c.id)).toContain(id);
    // Results are not public while live.
    expect((await student('ana').get(`/${id}/results`)).body.data).toMatchObject({ final: false, winners: [], state: 'live' });
    // Rewards cannot be assigned while it is live.
    const subs = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data.submissions;
    const subOf = (who: string) => subs.find((s: any) => s.accountId === accountIds[who]).id;
    expect((await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: subOf('ana'), prizeType: 'xp', xpAmount: 10 })).status).not.toBe(201);
    expect(await orphanBlobs()).toBe(0);

    // End now: submissions stop at once and the end becomes now.
    const ended = await admin.post(`/tip_competitions/${id}/rewards/close`);
    expect([ended.status, ended.body.data.competition.stage]).toEqual([201, 'review']);
    const [row] = await q<{ status: number; over: boolean }>(`SELECT status, end_date <= (now() AT TIME ZONE 'UTC') AS over FROM tip_competitions WHERE id = ${id}`);
    expect(row).toEqual({ status: 2, over: true });
    expect((await admin.post(`/tip_competitions/${id}/rewards/close`)).body.message).toMatch(/already closed/);
    const late = await student('cid').submit(id, 'Late', image);
    expect([late.status, late.body.code, late.body.errors?.reason?.[0]]).toEqual([409, 'TIP_COMPETITION_NOT_OPEN', 'closed']);
    expect(await orphanBlobs()).toBe(0);
    const review = (await student('cid').get(`/${id}`)).body.data;
    expect(review).toMatchObject({ state: 'in_review', canSubmit: false, remainingSeconds: 0, othersVisible: true, mySubmission: null, myResult: null });
    expect((await student('cid').get(`/${id}/submissions`)).body.data.total).toBe(2);
    expect((await student('ana').get('?filter=past')).body.data.competitions.map((c: any) => c.id)).toContain(id);
    expect((await admin.put(`/tip_competitions/${id}`, { description: 'x' })).status).toBe(422);

    // Review: a gift for ana, XP for ben, then ben moved up to rank 1.
    const gift = await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: subOf('ana'), prizeType: 'gift', rewardGiftId: giftId });
    expect(gift.status).toBe(201);
    const xp = await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: subOf('ben'), prizeType: 'xp', xpAmount: 50 });
    const benReward = xp.body.data.rewards.find((r: any) => r.submissionId === subOf('ben'));
    expect(benReward.rank).toBe(2);
    const moved = await admin.put(`/tip_competitions/${id}/rewards/${benReward.id}/rank`, { rank: 1 });
    expect(moved.body.data.rewards.map((r: any) => [r.submissionId, r.rank])).toEqual([[subOf('ben'), 1], [subOf('ana'), 2]]);
    // Not final yet: no claim, no public ranking.
    const early = await student('ana').post(`/${id}/reward/claim`, {});
    expect((await student('ana').get(`/${id}/results`)).body.data.final).toBe(false);
    expect(early.status).toBe(422); // body checked first
    const claim = { fullName: 'Ana Pop', email: 'ana@tedix.test', phone: '+40712345678', addressLine1: 'Str. Mare 1', city: 'Cluj', country: 'Romania', postalCode: '400001' };
    const notYet = await student('ana').post(`/${id}/reward/claim`, claim);
    expect([notYet.status, notYet.body.code]).toEqual([409, 'REWARD_NOT_CLAIMABLE']);
    // A list changed by someone else is not finalized.
    expect((await admin.post(`/tip_competitions/${id}/rewards/finalize`, { expectedRewards: 1 })).status).toBe(409);

    // Finalize: everything locked; the XP reward waits for ben's claim (db change 026), then is credited (total and Learning badge).
    const fin = await admin.post(`/tip_competitions/${id}/rewards/finalize`, { expectedRewards: 2 });
    expect([fin.status, fin.body.data.competition.stage, fin.body.result]).toEqual([201, 'finalized', { credited: 0, xp: 0, gifts: 1, waitingForClaim: 1 }]);
    const benXp = async () => (await q<{ total_xp: number; learning_premium: boolean }>(`SELECT total_xp, learning_premium FROM accounts WHERE id = ${accountIds.ben}`))[0];
    expect(await benXp()).toEqual({ total_xp: 990, learning_premium: false });
    const benPrize = (await student('ben').get(`/${id}`)).body.data.myResult;
    expect(benPrize).toMatchObject({ rewardStatus: 'pending', canClaim: true, prizeId: `tip-${benReward.id}` });
    expect((await http().post(`/api/v1/me/competition-prizes/${benPrize.prizeId}/claim`).set('Authorization', `Bearer ${tokens.ben}`).send({})).status).toBe(200);
    expect(await benXp()).toEqual({ total_xp: 1040, learning_premium: true });
    // The XP prize is in the XP history (the allocation as source), once, even when Finalize is asked again below.
    const tipXp = await q(`SELECT ap.xp, ap.metadata FROM bx_block_educational_gamification_accounts_event_points ap
       JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE ap.account_id = ${accountIds.ben} AND e.key = 'tip_reward_xp'`);
    expect(tipXp).toEqual([{ xp: 50, metadata: { tip_competition_id: Number(id), source_type: 'TipCompetitionRewardAllocation', source_id: Number(benReward.id), base_xp: 50 } }]);
    expect((await admin.post(`/tip_competitions/${id}/rewards/finalize`, { expectedRewards: 2 })).status).toBe(409);
    expect((await q(`SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points ap JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE e.key = 'tip_reward_xp'`))[0].n).toBe(1);
    expect((await admin.put(`/tip_competitions/${id}/rewards/${benReward.id}/rank`, { rank: 2 })).status).not.toBe(200);
    expect((await admin.put(`/tip_competitions/${id}`, { title: 'After' })).status).toBe(422);

    // Results: ranked winners with prizes; each student sees their own result.
    const results = (await student('cid').get(`/${id}/results`)).body.data;
    expect(results).toMatchObject({ state: 'results', final: true, participants: 2, me: null });
    expect(results.winners.map((w: any) => [w.rank, w.userName, w.prize.type, w.isMe])).toEqual([[1, 'ben', 'xp', false], [2, 'ana', 'gift', false]]);
    const mine = (await student('ana').get(`/${id}`)).body.data.myResult;
    expect(mine).toMatchObject({ rewarded: true, rank: 2, rewardStatus: 'pending', canClaim: true });

    // Claims: gifts only, once, with a valid address.
    expect((await student('ana').post(`/${id}/reward/claim`, { ...claim, postalCode: '!' })).status).toBe(422);
    const claimed = await student('ana').post(`/${id}/reward/claim`, claim);
    expect([claimed.status, claimed.body.data.rewardStatus, claimed.body.data.canClaim]).toEqual([200, 'claimed', false]);
    expect((await student('ana').post(`/${id}/reward/claim`, claim)).body.code).toBe('REWARD_NOT_CLAIMABLE');
    expect((await student('ben').post(`/${id}/reward/claim`, claim)).body.message).toMatch(/XP rewards/);
    expect((await student('cid').post(`/${id}/reward/claim`, claim)).status).toBe(404);
  });

  it('finalize leaves XP rewards pending; the student claims them in Competition Prizes, credited once', async () => {
    {
      const id = await competition('Claim mode tip', { live: true });
      expect((await student('dan').submit(id, 'My tip', image)).status).toBe(201);
      expect((await admin.post(`/tip_competitions/${id}/rewards/close`)).status).toBe(201);
      const subs = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data.submissions;
      const sub = subs.find((s: any) => s.accountId === accountIds.dan).id;
      expect((await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: sub, prizeType: 'xp', xpAmount: 30 })).status).toBe(201);
      const xp0 = (await q<{ total_xp: number }>(`SELECT total_xp FROM accounts WHERE id = ${accountIds.dan}`))[0].total_xp;
      const fin = await admin.post(`/tip_competitions/${id}/rewards/finalize`, { expectedRewards: 1 });
      expect([fin.status, fin.body.result]).toEqual([201, { credited: 0, xp: 0, gifts: 0, waitingForClaim: 1 }]);
      const history = () => q(`SELECT ap.xp, ap.metadata FROM bx_block_educational_gamification_accounts_event_points ap
         JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id WHERE ap.account_id = ${accountIds.dan} AND e.key = 'tip_reward_xp'`);
      expect(await history()).toEqual([]);
      const [row] = await q(`SELECT id, status FROM tip_competition_reward_allocations WHERE tip_competition_id = ${id}`);
      expect(row.status).toBe(0);

      const mine = (await student('dan').get(`/${id}`)).body.data.myResult;
      expect(mine).toMatchObject({ rewarded: true, prizeId: `tip-${row.id}`, rewardStatus: 'pending', canClaim: true, prize: { type: 'xp', xp: 30 } });
      const claim = { fullName: 'Dan Pop', email: 'dan@tedix.test', phone: '+40712345678', addressLine1: 'Str. Mare 1', city: 'Cluj', country: 'Romania', postalCode: '400001' };
      expect((await student('dan').post(`/${id}/reward/claim`, claim)).body.message).toMatch(/competition-prizes/);
      const taps = await Promise.all([1, 2].map(() => http().post(`/api/v1/me/competition-prizes/${mine.prizeId}/claim`).set('Authorization', `Bearer ${tokens.dan}`).send({})));
      expect(taps.map((t) => t.status).sort()).toEqual([200, 409]);
      expect((await q<{ total_xp: number }>(`SELECT total_xp FROM accounts WHERE id = ${accountIds.dan}`))[0].total_xp).toBe(xp0 + 30);
      expect(await history()).toEqual([{ xp: 30, metadata: { tip_competition_id: Number(id), source_type: 'TipCompetitionRewardAllocation', source_id: Number(row.id), base_xp: 30 } }]);
      expect((await student('dan').get(`/${id}`)).body.data.myResult).toMatchObject({ rewardStatus: 'credited', canClaim: false });
    }
  });

  it('End now racing an upload: an entry is either saved before the end or refused with nothing left behind', async () => {
    const id = await competition('Race', { live: true });
    const [entry, end] = await Promise.all([student('dan').submit(id, 'Just in time', image), admin.post(`/tip_competitions/${id}/rewards/close`)]);
    expect(end.status).toBe(201);
    expect([201, 409]).toContain(entry.status);
    const rows = await q<{ ok: boolean }>(`SELECT s.created_at <= c.end_date AS ok FROM tip_submissions s JOIN tip_competitions c ON c.id = s.tip_competition_id WHERE c.id = ${id}`);
    expect(rows.length).toBe(entry.status === 201 ? 1 : 0);
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(await orphanBlobs()).toBe(0);
  });

  it('a competition past its end is closed when the admin opens it, and shown to students as in review', async () => {
    const id = await competition('Expired', { live: true });
    await x(`UPDATE tip_competitions SET end_date = (now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE id = ${id}`);
    expect((await student('ana').get(`/${id}`)).body.data.state).toBe('in_review');
    expect((await student('ana').submit(id, 'Late', image)).body.errors?.reason?.[0]).toBe('ended');
    const overview = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data;
    expect(overview.competition.stage).toBe('review');
    expect((await q<{ status: number }>(`SELECT status FROM tip_competitions WHERE id = ${id}`))[0].status).toBe(2);
  });
});
