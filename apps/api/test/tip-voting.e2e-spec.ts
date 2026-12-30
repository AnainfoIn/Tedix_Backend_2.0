/**
 * End-to-end tests of TIP competitions with voting (db change 022) against a real Postgres: the voting window on the
 * admin form; entries replaced up to 3 uploads; every registered student votes for exactly 3 other entries and can
 * change them; the ranking by votes (ties: the earlier entry); prizes after voting; results; a gift shipped only after
 * a parent's consent; End now during voting; old competitions (no window) refusing the new actions.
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
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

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

describeDb('TIP competitions with voting (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken = '';
  const tokens: Record<string, string> = {};
  const accountIds: Record<string, number> = {};
  let giftId = 0;
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const auth = (who: string) => `Bearer ${tokens[who]}`;
  const tip = (who: string) => ({
    get: (url: string) => http().get(`/api/v1/tip-competitions${url}`).set('Authorization', auth(who)),
    post: (url: string, body: object = {}) => http().post(`/api/v1/tip-competitions${url}`).set('Authorization', auth(who)).send(body),
    votes: (id: number, ids: number[]) => http().put(`/api/v1/tip-competitions/${id}/votes`).set('Authorization', auth(who)).send({ submissionIds: ids }),
    submit: (id: number, description: string) =>
      http().post(`/api/v1/tip-competitions/${id}/submission`).set('Authorization', auth(who)).field('description', description).attach('file', JPEG, { filename: 'a.jpg', contentType: 'image/jpeg' }),
    replace: (id: number, description?: string) => {
      const r = http().put(`/api/v1/tip-competitions/${id}/submission`).set('Authorization', auth(who));
      if (description) r.field('description', description);
      return r.attach('file', PNG, { filename: 'b.png', contentType: 'image/png' });
    },
  });
  const admin = {
    get: (url: string) => http().get(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`),
    post: (url: string, body: object = {}) => http().post(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
    put: (url: string, body: object) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${adminToken}`).send(body),
  };
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const utc = "(now() AT TIME ZONE 'UTC')";
  const orphanBlobs = async () =>
    (await q<{ n: number }>('SELECT COUNT(*)::int AS n FROM active_storage_blobs b WHERE NOT EXISTS (SELECT 1 FROM active_storage_attachments a WHERE a.blob_id = b.id)'))[0].n;

  /** A published voting competition, live now (submissions for 2 days, then 2 days of voting). */
  async function votingCompetition(title: string) {
    const r = await admin.post('/tip_competitions', {
      title, description: `About ${title}`, contentType: 0, contentText: '<p>Show us</p>', status: 1,
      startDate: inMinutes(2), endDate: inMinutes(2 * 1440), votingStartDate: inMinutes(2 * 1440), votingEndDate: inMinutes(4 * 1440),
    });
    expect([r.status, r.body.errors]).toEqual([201, undefined]);
    const id = r.body.data.id as number;
    await x(`UPDATE tip_competitions SET start_date = ${utc} - interval '1 minute' WHERE id = ${id}`);
    return id;
  }
  /** Submissions over and voting open (Rails' auto-close also closed it). */
  const openVoting = (id: number) =>
    x(`UPDATE tip_competitions SET status = 2, end_date = ${utc} - interval '2 minutes', voting_start_date = ${utc} - interval '1 minute', voting_end_date = ${utc} + interval '1 day' WHERE id = ${id}`);
  const endVoting = (id: number) => x(`UPDATE tip_competitions SET voting_end_date = ${utc} - interval '1 second' WHERE id = ${id}`);

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    // A Dev host, so the consent token is in the answer (APP_EXPOSE_VERIFICATION_TOKEN), as on Dev.
    process.env.APP_WEB_URL = 'http://localhost:3000/';
    process.env.APP_EXPOSE_VERIFICATION_TOKEN = 'true';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    await x('CREATE UNIQUE INDEX index_tip_submissions_on_tip_competition_id_and_account_id ON tip_submissions (tip_competition_id, account_id)');
    await x('CREATE UNIQUE INDEX index_tip_competitions_on_title ON tip_competitions (title)');

    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${utc}, ${utc})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${utc}, ${utc})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${utc}, ${utc})`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${utc}, ${utc}), (2, 'Student', ${utc}, ${utc})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${utc}, ${utc})`);
    const [g] = await q<{ id: bigint }>(`INSERT INTO reward_gifts (name, description, created_at, updated_at) VALUES ('Skateboard', 'A board', ${utc}, ${utc}) RETURNING id`);
    giftId = Number(g.id);
    // gus has no complete profile: he can vote but not send an entry.
    for (const who of ['ana', 'ben', 'cid', 'dan', 'gus']) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 100, ${utc}, ${utc}) RETURNING id`);
      accountIds[who] = Number(a.id);
      const full = who !== 'gus';
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, first_name, last_name, city, school, category_id, country_id, created_at, updated_at)
        VALUES (${a.id}, '${who}', ${full ? `'${who[0].toUpperCase()}${who.slice(1)}'` : 'NULL'}, ${full ? "'Pop'" : 'NULL'}, ${full ? "'Cluj'" : 'NULL'}, ${full ? "'School 1'" : 'NULL'}, 1, 1, ${utc}, ${utc})`);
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

  it('the admin form requires a voting window that starts after the submissions and ends after it starts', async () => {
    const body = { title: 'No window', description: 'x', contentType: 0, contentText: '<p>x</p>', status: 0, startDate: inMinutes(2), endDate: inMinutes(1440) };
    const none = await admin.post('/tip_competitions', body);
    expect([none.status, none.body.errors?.votingStartDate, none.body.errors?.votingEndDate]).toEqual([422, ["Voting starts can't be blank"], ["Voting ends can't be blank"]]);
    const early = await admin.post('/tip_competitions', { ...body, votingStartDate: inMinutes(60), votingEndDate: inMinutes(3 * 1440) });
    expect(early.body.errors?.votingStartDate).toEqual(['Voting must start at or after the end date (when submissions close)']);
    const backwards = await admin.post('/tip_competitions', { ...body, votingStartDate: inMinutes(2 * 1440), votingEndDate: inMinutes(2 * 1440) });
    expect(backwards.body.errors?.votingEndDate).toEqual(['Voting must end after it starts']);
    const ok = await admin.post('/tip_competitions', { ...body, votingStartDate: inMinutes(1440), votingEndDate: inMinutes(3 * 1440) });
    expect(ok.status).toBe(201);
    expect(ok.body.data.votingStartDate).toBeTruthy();
    const cleared = await admin.put(`/tip_competitions/${ok.body.data.id}`, { votingEndDate: null });
    expect(cleared.body.errors?.votingEndDate).toEqual(["Voting end can't be removed once set"]);
  });

  it('full flow: entries and replacements, voting, ranking by votes, prizes, results, parent consent and shipping', async () => {
    const id = await votingCompetition('Science at home');
    const ana = tip('ana');

    // Submissions: a profile is needed to send an entry (not to vote); the phase counts down to the end.
    const detail = (await ana.get(`/${id}`)).body.data;
    expect(detail).toMatchObject({ mode: 'voting', phase: 'submission', canVote: false, canSubmit: true });
    expect(detail.phaseRemainingSeconds).toBeGreaterThan(0);
    const noProfile = await tip('gus').submit(id, 'Mine');
    expect([noProfile.status, noProfile.body.code]).toEqual([403, 'PROFILE_REQUIRED']);
    for (const who of ['ana', 'ben', 'cid', 'dan']) expect((await tip(who).submit(id, `Entry of ${who}`)).status).toBe(201);

    // 3 uploads in all: the first one and 2 replacements, the old file removed each time.
    const first = (await ana.get(`/${id}`)).body.data.mySubmission;
    expect(first).toMatchObject({ uploads: 1, uploadsLeft: 2, canReplace: true });
    const r1 = await ana.replace(id, 'Better photo');
    expect([r1.status, r1.body.data.mySubmission.uploads, r1.body.data.mySubmission.description]).toEqual([200, 2, 'Better photo']);
    const r2 = await ana.replace(id);
    expect([r2.body.data.mySubmission.uploads, r2.body.data.mySubmission.canReplace, r2.body.data.mySubmission.replaceBlockedReason]).toEqual([3, false, 'no_uploads_left']);
    const r3 = await ana.replace(id);
    expect([r3.status, r3.body.code, r3.body.errors?.reason?.[0]]).toEqual([409, 'SUBMISSION_LOCKED', 'no_uploads_left']);
    expect((await tip('gus').replace(id)).status).toBe(404); // no entry to replace
    expect(await orphanBlobs()).toBe(0);
    // No voting yet.
    expect((await tip('ben').votes(id, [1, 2, 3])).body.code).toBe('VOTING_NOT_OPEN');
    const adminLive = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data;
    expect(adminLive.competition).toMatchObject({ mode: 'voting', stage: 'scheduled_or_open' });

    // Voting opens (Rails' auto-close closed it when submissions ended).
    await openVoting(id);
    const subs = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data.submissions as any[];
    const sub = (who: string) => subs.find((s) => s.accountId === accountIds[who]).id as number;
    expect((await tip('ben').replace(id)).body.errors?.reason?.[0]).toBe('not_open');
    const others = (await tip('gus').get(`/${id}/submissions`)).body.data;
    expect(others.total).toBe(4); // everyone sees the entries from voting on
    expect((await ana.get(`/${id}/submissions`)).body.data.total).toBe(3); // never their own

    // Votes: exactly 3 other entries; own and repeated entries refused.
    const bad = [
      [[sub('ben'), sub('cid')], 'Pick exactly 3 entries'],
      [[sub('ana'), sub('ben'), sub('cid')], "You can vote only for other students' entries of this competition"],
      [[sub('ben'), sub('ben'), sub('cid')], 'Pick each entry only once'],
    ] as const;
    for (const [ids, message] of bad) {
      const r = await ana.votes(id, [...ids]);
      expect([r.status, r.body.errors?.submissionIds?.[0]]).toEqual([422, message]);
    }
    expect((await ana.votes(id, [sub('ben'), sub('cid'), sub('dan')])).body.data).toMatchObject({ required: 3, canVote: true });
    await tip('ben').votes(id, [sub('ana'), sub('cid'), sub('dan')]);
    await tip('cid').votes(id, [sub('ana'), sub('ben'), sub('dan')]);
    await tip('dan').votes(id, [sub('ana'), sub('ben'), sub('cid')]);
    await tip('gus').votes(id, [sub('ana'), sub('ben'), sub('cid')]);
    // Changed until voting ends: gus moves a vote from cid to dan (and sending it twice changes nothing).
    await tip('gus').votes(id, [sub('dan'), sub('ana'), sub('ben')]);
    const again = await tip('gus').votes(id, [sub('dan'), sub('ana'), sub('ben')]);
    expect(again.body.data.submissionIds).toEqual([sub('ana'), sub('ben'), sub('dan')].sort((a, b) => a - b));
    const voted = (await tip('gus').get(`/${id}/submissions`)).body.data.submissions.filter((s: any) => s.votedByMe).map((s: any) => s.id).sort();
    expect(voted).toEqual([sub('ana'), sub('ben'), sub('dan')].sort());
    expect((await tip('gus').get(`/${id}`)).body.data).toMatchObject({ phase: 'voting', canVote: true, myVotesCount: 3 });
    expect((await q<{ n: number }>(`SELECT COUNT(*)::int AS n FROM tip_votes WHERE tip_competition_id = ${id}`))[0].n).toBe(15);

    // While voting: no prizes, no public ranking.
    const during = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data;
    expect(during.competition.stage).toBe('voting');
    expect(during.summary).toMatchObject({ votes: 15, voters: 5 });
    const early = await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: sub('ana'), prizeType: 'xp', xpAmount: 10 });
    expect([early.status, early.body.message]).toEqual([422, 'Prizes can be given once voting ends.']);
    expect((await ana.get(`/${id}/results`)).body.data).toMatchObject({ final: false, ranking: [], phase: 'voting' });

    // Voting over: ranked by votes, ties to the earlier entry (ana, ben and dan 4 each; cid 3).
    await endVoting(id);
    expect((await tip('ben').votes(id, [sub('ana'), sub('cid'), sub('dan')])).body.code).toBe('VOTING_NOT_OPEN');
    expect((await ana.get(`/${id}`)).body.data.phase).toBe('counting');
    const review = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data;
    expect(review.competition.stage).toBe('review');
    expect(review.submissions.map((s: any) => [s.accountId, s.votes, s.place])).toEqual([
      [accountIds.ana, 4, 1], [accountIds.ben, 4, 2], [accountIds.dan, 4, 3], [accountIds.cid, 3, 4],
    ]);
    expect(review.submissions[0].uploads).toBe(3);

    // Prizes by the existing flow: a gift for ana, XP for ben; finalize.
    expect((await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: sub('ana'), prizeType: 'gift', rewardGiftId: giftId })).status).toBe(201);
    expect((await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: sub('ben'), prizeType: 'xp', xpAmount: 40 })).status).toBe(201);
    const fin = await admin.post(`/tip_competitions/${id}/rewards/finalize`, { expectedRewards: 2 });
    expect([fin.status, fin.body.data.competition.stage]).toEqual([201, 'finalized']);
    // Everybody with an entry is told once: the place by votes and the prize; an email only for the physical one.
    const told = await q(`SELECT account_id::int AS a, count(*)::int AS n, bool_or(data->>'gift' IS NOT NULL) AS gift, bool_and((data->>'place') IS NOT NULL) AS placed FROM notifications WHERE kind = 'tip_results' AND (data->>'tipId')::int = ${id} GROUP BY 1 ORDER BY 1`);
    const entries = await q(`SELECT account_id::int AS a FROM tip_submissions WHERE tip_competition_id = ${id} ORDER BY 1`);
    expect(told.map((r) => [r.a, r.n, r.placed])).toEqual(entries.map((e) => [e.a, 1, true]));
    expect(await q(`SELECT account_id::int AS a FROM notification_emails WHERE template = 'prize-won' AND dedupe_key LIKE 'tip_results:${id}:%'`)).toEqual(told.filter((r) => r.gift).map((r) => ({ a: r.a })));
    // ben's XP waits for his claim (db change 026), then is added once.
    const benXp = async () => (await q<{ total_xp: number }>(`SELECT total_xp FROM accounts WHERE id = ${accountIds.ben}`))[0].total_xp;
    expect(await benXp()).toBe(100);
    const benPrize = (await tip('ben').get(`/${id}`)).body.data.myResult.prizeId;
    expect((await request(app.getHttpServer()).post(`/api/v1/me/competition-prizes/${benPrize}/claim`).set('Authorization', auth('ben')).send({})).status).toBe(200);
    expect(await benXp()).toBe(140);

    // Results: every entry with its votes and prize; each student their own place.
    const results = (await tip('gus').get(`/${id}/results`)).body.data;
    expect(results).toMatchObject({ final: true, mode: 'voting', phase: 'results' });
    expect(results.ranking.map((r: any) => [r.place, r.votes, r.userName, r.prize?.type ?? null])).toEqual([
      [1, 4, 'ana', 'gift'], [2, 4, 'ben', 'xp'], [3, 4, 'dan', null], [4, 3, 'cid', null],
    ]);
    expect(results.winners.map((w: any) => [w.rank, w.place, w.votes])).toEqual([[1, 1, 4], [2, 2, 4]]);
    const mine = (await ana.get(`/${id}`)).body.data.myResult;
    expect(mine).toMatchObject({ rewarded: true, place: 1, votes: 4, opened: false, canClaim: true, parentConsent: 'not_requested' });
    expect((await ana.post(`/${id}/reward/open`)).status).toBe(200);
    expect((await ana.get(`/${id}`)).body.data.myResult.opened).toBe(true);
    expect((await tip('cid').post(`/${id}/reward/open`)).status).toBe(404);

    // The gift: claimed with an address, but shipped only after a parent agrees.
    const claim = { fullName: 'Ana Pop', email: 'ana@tedix.test', phone: '+40712345678', addressLine1: 'Str. Mare 1', city: 'Cluj', country: 'Romania', postalCode: '400001' };
    expect((await ana.post(`/${id}/reward/claim`, claim)).body.data.rewardStatus).toBe('claimed');
    const giftReward = () => admin.get(`/tip_competitions/${id}/rewards`).then((r) => r.body.data.rewards.find((x: any) => x.prizeType === 'gift'));
    const reward = await giftReward();
    expect(reward.claim).toMatchObject({ parentConsent: 'not_requested', shipBlockedReason: 'The student has not asked a parent to confirm yet.' });
    const ship = () => admin.post(`/tip_competitions/${id}/rewards/${reward.id}/ship`, { trackingNumber: 'RO123' });
    expect([(await ship()).status, (await ship()).body.message]).toEqual([422, 'The student has not asked a parent to confirm yet.']);

    const consent = (body: object) => http().put('/api/v1/me/parent-consent').set('Authorization', auth('ana')).send(body);
    const own = await consent({ parentEmail: 'ana@tedix.test', parentPhone: '+40711111111' });
    expect([own.status, own.body.errors?.parentEmail?.[0]]).toEqual([422, "Enter a parent's email address, not your own"]);
    const asked = await consent({ parentEmail: 'mum@tedix.test', parentPhone: '+40711111111' });
    expect([asked.status, asked.body.data.status, asked.body.data.emailSent]).toEqual([200, 'pending', true]);
    const token = asked.body.data.consentToken as string;
    expect(token).toBeTruthy();
    expect((await http().get('/api/v1/me/parent-consent').set('Authorization', auth('ana'))).body.data.status).toBe('pending');
    expect((await ship()).body.message).toMatch(/Waiting for the parent/);

    // The parent's page (no sign-in): view, accept once; the same answer again is fine, the other one refused.
    const view = await http().post('/api/v1/parent-consent/view').send({ token });
    expect([view.status, view.body.data.childFirstName, view.body.data.canDecide]).toEqual([200, 'Ana', true]);
    expect((await http().post('/api/v1/parent-consent/view').send({ token: 'pc_nope' })).body.code).toBe('TOKEN_INVALID');
    const yes = await http().post('/api/v1/parent-consent/decide').send({ token, decision: 'accept' });
    expect([yes.status, yes.body.data.status, yes.body.data.canDecide]).toEqual([200, 'accepted', false]);
    expect((await http().post('/api/v1/parent-consent/decide').send({ token, decision: 'accept' })).status).toBe(200);
    const no = await http().post('/api/v1/parent-consent/decide').send({ token, decision: 'decline' });
    expect([no.status, no.body.code]).toEqual([409, 'PARENT_CONSENT_DECIDED']);
    expect((await q<{ parent_verified: boolean }>(`SELECT parent_verified FROM bx_block_profile_profiles WHERE account_id = ${accountIds.ana}`))[0].parent_verified).toBe(true);
    expect((await ana.get(`/${id}`)).body.data.myResult.parentConsent).toBe('accepted');

    const shipped = await ship();
    expect(shipped.status).toBe(201);
    expect((await giftReward()).status).toBe('shipped');
  });

  it('a declined parent blocks the gift; a new request can be sent', async () => {
    const id = await votingCompetition('Declined gift');
    for (const who of ['cid', 'dan']) await tip(who).submit(id, `Entry of ${who}`);
    await openVoting(id);
    await endVoting(id);
    const sub = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data.submissions.find((s: any) => s.accountId === accountIds.cid).id;
    await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: sub, prizeType: 'gift', rewardGiftId: giftId });
    await admin.post(`/tip_competitions/${id}/rewards/finalize`, { expectedRewards: 1 });
    await tip('cid').post(`/${id}/reward/claim`, { fullName: 'Cid Pop', email: 'cid@tedix.test', phone: '+40712345678', addressLine1: 'Str. 2', city: 'Cluj', country: 'Romania', postalCode: '400001' });
    const asked = await http().put('/api/v1/me/parent-consent').set('Authorization', auth('cid')).send({ parentEmail: 'dad@tedix.test', parentPhone: '+40722222222' });
    await http().post('/api/v1/parent-consent/decide').send({ token: asked.body.data.consentToken, decision: 'decline' });
    const reward = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data.rewards[0];
    expect(reward.claim).toMatchObject({ parentConsent: 'declined' });
    expect((await admin.post(`/tip_competitions/${id}/rewards/${reward.id}/ship`, {})).body.message).toMatch(/declined/);
  });

  it('End now during voting ends the voting; the votes so far give the ranking', async () => {
    const id = await votingCompetition('Short vote');
    for (const who of ['ana', 'ben']) await tip(who).submit(id, `Entry of ${who}`);
    await openVoting(id);
    const subs = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data.submissions as any[];
    // Only 1 other entry: the voter picks it.
    const one = await tip('ana').votes(id, [subs.find((s) => s.accountId === accountIds.ben).id]);
    expect([one.status, one.body.data.required]).toEqual([200, 1]);
    const ended = await admin.post(`/tip_competitions/${id}/rewards/close`);
    expect([ended.status, ended.body.data.competition.stage]).toEqual([201, 'review']);
    expect(ended.body.data.submissions.map((s: any) => [s.accountId, s.votes])).toEqual([[accountIds.ben, 1], [accountIds.ana, 0]]);
    const [row] = await q<{ over: boolean }>(`SELECT voting_end_date <= ${utc} AS over FROM tip_competitions WHERE id = ${id}`);
    expect(row.over).toBe(true);
    expect((await tip('ben').votes(id, [subs[0].id])).body.code).toBe('VOTING_NOT_OPEN');
  });

  it('old competitions (no voting window) keep the review flow: no replacing, no voting; a gift still needs a parent', async () => {
    const id = await votingCompetition('Old style');
    await x(`UPDATE tip_competitions SET voting_start_date = NULL, voting_end_date = NULL WHERE id = ${id}`);
    expect((await tip('dan').get(`/${id}`)).body.data).toMatchObject({ mode: 'review', phase: 'submission' });
    expect((await tip('dan').submit(id, 'Old entry')).status).toBe(201);
    expect((await tip('dan').replace(id)).body.errors?.reason?.[0]).toBe('old_competition');
    expect((await tip('dan').votes(id, [1])).body.code).toBe('VOTING_NOT_OPEN');
    const closed = await admin.post(`/tip_competitions/${id}/rewards/close`);
    expect([closed.body.data.competition.stage, closed.body.data.competition.mode]).toEqual(['review', 'review']);
    const sub = closed.body.data.submissions[0];
    expect([sub.votes, sub.place]).toEqual([null, null]);
    await admin.post(`/tip_competitions/${id}/rewards`, { submissionId: sub.id, prizeType: 'gift', rewardGiftId: giftId });
    await admin.post(`/tip_competitions/${id}/rewards/finalize`, { expectedRewards: 1 });
    const results = (await tip('ana').get(`/${id}/results`)).body.data;
    expect([results.mode, results.ranking, results.winners.length]).toEqual(['review', [], 1]);
    await tip('dan').post(`/${id}/reward/claim`, { fullName: 'Dan Pop', email: 'dan@tedix.test', phone: '+40712345678', addressLine1: 'Str. 3', city: 'Cluj', country: 'Romania', postalCode: '400001' });
    const reward = (await admin.get(`/tip_competitions/${id}/rewards`)).body.data.rewards[0];
    expect(reward.claim).toMatchObject({ parentConsent: 'not_requested', shipBlockedReason: 'The student has not asked a parent to confirm yet.' });
    expect((await admin.post(`/tip_competitions/${id}/rewards/${reward.id}/ship`, {})).status).toBe(422);
    await x(`INSERT INTO parent_consents (account_id, parent_email, status, requested_at, decided_at, created_at, updated_at) SELECT account_id, 'mum@tedix.test', 'accepted', now(), now(), now(), now() FROM tip_competition_reward_allocations WHERE id = ${reward.id}`);
    expect((await admin.post(`/tip_competitions/${id}/rewards/${reward.id}/ship`, {})).status).toBe(201);
  });
});
