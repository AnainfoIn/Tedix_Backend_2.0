/**
 * End-to-end tests of notifications (db change 038) against a real Postgres: what students get and when, no duplicates, the Notifications
 * switch, who gets nothing, emails with their retries, the work that waits for admins, announcements with their delivery, and that nothing
 * changes before 038. T1 to T35 are the scenarios of the agreed plan; those about paid Premium are in notifications-premium.e2e-spec.ts.
 * Needs TEST_DATABASE_URL pointing at a throwaway database: its tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AlertsService } from '../src/admin/alerts/alerts.service';
import { AppModule } from '../src/app.module';
import { ymAt, ymIndex, ymOf } from '../src/app-api/achievements/monthly-achievements.rules';
import { CampaignResultsService } from '../src/app-api/campaign-arena/campaign-results.service';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { ShadowRewardService } from '../src/app-api/rewards/shadow-reward.service';
import { XpService } from '../src/app-api/xp/xp.service';
import { MailService } from '../src/mail/mail.service';
import { AnnouncementSenderService } from '../src/notifications/announcement-sender.service';
import { MAX_ATTEMPTS, NotificationEmailsService } from '../src/notifications/notification-emails.service';
import { NotificationScheduleService } from '../src/notifications/notification-schedule.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { setupApp } from '../src/setup-app';
import { statements } from './support/sql';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const CHANGES = join(__dirname, '..', '..', '..', 'db', 'changes');
const CHANGE = '038-notifications';
/** bcrypt of "secret123" */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';
const now = "(now() AT TIME ZONE 'UTC')";
const ago = (time: string) => `${now} - interval '${time}'`;
const ahead = (time: string) => `${now} + interval '${time}'`;
const ADDRESS = { fullName: 'Maria Pop', email: 'parent@example.com', phone: '+40722123456', addressLine1: 'Str. 1', city: 'Cluj-Napoca', country: 'Romania', postalCode: '400114' };

describeDb('Notifications (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mail: MailService;
  let schedule: NotificationScheduleService;
  let emails: NotificationEmailsService;
  let sender: AnnouncementSenderService;
  let alerts: AlertsService;
  /** What the mail server took, and what it answers now. */
  const inbox: Array<{ to: string; subject: string; text: string }> = [];
  let refuse: ((to: string) => object | null) | null = null;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const idOf = async (sql: string) => Number((await q(`${sql} RETURNING id`))[0].id);
  const http = () => request(app.getHttpServer());
  const api = (who: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
    put: (url: string, body: object) => http().put(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
    patch: (url: string, body: object) => http().patch(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });
  const admin = (who = 'admin') => ({
    get: (url: string) => http().get(`/admin/api${url}`).set('Authorization', `Bearer ${tokens[who]}`),
    post: (url: string, body: object = {}) => http().post(`/admin/api${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
    put: (url: string, body: object) => http().put(`/admin/api${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body),
    del: (url: string) => http().delete(`/admin/api${url}`).set('Authorization', `Bearer ${tokens[who]}`),
  });
  const run = (file: string) => prisma.$transaction(statements(readFileSync(join(CHANGES, CHANGE, file), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));

  interface Student { xp?: number; grade?: number; country?: number; city?: string; school?: string; premium?: boolean; off?: boolean; account?: string; role?: number }
  /** A new account with its profile, signed in on the first call of the API. */
  async function student(who: string, o: Student = {}) {
    ids[who] = await idOf(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, payment_premium, created_at, updated_at)
      VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', ${o.role ?? 2}, 1, 0, ${o.xp ?? 0}, ${!!o.premium}, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, city, school, grade, daily_notification, created_at, updated_at)
      VALUES (${ids[who]}, '${who}', ${o.grade ?? 1}, ${o.country ?? 1}, ${o.city ? `'${o.city}'` : 'NULL'}, ${o.school ? `'${o.school}'` : 'NULL'}, '${(o.grade ?? 1) + 5}', ${o.off ? 'false' : 'NULL'}, ${now}, ${now})`);
    const r = await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
    tokens[who] = r.body.data.accessToken;
    if (o.account) await x(`UPDATE accounts SET ${o.account} WHERE id = ${ids[who]}`);
    return ids[who];
  }
  const rows = (who: string, kind?: string) => q(`SELECT id::int, kind, headings AS title, contents AS body, data FROM notifications WHERE account_id = ${ids[who]} AND kind IS NOT NULL ${kind ? `AND kind = '${kind}'` : ''} ORDER BY id`);
  const kinds = async (who: string) => (await rows(who)).map((r) => r.kind);
  const list = async (who: string) => (await api(who).get('/notifications?perPage=50')).body.data;
  const mails = (who: string) => inbox.filter((m) => m.to === (who.includes('@') ? who : `${who}@tedix.test`));
  /** The clock of the queue moves to the next try. */
  const nextTry = async () => {
    await x(`UPDATE notification_emails SET next_attempt_at = now() WHERE status = 'pending'`);
    await emails.work();
  };
  const campaign = (name: string, arena: 'periodic' | 'special', from: string, to: string, more = '', values = '') =>
    idOf(`INSERT INTO campaigns (name, arena_type, from_date, to_date, country_ids, grade_ids, lesson_selection_mode, status, results_version${more}, created_at, updated_at)
      VALUES ('${name}', '${arena}', ${from}, ${to}, '{1}', '{1}', 'manual', 1, 2${values}, ${now}, ${now})`);
  async function played(campaignId: number, who: string, right: number, attempt = 1) {
    const s = await idOf(`INSERT INTO arena_sessions (account_id, arena_type, campaign_id, status, started_at, completed_at, attempt_number, score_xp, score_seconds, total_questions, flow_version, created_at, updated_at)
      VALUES (${ids[who]}, 1, ${campaignId}, 1, ${now}, ${now}, ${attempt}, ${right * 10}, 60, ${right}, 2, ${now}, ${now})`);
    for (let i = 0; i < right; i++) await x(`INSERT INTO arena_attempts (arena_session_id, status, is_retry, retry_count, xp_earned, time_taken_in_seconds, created_at, updated_at) VALUES (${s}, 0, false, 0, 10, 3, ${now}, ${now})`);
  }
  /** A campaign that is over, its players from the best down, and prizes: the first gets the gift, the second the XP. */
  async function finished(name: string, players: string[], gift = 1, xpPrize = 1) {
    const id = await campaign(name, 'periodic', ago('9 days'), ago('1 minute'));
    if (gift) await x(`INSERT INTO campaign_rewards (campaign_id, reward_gift_id, reward_type, prize_type, winner_count, created_at, updated_at) VALUES (${id}, 1, 0, 0, ${gift}, ${now}, ${now})`);
    if (xpPrize) await x(`INSERT INTO campaign_rewards (campaign_id, reward_type, prize_type, winner_count, xp_amount, created_at, updated_at) VALUES (${id}, 1, 1, ${xpPrize}, 40, ${now}, ${now})`);
    for (const [i, who] of players.entries()) await played(id, who, 12 - i * 3);
    return id;
  }
  const prizeOf = async (who: string) => (await q(`SELECT id::int FROM campaign_reward_allocations WHERE account_id = ${ids[who]} ORDER BY id DESC LIMIT 1`))[0]?.id as number;
  /** The notification that told about a prize becomes older. */
  const daysLater = (who: string, days: number) => x(`UPDATE notifications SET created_at = created_at - interval '${days} days' WHERE account_id = ${ids[who]} AND kind IS NOT NULL`);
  const consent = async (who: string, status: 'pending' | 'accepted' | 'declined') => {
    const r = await api(who).put('/me/parent-consent', { parentEmail: `mum.${who}@example.com`, parentPhone: '+40722111222' });
    expect([who, r.status]).toEqual([who, 200]);
    const token = mails(`mum.${who}@example.com`).at(-1)!.text.match(/pc_[\w-]+/)![0];
    if (status !== 'pending') expect((await http().post('/api/v1/parent-consent/decide').send({ token, decision: status === 'accepted' ? 'accept' : 'decline' })).status).toBe(200);
  };
  const award = (who: string, key: string) => app.get(PrismaService).$transaction((tx) => app.get(XpService).award(tx, BigInt(ids[who]), key, {}, null));

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, ADMIN_JWT_SECRET: 'test-secret-test-secret-test-secret', APP_JWT_SECRET: 'app-test-secret-app-test-secret-app-test-secret', APP_WEB_URL: 'https://app.tedix.test/',
      MAIL_TRANSPORT: 'smtp', SMTP_ADDRESS: 'mail.tedix.test', STORAGE_SERVICE: 'memory',
    });
    delete process.env.MAIL_REDIRECT_ALL_TO;
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(CHANGES, '..', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    for (const [id, name] of [[1, 'Admin'], [2, 'Student'], [3, 'Editor'], [4, 'sub_admin'], [5, 'Teacher']]) await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (${id}, '${name}', ${now}, ${now})`);
    await x(`SELECT setval('roles_id_seq', 5)`).catch(() => undefined);
    for (const [who, role] of [['admin', 1], ['second', 1], ['viewer', 3], ['sub', 4]]) await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('${who}@tedix.test', '${HASH}', ${role}, ${now}, ${now})`);
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now}), (2, 'Hungary', 'HU', 'HUN', '36', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now}), (2, 'Grade 7', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'en', 'x', ${now}, ${now})`);
    await x(`INSERT INTO reward_gifts (id, name, description, created_at, updated_at) VALUES (1, 'Headphones', 'x', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES (0, 'test_up', 'up', 20, ${now}, ${now}), (0, 'test_down', 'down', -20, ${now}, ${now})`);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'Dreamy', 'c', 1, 1, 'days', true, ${now}, ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'C', 1, ${now}, ${now})`);
    for (let i = 1; i <= 6; i++) await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${i}, 1, 'S${i}', 't', 'c', ${now}, ${now})`);
    // Saved in the old Admin page, one of them "to be sent now", and a notification of the previous app.
    await x(`INSERT INTO unified_notifications (id, status, schedule_type, schedule_time, inapp, email, targeting_settings, created_at, updated_at) VALUES
      (1, 'scheduled', 'now', ${ago('1 day')}, true, true, '{"country": ["Romania"]}', ${now}, ${now}), (2, 'draft', 'recurring', NULL, true, false, '{}', ${now}, ${now})`);
    await x(`INSERT INTO admin_inapp_notifications (id, unified_notification_id, subject, created_at, updated_at) VALUES (1, 1, 'Old message', now(), now())`);
    await x(`SELECT setval('unified_notifications_id_seq', 2)`).catch(() => undefined);
    await x(`SELECT setval('admin_inapp_notifications_id_seq', 1)`).catch(() => undefined);
    for (const change of readdirSync(CHANGES).filter((d) => /^\d{3}-/.test(d) && d < CHANGE).sort()) {
      await prisma.$transaction(statements(readFileSync(join(CHANGES, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    app.get(RateLimiterService).hit = () => undefined;
    mail = app.get(MailService);
    mail.useTransport({
      sendMail: async (m) => {
        const error = refuse?.(String(m.to));
        if (error) throw Object.assign(new Error('refused'), error);
        inbox.push({ to: String(m.to), subject: String(m.subject), text: String(m.text) });
      },
    });
    schedule = app.get(NotificationScheduleService);
    emails = app.get(NotificationEmailsService);
    sender = app.get(AnnouncementSenderService);
    alerts = app.get(AlertsService);
    for (const who of ['admin', 'second', 'viewer', 'sub']) tokens[who] = (await http().post('/admin/api/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' })).body.data.token;
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });
  afterEach(() => { refuse = null; });

  // ------------------------------------------------------------------ before 038

  it('T35: before 038 the app and Admin work as today: an empty bell, emails sent at once, no queue', async () => {
    await student('early', { xp: 990 });
    expect(await list('early')).toEqual({ items: [], page: 1, perPage: 50, total: 0, hasMore: false, unread: 0 });
    expect((await api('early').get('/notifications/unread-count')).body.data).toEqual({ unread: 0 });
    expect((await api('early').post('/notifications/read-all')).body.data).toEqual({ unread: 0 });
    expect((await admin().get('/alerts')).body.data).toMatchObject({ ready: false, items: [], unread: 0 });
    expect((await admin().get('/notifications')).body).toMatchObject({ code: 'NEEDS_DB_CHANGE' });
    await award('early', 'test_up');
    await Promise.all([schedule.work(), emails.work(), sender.work(), alerts.scan()]);
    const changed = await api('early').post('/me/password', { currentPassword: 'secret123', password: 'Another1!x', passwordConfirmation: 'Another1!x' });
    expect([changed.status, mails('early').length]).toEqual([200, 1]);
    // Suspending sent nothing before, and still sends nothing.
    expect((await admin().post(`/app_users/${ids.early}/suspend`, { until: null })).status).toBe(200);
    expect(mails('early')).toHaveLength(1);
    expect(await q(`SELECT id FROM notifications`)).toEqual([]);
  });

  it('038: checks first, applies once, changes no row, and can be undone', async () => {
    const check = statements(readFileSync(join(CHANGES, CHANGE, 'check-before.sql'), 'utf8'));
    for (const r of await q(check[0])) expect(r).toMatchObject({ ready_not_applied_yet: true, can_alter_table: true, api_can_write: true, api_can_use_sequence: true });
    expect(await q(check[1])).toEqual([{ new_tables_not_there_yet: true, can_create: true }]);
    const old = 'SELECT id, status, schedule_type, targeting_settings, email FROM unified_notifications ORDER BY id';
    const before = await q(old);
    await run('up.sql');
    await expect(run('up.sql')).rejects.toThrow(/already applied/);
    const verify = () => q(statements(readFileSync(join(CHANGES, CHANGE, 'verify.sql'), 'utf8'))[0]);
    const [v] = await verify();
    expect([Number(v.new_columns), Number(v.new_tables), Number(v.unique_indexes), Number(v.rows_with_new_values), v.api_can_write]).toEqual([13, 4, 3, 0, true]);
    await run('down.sql');
    expect(await q(old)).toEqual(before);
    await run('up.sql');
    expect(await q(old)).toEqual(before);
  });

  it('T34: old saved messages are drafts and are never sent', async () => {
    await student('hears', { city: 'Cluj-Napoca' });
    for (let i = 0; i < 2; i++) await sender.work();
    expect(await kinds('hears')).toEqual([]);
    expect((await admin().get('/notifications')).body.data).toMatchObject([{ id: 2, status: 'draft', fromOldPage: true }, { id: 1, status: 'draft', fromOldPage: true, title: 'Old message' }]);
    expect((await admin().post('/notifications/1/send')).status).toBe(422);
  });

  // ------------------------------------------------------------------ Learning Premium, Shield

  it('T1, T2, T4: XP crosses 1,000: told once each way a month, and never with paid Premium', async () => {
    await student('xp', { xp: 990 });
    await student('paid', { xp: 990, premium: true });
    for (const who of ['xp', 'paid']) for (const key of ['test_up', 'test_down', 'test_up', 'test_down']) await award(who, key);
    expect(await kinds('xp')).toEqual(['learning_premium_on', 'learning_premium_off']);
    expect(await kinds('paid')).toEqual([]);
    expect(mails('xp')).toEqual([]);
  });

  it('the last Shadow of a Shield: told once', async () => {
    await student('shield');
    const unlock = (n: number) => app.get(PrismaService).$transaction((tx) => app.get(ShadowRewardService).unlockNext(tx, BigInt(ids.shield), { type: 'Test', id: n }));
    for (let i = 1; i <= 5; i++) await unlock(i);
    expect(await kinds('shield')).toEqual([]);
    for (let i = 6; i <= 8; i++) await unlock(i);
    expect(await rows('shield')).toMatchObject([{ kind: 'shield_complete', title: 'Dreamy is complete', data: { shieldId: 1 } }]);
  });

  // ------------------------------------------------------------------ something opens

  it('T12, T13: an arena that opens: only students it is for and who can enter it', async () => {
    await student('fits');
    await student('grade7', { grade: 2 });
    await student('used', { account: 'freemium_arena_attempts_count = 99' });
    await student('usedpaid', { premium: true, account: 'freemium_arena_attempts_count = 99' });
    await student('teach', { role: 5 });
    for (const [who, n, premium] of [['sp5', 5, true], ['sp4', 4, true], ['sp5free', 5, false]] as const) {
      await student(who, { premium });
      for (let i = 1; i <= n; i++) await x(`INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at) VALUES (${ids[who]}, ${i}, ${now}, false, ${now}, ${now})`);
    }
    // Notifications began before these opened; what opened long ago, not yet, or was over, is no news.
    await app.get(NotificationsService).since();
    await x(`UPDATE notification_settings SET started_at = now() - interval '30 days'`);
    (app.get(NotificationsService) as any).startedAt = undefined;
    const p = await campaign('Winter Arena', 'periodic', ago('5 minutes'), ahead('5 days'));
    const s = await campaign('Special Cup', 'special', ago('5 minutes'), ahead('5 days'));
    await campaign('Long open', 'periodic', ago('2 days'), ahead('9 days'));
    await campaign('Tomorrow', 'periodic', ahead('1 day'), ahead('9 days'));
    await campaign('Over', 'periodic', ago('2 hours'), ago('1 hour'));
    // Twice, and two servers at once.
    const other = new NotificationScheduleService(app.get(PrismaService), app.get(NotificationsService), { app: { webUrl: 'https://app.tedix.test' } } as never);
    await Promise.all([schedule.work(), other.work()]);
    await schedule.work();
    const got = async (who: string) => (await rows(who, 'arena_open')).map((r) => r.data.arenaId);
    expect(await got('fits')).toEqual([p]);
    expect(await got('usedpaid')).toEqual([p]);
    expect((await got('sp5')).sort()).toEqual([p, s].sort());
    expect(await got('sp4')).toEqual([p]);
    expect(await got('sp5free')).toEqual([p]);
    for (const who of ['grade7', 'used', 'teach', 'early']) expect([who, await got(who)]).toEqual([who, []]);
    expect((await list('fits')).items[0]).toMatchObject({ type: 'arena_open', title: 'Winter Arena is open', action: { label: 'Open arena', screen: 'periodic', params: { id: p } }, read: false });
  });

  it('T14: the last day: only who played and has attempts left', async () => {
    for (const who of ['some', 'all3', 'none']) await student(who);
    const id = await campaign('Ends tomorrow', 'periodic', ago('6 days'), ahead('20 hours'));
    const short = await campaign('One day only', 'periodic', ago('10 hours'), ahead('14 hours'));
    await played(id, 'some', 2);
    await played(short, 'none', 1);
    for (const n of [1, 2, 3]) await played(id, 'all3', 2, n);
    await schedule.work();
    await schedule.work();
    expect((await rows('some', 'arena_last_day')).map((r) => [r.title, r.body])).toEqual([['Last day in Ends tomorrow', 'You still have 2 attempts to improve your score.']]);
    for (const who of ['all3', 'none']) expect(await rows(who, 'arena_last_day')).toEqual([]);
  });

  it('a Weekly Challenge and a TIP competition that open, and the voting only with an entry of someone else', async () => {
    await student('week');
    await student('week7', { grade: 2 });
    const w = await idOf(`INSERT INTO weekly_challenges (title, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, country_id, status, week_start_date, week_end_date, created_at, updated_at)
      VALUES ('Fractions', 1, 1, 1, 1, 1, 1, 1, 1, ${ago('5 minutes')}, ${ahead('6 days')}, ${now}, ${now})`);
    const t = await idOf(`INSERT INTO tip_competitions (title, start_date, end_date, status, content_type, created_at, updated_at) VALUES ('Best study tip', ${ago('5 minutes')}, ${ahead('6 days')}, 1, 0, ${now}, ${now})`);
    const v = await idOf(`INSERT INTO tip_competitions (title, start_date, end_date, voting_start_date, voting_end_date, status, content_type, created_at, updated_at)
      VALUES ('Best drawing', ${ago('9 days')}, ${ago('6 minutes')}, ${ago('5 minutes')}, ${ahead('3 days')}, 1, 0, ${now}, ${now})`);
    await x(`INSERT INTO tip_submissions (tip_competition_id, account_id, submitted_at, created_at, updated_at) VALUES (${v}, ${ids.week}, ${now}, ${now}, ${now})`);
    await schedule.work();
    await schedule.work();
    const got = async (who: string) => (await rows(who)).filter((r) => ['weekly_open', 'tip_open', 'tip_voting_open'].includes(r.kind)).map((r) => r.data.challengeId ?? r.data.tipId);
    expect(await got('week')).toEqual([w, t]);
    expect(await got('week7')).toEqual([t, v]);
  });

  // ------------------------------------------------------------------ results and prizes

  it('T15, T16: arena results, built twice at once: one for everybody, an email only for a physical prize', async () => {
    for (const who of ['gina', 'xavi', 'lou']) await student(who);
    const id = await finished('Winter Cup', ['gina', 'xavi', 'lou']);
    const results = app.get(CampaignResultsService);
    await Promise.all([results.build(BigInt(id)), results.build(BigInt(id)), results.run()]);
    await results.run();
    const one = async (who: string) => { const r = await rows(who, 'arena_results'); expect([who, r.length]).toEqual([who, 1]); return r[0]; };
    expect(await one('gina')).toMatchObject({ title: 'You finished 1st in Winter Cup', body: 'Your prize: Headphones. Tell us where to send it.' });
    expect(await one('xavi')).toMatchObject({ title: 'You finished 2nd in Winter Cup', body: 'Your prize: 40 XP. Claim it in Tedix.' });
    expect((await one('lou')).body).toMatch(/^You are in the \w+ league\. See the full results\.$/);
    await emails.work();
    await emails.work();
    expect(mails('gina').map((m) => m.subject)).toHaveLength(1);
    expect(mails('gina')[0].text).toContain('Headphones');
    expect([mails('xavi'), mails('lou')]).toEqual([[], []]);
    expect((await list('gina')).items[0].action).toEqual({ label: 'Claim prize', screen: 'prize', params: { prizeId: `periodic-${await prizeOf('gina')}` } });
    expect((await list('lou')).items[0].action).toEqual({ label: 'See results', screen: 'periodic', params: { id } });
  });

  it('T17: claimed on day 6: no reminder and the button changes; not claimed: one after 7 days', async () => {
    expect((await api('xavi').post(`/me/competition-prizes/periodic-${await prizeOf('xavi')}/claim`)).status).toBe(200);
    expect((await list('xavi')).items[0].action.label).toBe('See prize');
    for (const who of ['gina', 'xavi']) await daysLater(who, 6);
    await schedule.work();
    expect(await rows('gina', 'prize_reminder')).toEqual([]);
    for (const who of ['gina', 'xavi']) await daysLater(who, 1);
    await schedule.work();
    await schedule.work();
    expect(await rows('xavi', 'prize_reminder')).toEqual([]);
    expect(await rows('gina', 'prize_reminder')).toMatchObject([{ title: 'Your prize is waiting', body: 'Tell us where to send your prize (Headphones).' }]);
    await emails.work();
    expect(mails('gina').map((m) => m.subject)).toHaveLength(2);
    // Never a second time, also days later.
    await daysLater('gina', 2);
    await schedule.work();
    expect(await rows('gina', 'prize_reminder')).toHaveLength(1);
  });

  it('T18: three prizes that wait are one reminder', async () => {
    await student('three');
    for (const name of ['Cup A', 'Cup B', 'Cup C']) await app.get(CampaignResultsService).build(BigInt(await finished(name, ['three'])));
    await emails.work();
    await daysLater('three', 7);
    await schedule.work();
    await schedule.work();
    expect(await rows('three', 'prize_reminder')).toMatchObject([{ title: '3 prizes are waiting' }]);
    expect((await list('three')).items[0].action).toEqual({ label: 'Claim prizes', screen: 'prize', params: {} });
    await emails.work();
    // Three results and one reminder.
    expect(mails('three')).toHaveLength(4);
  });

  it('T19, T20: claimed and no parent asked: a reminder; then the parent answers, or never does', async () => {
    for (const who of ['askme', 'yes', 'no', 'late']) {
      await student(who);
      await app.get(CampaignResultsService).build(BigInt(await finished(`Cup of ${who}`, [who])));
      expect((await api(who).post(`/me/competition-prizes/periodic-${await prizeOf(who)}/claim`, ADDRESS)).status).toBe(200);
    }
    await emails.work();
    await consent('yes', 'accepted');
    await consent('no', 'declined');
    await consent('late', 'pending');
    for (const who of ['askme', 'yes', 'no', 'late']) await daysLater(who, 7);
    await x(`UPDATE campaign_reward_allocations SET claimed_at = claimed_at - interval '7 days'`);
    await x(`UPDATE parent_consents SET token_expires_at = ${ago('1 minute')} WHERE account_id = ${ids.late}`);
    await schedule.work();
    await schedule.work();
    expect(await rows('askme', 'prize_reminder')).toMatchObject([{ title: 'Ask a parent to confirm your prize', body: 'We can send your prize (Headphones) only after a parent agrees.' }]);
    for (const who of ['yes', 'no', 'late']) expect([who, await rows(who, 'prize_reminder')]).toEqual([who, []]);
    expect(await rows('yes', 'parent_answered')).toMatchObject([{ title: 'Your parent said yes' }]);
    expect(await rows('no', 'parent_answered')).toMatchObject([{ title: 'Your parent said no' }]);
    expect(await rows('late', 'parent_link_expired')).toHaveLength(1);
    // Asked again, and again no answer: that is another one.
    await consent('late', 'pending');
    await x(`UPDATE parent_consents SET token_expires_at = ${ago('1 minute')}, requested_at = requested_at + interval '2 seconds' WHERE account_id = ${ids.late}`);
    await schedule.work();
    expect(await rows('late', 'parent_link_expired')).toHaveLength(2);
  });

  it('a physical prize is never sent without a yes of a parent: arena, TIP and monthly titles, and the old claim page', async () => {
    const arena = async (who: string) => { const id = await prizeOf(who); return { id, campaign: (await q(`SELECT campaign_id::int AS c FROM campaign_reward_allocations WHERE id = ${id}`))[0].c }; };
    for (const [who, why] of [['askme', /has not asked a parent/], ['no', /declined/i], ['late', /Waiting for the parent/]] as const) {
      const { id, campaign: c } = await arena(who);
      const r = await admin().post(`/campaigns/${c}/rewards/${id}/ship`, { trackingNumber: 'X' });
      expect([who, r.status, r.body.message]).toEqual([who, 422, expect.stringMatching(why)]);
      const old = await admin().put(`/campaign_reward_claims/${id}`, { status: 2 });
      expect([old.status, old.body.errors.status[0]]).toEqual([422, expect.stringMatching(/a parent must have agreed first/)]);
    }
    const last = ymOf(ymIndex(ymAt(new Date())) - 1);
    const t = await idOf(`INSERT INTO tip_competitions (title, start_date, end_date, status, content_type, rewards_finalized, created_at, updated_at) VALUES ('Old tips', ${ago('9 days')}, ${ago('3 days')}, 2, 0, true, ${now}, ${now})`);
    const prize = async (who: string) => ({
      monthly: await idOf(`INSERT INTO monthly_reward_allocations (account_id, month, year, metric_type, prize_type, reward_gift_id, reward_gift_name, rank, metric_value, status, claimed_at, created_at, updated_at)
        VALUES (${ids[who]}, ${last.month}, ${last.year}, 3, 0, 1, 'Headphones', 1, 1, 1, ${now}, ${now}, ${now})`),
      tip: await idOf(`INSERT INTO tip_competition_reward_allocations (tip_competition_id, tip_submission_id, account_id, prize_type, reward_gift_id, reward_gift_name, rank, status, claimed_at, created_at, updated_at)
        VALUES (${t}, 1, ${ids[who]}, 0, 1, 'Headphones', 1, 1, ${now}, ${now}, ${now})`),
    });
    const [without, withYes] = [await prize('askme'), await prize('yes')];
    expect((await admin().post(`/monthly_reward_winners/${without.monthly}/ship`)).status).toBe(422);
    expect((await admin().post(`/tip_competitions/${t}/rewards/${without.tip}/ship`)).status).toBe(422);
    expect((await admin().post(`/monthly_reward_winners/${withYes.monthly}/ship`)).status).toBeLessThan(300);
    expect((await admin().post(`/tip_competitions/${t}/rewards/${withYes.tip}/ship`)).status).toBeLessThan(300);
    expect(await rows('askme', 'prize_shipped')).toEqual([]);
    expect((await rows('yes', 'prize_shipped')).map((r) => r.data.prizes)).toEqual([[`monthly-${withYes.monthly}`], [`tip-${withYes.tip}`]]);
  });

  it('T21: a double click on Ship: one notification and one email, to the address of the delivery', async () => {
    const id = await prizeOf('yes');
    const [{ c }] = await q(`SELECT campaign_id::int AS c FROM campaign_reward_allocations WHERE id = ${id}`);
    await emails.work();
    const [sent, had] = [mails('parent@example.com').length, (await rows('yes', 'prize_shipped')).length];
    const answers = await Promise.all([1, 2].map(() => admin().post(`/campaigns/${c}/rewards/${id}/ship`, { trackingNumber: 'RO123' })));
    expect(answers.filter((r) => r.status < 300)).toHaveLength(1);
    await Promise.all([emails.work(), emails.work()]);
    const shipped = await rows('yes', 'prize_shipped');
    expect(shipped).toHaveLength(had + 1);
    expect(shipped.at(-1)).toMatchObject({ body: 'Headphones. Tracking number: RO123' });
    expect(mails('parent@example.com')).toHaveLength(sent + 1);
    expect(mails('parent@example.com').at(-1)!.text).toContain('RO123');
    expect((await admin().post(`/campaigns/${c}/rewards/${id}/deliver`)).status).toBeLessThan(300);
    expect(await rows('yes', 'prize_delivered')).toHaveLength(1);
  });

  // ------------------------------------------------------------------ who gets nothing, the bell

  it('T22: with the switch off no competitions, reminders and news; results, prizes and service messages arrive', async () => {
    await student('quiet');
    expect((await api('quiet').patch('/me', { notificationsAllowed: false })).status).toBe(200);
    await student('loud', { off: true });
    expect((await api('loud').patch('/me', { notificationsAllowed: true })).status).toBe(200);
    const open = await campaign('Quiet Arena', 'periodic', ago('1 minute'), ahead('5 days'));
    const lastDay = await campaign('Quiet end', 'periodic', ago('6 days'), ahead('10 hours'));
    for (const who of ['quiet', 'loud']) await played(lastDay, who, 1);
    await schedule.work();
    expect(await kinds('quiet')).toEqual([]);
    expect((await rows('loud', 'arena_open')).map((r) => r.data.arenaId)).toContain(open);
    expect(await rows('loud', 'arena_last_day')).toHaveLength(1);
    await app.get(CampaignResultsService).build(BigInt(await finished('Quiet Cup', ['quiet'])));
    expect(await kinds('quiet')).toEqual(['arena_results']);
  });

  it('T23: guests, suspended and deleted accounts get nothing; a suspension and a reactivation are told by email', async () => {
    const guest = (await http().post('/api/v1/guest/start').send({})).body.data;
    if (guest?.accessToken) {
      tokens.guest = guest.accessToken;
      for (const r of [await api('guest').get('/notifications'), await api('guest').get('/notifications/unread-count'), await api('guest').post('/notifications/read-all')]) expect([r.status, r.body.code]).toEqual([403, 'ACCOUNT_REQUIRED']);
    }
    expect((await http().get('/api/v1/notifications')).status).toBe(401);
    for (const who of ['susp', 'until', 'black', 'gone', 'unver']) await student(who);
    await x(`UPDATE accounts SET is_blacklisted = true WHERE id = ${ids.black}`);
    await x(`UPDATE accounts SET activated = false WHERE id = ${ids.unver}`);
    const day = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    expect((await admin().post(`/app_users/${ids.susp}/suspend`, { until: null })).status).toBe(200);
    expect((await admin().post(`/app_users/${ids.until}/suspend`, { until: day })).status).toBe(200);
    expect(mails('susp')).toMatchObject([{ text: expect.stringMatching(/until the Tedix team opens your account again/) }]);
    expect(mails('until')).toMatchObject([{ text: expect.stringMatching(/until \d+ \w+ \d{4}/) }]);
    expect((await admin().del(`/app_users/${ids.gone}`)).status).toBeLessThan(300);
    expect(mails('gone')).toMatchObject([{ text: expect.stringMatching(/The Tedix team deleted your account/) }]);
    expect(await q(`SELECT id FROM notification_emails WHERE recipient = 'gone@tedix.test'`)).toEqual([]);
    const added = await app.get(NotificationsService).add(app.get(PrismaService), ['susp', 'until', 'black', 'gone', 'unver'].map((who) => ({ accountId: BigInt(ids[who]), kind: 'welcome' as const, key: `welcome:${ids[who]}`, data: {} })));
    expect(added).toBe(0);
    expect((await admin().post(`/app_users/${ids.susp}/reactivate`)).status).toBe(200);
    expect(mails('susp')).toHaveLength(2);
  });

  it('T24, T25: only the own ones; read once counts once, then all', async () => {
    const mine = (await list('gina')).items;
    expect(mine.length).toBeGreaterThan(1);
    const { unread } = await list('gina');
    const foreign = await api('lou').post(`/notifications/${mine[0].id}/read`);
    expect([foreign.status, foreign.body.code]).toEqual([404, 'NOT_FOUND']);
    for (const bad of ['0', 'abc', '-1']) expect((await api('gina').post(`/notifications/${bad}/read`)).status).toBe(422);
    expect((await list('gina')).unread).toBe(unread);
    for (let i = 0; i < 2; i++) expect((await api('gina').post(`/notifications/${mine[0].id}/read`)).body.data).toEqual({ unread: unread - 1 });
    expect((await list('gina')).items.map((n: any) => n.read)).toEqual(mine.map((n: any, i: number) => i === 0));
    expect((await api('gina').post('/notifications/read-all')).body.data).toEqual({ unread: 0 });
    const page = (await api('gina').get('/notifications?perPage=1&page=2')).body.data;
    expect([page.items.length, page.items[0].id, page.total, page.hasMore]).toEqual([1, mine[1].id, mine.length, mine.length > 2]);
    expect((await api('gina').get('/notifications?perPage=51')).status).toBe(422);
    // The previous app's rows are not shown.
    await x(`INSERT INTO notifications (account_id, headings, contents, status, is_read, created_at, updated_at) VALUES (${ids.gina}, 'Old', 'Old', 0, false, ${now}, ${now})`);
    expect((await list('gina')).unread).toBe(0);
  });

  // ------------------------------------------------------------------ emails

  it('T26: the mail server fails twice, then works: one email after 3 tries, the message in the app at once', async () => {
    await student('retry');
    refuse = () => ({ code: 'ETIMEDOUT' });
    await app.get(CampaignResultsService).build(BigInt(await finished('Retry Cup', ['retry'])));
    expect(await kinds('retry')).toEqual(['arena_results']);
    await emails.work();
    const row = async () => (await q(`SELECT status, attempts, last_error, round(extract(epoch FROM next_attempt_at - updated_at))::int AS wait FROM notification_emails WHERE account_id = ${ids.retry}`))[0];
    expect(await row()).toEqual({ status: 'pending', attempts: 1, last_error: 'The mail server did not answer', wait: 60 });
    // Too early: not tried.
    await emails.work();
    expect((await row()).attempts).toBe(1);
    await nextTry();
    expect(await row()).toMatchObject({ status: 'pending', attempts: 2, wait: 300 });
    refuse = null;
    await nextTry();
    await nextTry();
    expect(await row()).toMatchObject({ status: 'sent', attempts: 3, last_error: null });
    expect(mails('retry')).toHaveLength(1);
  });

  it('T27: it never works: failed after 6 tries with the reason; an address that does not exist fails at once', async () => {
    await student('never');
    await student('wrong');
    refuse = (to) => (to === 'wrong@tedix.test' ? { code: 'EENVELOPE', responseCode: 550 } : { responseCode: 452, response: 'mailbox full' });
    await app.get(CampaignResultsService).build(BigInt(await finished('Never Cup', ['never', 'wrong'], 2)));
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await nextTry();
    const got = await q(`SELECT account_id::int AS a, status, attempts, last_error FROM notification_emails WHERE account_id IN (${ids.never}, ${ids.wrong}) ORDER BY account_id`);
    expect(got).toEqual([
      { a: ids.never, status: 'failed', attempts: 6, last_error: 'The mailbox is full' },
      { a: ids.wrong, status: 'failed', attempts: 1, last_error: 'The mail server says that this address does not exist or takes no email' },
    ]);
    refuse = null;
    await nextTry();
    expect([mails('never'), mails('wrong')]).toEqual([[], []]);
  });

  it('T28: a server that stops: what waits, and what it was sending, goes out once after the start', async () => {
    await student('restart');
    await student('midway');
    for (const who of ['restart', 'midway']) await emails.enqueue(app.get(PrismaService), [{ key: `test:${who}`, template: 'account-reactivated', accountId: BigInt(ids[who]), values: { url: 'https://app.tedix.test' } }]);
    await x(`UPDATE notification_emails SET status = 'sending', attempts = 1, locked_at = now() WHERE dedupe_key = 'test:midway'`);
    // Two servers after the start.
    const [a, b] = [1, 2].map(() => new NotificationEmailsService(app.get(PrismaService), mail));
    await Promise.all([a.work(), b.work()]);
    expect([mails('restart').length, mails('midway').length]).toEqual([1, 0]);
    await x(`UPDATE notification_emails SET locked_at = now() - interval '31 minutes' WHERE dedupe_key = 'test:midway'`);
    await Promise.all([a.work(), b.work()]);
    await Promise.all([a.work(), b.work()]);
    expect([mails('restart').length, mails('midway').length]).toEqual([1, 1]);
    // The same key again adds nothing.
    expect(await a.enqueue(app.get(PrismaService), [{ key: 'test:restart', template: 'account-reactivated', accountId: BigInt(ids.restart) }])).toEqual([]);
  });

  it('many servers at once: 40 emails, each sent once', async () => {
    const before = inbox.length;
    await emails.enqueue(app.get(PrismaService), Array.from({ length: 40 }, (_, i) => ({ key: `many:${i}`, template: 'account-reactivated' as const, to: `many${i}@example.com`, values: { name: 'there' } })));
    await Promise.all(Array.from({ length: 5 }, () => new NotificationEmailsService(app.get(PrismaService), mail).work()));
    expect(inbox.slice(before).map((m) => m.to).sort()).toEqual(Array.from({ length: 40 }, (_, i) => `many${i}@example.com`).sort());
  });

  it('an email that is no longer true when its turn comes is not sent: a prize claimed meanwhile, or too late', async () => {
    await student('claims');
    await app.get(CampaignResultsService).build(BigInt(await finished('Claims Cup', ['claims'])));
    await emails.work();
    await daysLater('claims', 7);
    refuse = () => ({ code: 'ECONNREFUSED' });
    await schedule.work();
    await emails.work();
    expect((await api('claims').post(`/me/competition-prizes/periodic-${await prizeOf('claims')}/claim`, ADDRESS)).status).toBe(200);
    refuse = null;
    await emails.enqueue(app.get(PrismaService), [{ key: 'late', template: 'account-reactivated', to: 'late@example.com', expiresAt: new Date(Date.now() - 1000) }]);
    await nextTry();
    expect(mails('claims')).toHaveLength(1);
    expect(mails('late@example.com')).toEqual([]);
    expect(await q(`SELECT last_error FROM notification_emails WHERE status = 'cancelled' ORDER BY id`)).toEqual([{ last_error: 'No longer true' }, { last_error: 'Too late to be of use' }]);
  });

  it('no private link is ever kept in the queue', async () => {
    expect(await q(`SELECT id FROM notification_emails WHERE payload::text ~ 'token|pc_|/reset|/verify' OR template IN ('verify-email', 'reset-password', 'email-change', 'parent-consent')`)).toEqual([]);
  });

  it('something undone leaves no notification and no email behind', async () => {
    await student('undone');
    const service = app.get(NotificationsService);
    await expect(app.get(PrismaService).$transaction(async (tx) => {
      expect(await service.add(tx, [{ accountId: BigInt(ids.undone), kind: 'welcome', key: 'undone', data: {}, email: { template: 'account-reactivated' } }])).toBe(1);
      throw new Error('undo');
    })).rejects.toThrow('undo');
    expect(await kinds('undone')).toEqual([]);
    expect(await q(`SELECT id FROM notification_emails WHERE dedupe_key = 'undone'`)).toEqual([]);
  });

  // ------------------------------------------------------------------ the bell of the admins

  const waiting = async (who = 'admin', query = '') => (await admin(who).get(`/alerts${query}`)).body.data;
  const ofKind = async (kind: string, who = 'admin') => (await waiting(who)).items.filter((i: any) => i.kind === kind);

  it('T29: only a role that may do the work sees it; the server refuses the others', async () => {
    await x(`INSERT INTO contacts (account_id, name, email, description, created_at, updated_at) VALUES (${ids.lou}, 'lou', 'lou@tedix.test', 'I cannot open my lesson', ${now}, ${now})`);
    await Promise.all([alerts.scan(), alerts.scan()]);
    await alerts.scan();
    const [message, ...more] = await ofKind('contact_message');
    expect(more).toEqual([]);
    expect(message).toMatchObject({ group: 'messages', title: 'New message from lou', body: '“I cannot open my lesson”', read: false, canMarkDone: true, action: { label: 'Read message', to: expect.stringMatching(/^\/contact_messages\/\d+\/show$/) } });
    for (const who of ['viewer', 'sub']) {
      expect(await waiting(who)).toMatchObject({ ready: true, items: [], total: 0, unread: 0 });
      expect((await admin(who).post(`/alerts/${message.id}/read`)).status).toBe(404);
      expect((await admin(who).post(`/alerts/${message.id}/done`)).status).toBe(404);
    }
    for (const url of ['/alerts', '/alerts/unread-count']) expect((await http().get(`/admin/api${url}`)).status).toBe(401);
    expect((await http().get('/admin/api/alerts').set('Authorization', `Bearer ${tokens.gina}`)).status).toBe(401);
    // A role of the panel may not write or send announcements either, and the sub-admin not see them.
    for (const url of ['/notifications', '/notifications/1/send', '/notifications/1/withdraw', '/notifications/1/retry-emails', '/notifications/audience']) for (const who of ['viewer', 'sub']) expect([who, url, (await admin(who).post(url)).status]).toEqual([who, url, 403]);
    expect([(await admin('viewer').get('/notifications')).status, (await admin('sub').get('/notifications')).status]).toEqual([200, 403]);
  });

  it('T30: read is for each admin, done is for everybody', async () => {
    const [m] = await ofKind('contact_message');
    const before = (await waiting('second')).unread;
    expect((await admin().post(`/alerts/${m.id}/read`)).body.data.unread).toBe((await waiting()).unread);
    expect((await ofKind('contact_message'))[0].read).toBe(true);
    expect([(await ofKind('contact_message', 'second'))[0].read, (await waiting('second')).unread]).toEqual([false, before]);
    expect((await admin('second').post(`/alerts/${m.id}/done`)).status).toBe(200);
    expect(await ofKind('contact_message')).toEqual([]);
    await alerts.scan();
    expect(await ofKind('contact_message')).toEqual([]);
    expect((await waiting('admin', '?view=done')).items.find((i: any) => i.id === m.id)).toMatchObject({ doneBy: 'second@tedix.test', canMarkDone: false });
    // Prizes close by themselves only.
    const [prize] = await ofKind('prizes_to_ship');
    if (prize) expect((await admin().post(`/alerts/${prize.id}/done`)).status).toBe(422);
  });

  it('prizes that can be sent, and a parent who said no; both leave when the work is done', async () => {
    await student('ready');
    const c = await finished('Ready Cup', ['ready']);
    await app.get(CampaignResultsService).build(BigInt(c));
    await alerts.scan();
    const mine = async () => (await ofKind('prizes_to_ship')).filter((i: any) => i.action.to === `/campaigns/${c}/show`);
    expect(await mine()).toEqual([]);
    const id = await prizeOf('ready');
    await api('ready').post(`/me/competition-prizes/periodic-${id}/claim`, ADDRESS);
    await alerts.scan();
    // Claimed, but no parent agreed: nothing to do for an admin.
    expect(await mine()).toEqual([]);
    await consent('ready', 'accepted');
    await alerts.scan();
    expect(await mine()).toMatchObject([{ title: '1 prize is ready to ship', body: 'Ready Cup. The address is in and the parent agreed.' }]);
    expect((await admin().post(`/campaigns/${c}/rewards/${id}/ship`)).status).toBeLessThan(300);
    await alerts.scan();
    expect(await mine()).toEqual([]);
    const [no] = await ofKind('parent_declined');
    expect(no).toMatchObject({ title: 'A parent said no to a prize', body: 'The prize of no can’t be sent. Cup of no.', canMarkDone: true });
  });

  it('T31: five reports on one exercise are one line that says 5, unread again when there are more; a solved one thanks the student', async () => {
    for (let i = 1; i <= 5; i++) await student(`rep${i}`);
    let n = 0;
    const report = () => x(`INSERT INTO bx_block_request_management_report_problems (user_id, problem, exercise_id, flow, status, created_at, updated_at) VALUES (${ids[`rep${++n}`]}, 'Wrong answer', 77, 'lesson', 'new', ${now}, ${now})`);
    for (let i = 0; i < 4; i++) await report();
    await alerts.scan();
    await admin().post('/alerts/read-all');
    expect((await ofKind('new_reports'))[0]).toMatchObject({ title: '4 new reports on exercise 77', read: true });
    await report();
    await alerts.scan();
    const got = await ofKind('new_reports');
    expect(got).toMatchObject([{ title: '5 new reports on exercise 77', read: false }]);
    expect(JSON.parse(new URL(got[0].action.to, 'http://x').searchParams.get('filter')!)).toEqual({ status: 'new', exerciseId: 77 });
    for (const r of await q(`SELECT id::int FROM bx_block_request_management_report_problems WHERE exercise_id = 77`)) expect((await admin().put(`/report_problems/${r.id}`, { status: 'resolved' })).status).toBe(200);
    await alerts.scan();
    expect(await ofKind('new_reports')).toEqual([]);
    for (let i = 1; i <= 5; i++) expect(await rows(`rep${i}`, 'report_resolved')).toHaveLength(1);
  });

  it('a TIP competition without prizes, results that are late, no challenge for next week, and titles without thresholds', async () => {
    await student('entry');
    const t = await idOf(`INSERT INTO tip_competitions (title, start_date, end_date, status, content_type, created_at, updated_at) VALUES ('Photo tips', ${ago('9 days')}, ${ago('1 hour')}, 1, 0, ${now}, ${now})`);
    await x(`INSERT INTO tip_submissions (tip_competition_id, account_id, submitted_at, created_at, updated_at) VALUES (${t}, ${ids.entry}, ${now}, ${now}, ${now})`);
    const late = await campaign('Stuck Arena', 'periodic', ago('9 days'), ago('2 hours'));
    await x(`INSERT INTO weekly_challenges (title, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, country_id, status, week_start_date, week_end_date, created_at, updated_at)
      VALUES ('Ends soon', 1, 1, 1, 1, 1, 1, 1, 1, ${ago('6 days')}, ${ahead('1 day')}, ${now}, ${now})`);
    await alerts.scan();
    expect((await ofKind('tip_needs_prizes')).map((i: any) => i.title)).toContain('Entries are closed: Photo tips');
    expect((await ofKind('arena_results_late')).map((i: any) => i.title)).toEqual(['The results of Stuck Arena are late']);
    expect(await ofKind('weekly_missing')).toMatchObject([{ body: expect.stringMatching(/^Missing for .*Grade 6, Romania/i) }]);
    await app.get(CampaignResultsService).build(BigInt(late));
    await x(`INSERT INTO weekly_challenges (title, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, country_id, status, week_start_date, week_end_date, created_at, updated_at)
      VALUES ('Next', 1, 1, 1, 1, 1, 1, 1, 1, ${ahead('1 day')}, ${ahead('8 days')}, ${now}, ${now})`);
    await alerts.scan();
    expect([await ofKind('arena_results_late'), await ofKind('weekly_missing')]).toEqual([[], []]);
  });

  // ------------------------------------------------------------------ announcements

  const MESSAGE = { type: 'news', title: 'Holiday hours', text: 'We are closed.\nSee you <soon>!', countries: ['Romania'] };
  const make = async (more: object = {}) => (await admin().post('/notifications', { ...MESSAGE, ...more })).body.data;
  const got = async (who: string, id: number) => (await rows(who, 'announcement')).filter((r) => r.data).length && (await q(`SELECT id FROM notifications WHERE account_id = ${ids[who]} AND announcement_id = ${id}`)).length;

  it('T32: Romania, Cluj-Napoca and grade 9: only who matches all three, and the number shown is the number delivered', async () => {
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (4, 'Grade 9', 1, ${now}, ${now})`);
    await student('match', { city: 'Cluj-Napoca', grade: 4 });
    await student('othergrade', { city: 'Cluj-Napoca' });
    await student('othercity', { city: 'Brasov', grade: 4 });
    await student('hungary', { city: 'Cluj-Napoca', grade: 4, country: 2 });
    await student('matchoff', { city: 'Cluj-Napoca', grade: 4, off: true });
    await student('matchsusp', { city: 'Cluj-Napoca', grade: 4, account: 'status = 1' });
    const choice = { cities: ['Cluj-Napoca'], grades: ['9'] };
    expect((await admin().post('/notifications/audience', { ...MESSAGE, ...choice })).body.data).toEqual({ students: 1 });
    expect((await admin().post('/notifications/audience', { ...MESSAGE, ...choice, type: 'service' })).body.data).toEqual({ students: 2 });
    const a = await make(choice);
    expect(a).toMatchObject({ status: 'draft', students: 1, audienceText: 'Romania · Cluj-Napoca · 9', createdBy: 'admin@tedix.test', delivery: null });
    // Another number than the admin confirmed: asked again.
    expect((await admin().post(`/notifications/${a.id}/send`, { students: 7 })).status).toBe(409);
    const sent = await admin().post(`/notifications/${a.id}/send`, { students: 1 });
    expect(sent.body.data).toMatchObject({ status: 'sent', students: 1, delivery: { delivered: 1, read: 0, emailsSent: 0, emailsWaiting: 0, emailsFailed: 0 } });
    expect((await list('match')).items[0]).toMatchObject({ title: 'Holiday hours', body: 'We are closed.\nSee you <soon>!', action: null });
    for (const who of ['othergrade', 'othercity', 'hungary', 'matchoff', 'matchsusp']) expect([who, await kinds(who)]).toEqual([who, []]);
    await api('match').post('/notifications/read-all');
    expect((await admin().get(`/notifications/${a.id}`)).body.data.delivery.read).toBe(1);
    // A second click, a second server and the timer: nobody gets it twice.
    expect((await admin().post(`/notifications/${a.id}/send`)).status).toBe(409);
    await Promise.all([sender.work(), new AnnouncementSenderService(app.get(PrismaService), app.get(NotificationsService)).work()]);
    expect(await got('match', a.id)).toBe(1);
    // Sent: not changed, not deleted; a copy is a new draft.
    expect((await admin().put(`/notifications/${a.id}`, { title: 'Other' })).status).toBe(409);
    expect((await admin().del(`/notifications/${a.id}`)).status).toBe(409);
    expect((await admin().post(`/notifications/${a.id}/duplicate`)).body.data).toMatchObject({ status: 'draft', title: 'Holiday hours', cities: ['Cluj-Napoca'] });
  });

  it('a service message goes to everybody chosen, and by email; news never by email', async () => {
    const bad = await admin().post('/notifications', { ...MESSAGE, email: true });
    expect([bad.status, bad.body.errors.email]).toEqual([422, ['Only service messages, such as maintenance, can also go by email']]);
    const a = await make({ type: 'service', email: true, title: 'Maintenance on Sunday', cities: ['Cluj-Napoca'], grades: ['9'], buttonText: 'Open Tedix', buttonScreen: 'home' });
    refuse = (to) => (to === 'matchoff@tedix.test' ? { responseCode: 550, code: 'EENVELOPE' } : null);
    await admin().post(`/notifications/${a.id}/send`);
    await emails.work();
    expect((await list('matchoff')).items[0]).toMatchObject({ title: 'Maintenance on Sunday', action: { label: 'Open Tedix', screen: 'home', params: {} } });
    expect(mails('match').map((m) => m.subject)).toEqual(['Maintenance on Sunday']);
    const seen = (await admin().get(`/notifications/${a.id}`)).body.data;
    expect(seen).toMatchObject({ delivery: { delivered: 2, emailsSent: 1, emailsWaiting: 0, emailsFailed: 1 }, failedEmails: [{ student: 'matchoff', email: 'matchoff@tedix.test', reason: expect.stringMatching(/does not exist/), tries: 1 }] });
    expect((await admin().get('/notifications?problems=true')).body.data.map((r: any) => r.id)).toEqual([a.id]);
    refuse = null;
    expect((await admin().post(`/notifications/${a.id}/retry-emails`)).body.data).toMatchObject({ retried: 1 });
    await emails.work();
    expect((await admin().get(`/notifications/${a.id}`)).body.data.delivery).toMatchObject({ emailsSent: 2, emailsFailed: 0 });
    expect([mails('match').length, mails('matchoff').length]).toEqual([1, 1]);
    expect((await admin().post(`/notifications/${a.id}/retry-emails`)).status).toBe(422);
    // A test goes to the admin alone.
    expect((await admin().post(`/notifications/${a.id}/test`)).status).toBe(200);
    expect(mails('admin').at(-1)!.subject).toBe('[Test] Maintenance on Sunday');
  });

  it('T33: cancelled: nobody; stopped halfway: no more; withdrawn: gone from every list, and waiting emails are not sent', async () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const planned = await make({ title: 'Planned', cities: ['Cluj-Napoca'] });
    expect((await admin().post(`/notifications/${planned.id}/send`, { at: '2020-01-01T00:00:00Z' })).status).toBe(422);
    expect((await admin().post(`/notifications/${planned.id}/send`, { at })).body.data).toMatchObject({ status: 'scheduled', scheduledAt: at });
    await sender.work();
    expect(await got('match', planned.id)).toBe(0);
    expect((await admin().put(`/notifications/${planned.id}`, { title: 'Planned again' })).body.data).toMatchObject({ status: 'scheduled', title: 'Planned again', scheduledAt: at });
    expect((await admin().post(`/notifications/${planned.id}/cancel`)).body.data).toMatchObject({ status: 'draft', scheduledAt: null });
    await x(`UPDATE unified_notifications SET schedule_time = ${ago('1 minute')} WHERE id = ${planned.id}`);
    await sender.work();
    expect(await got('match', planned.id)).toBe(0);
    expect((await admin().del(`/notifications/${planned.id}`)).status).toBe(200);

    // Batches of one, stopped after the first.
    const half = await make({ title: 'Half', type: 'service', email: true, cities: ['Cluj-Napoca'] });
    await x(`UPDATE unified_notifications SET status = 'sending', sending_started_at = now() WHERE id = ${half.id}`);
    expect(await (sender as any).batch(BigInt(half.id), 1)).toBe(true);
    expect((await admin().get(`/notifications/${half.id}`)).body.data).toMatchObject({ status: 'sending', delivery: { delivered: 1 } });
    expect((await admin().post(`/notifications/${half.id}/stop`)).body.data).toMatchObject({ status: 'sent', stopped: true });
    const mailed = inbox.length;
    await sender.work();
    await emails.work();
    expect((await admin().get(`/notifications/${half.id}`)).body.data.delivery).toMatchObject({ delivered: 1, emailsSent: 0 });
    expect(inbox).toHaveLength(mailed);

    // A server that stopped halfway goes on where it was.
    const on = await make({ title: 'Goes on', cities: ['Cluj-Napoca'] });
    await x(`UPDATE unified_notifications SET status = 'sending', sending_started_at = now() WHERE id = ${on.id}`);
    await (sender as any).batch(BigInt(on.id), 1);
    await sender.work();
    const done = (await admin().get(`/notifications/${on.id}`)).body.data;
    expect([done.status, done.delivery.delivered]).toEqual(['sent', on.students]);

    const unread = (await list('match')).unread;
    expect((await admin().post(`/notifications/${on.id}/withdraw`)).body.data).toMatchObject({ status: 'withdrawn', delivery: { delivered: on.students } });
    expect((await list('match')).items.map((n: any) => n.title)).not.toContain('Goes on');
    expect((await list('match')).unread).toBe(unread - 1);
    expect((await admin().get('/notifications?status=withdrawn')).body.data.map((r: any) => r.id)).toEqual([on.id]);
  });

  it('the form: what is missing is said next to its field', async () => {
    const r = await admin().post('/notifications', { type: 'spam', title: 'x', text: '', buttonText: 'Go', cities: ['Cluj-Napoca'] });
    expect([r.status, Object.keys(r.body.errors).sort()]).toEqual([422, ['buttonScreen', 'countries', 'text', 'title', 'type']]);
    expect((await admin().post('/notifications', { ...MESSAGE, buttonText: 'Go', buttonScreen: 'https://evil.example' })).status).toBe(422);
    expect((await admin().get('/notifications/targeting-options?type=cities&country=Romania')).body.data).toEqual(['Brasov', 'Cluj-Napoca']);
    const one = await make({ countries: [], accountIds: [ids.hungary] });
    expect([one.students, one.audienceText]).toEqual([1, '1 chosen account']);
  });

  // ------------------------------------------------------------------ security emails, clean-up, undo

  it('an admin whose password is reset by another admin hears of it', async () => {
    const [{ id }] = await q(`SELECT id::int FROM admin_users WHERE email = 'second@tedix.test'`);
    expect((await admin().post(`/admin_users/${id}/reset_password`, { password: 'Another1!pass', passwordConfirmation: 'Another1!pass' })).status).toBeLessThan(300);
    expect(mails('second').at(-1)!.text).toMatch(/Another admin set a new password/);
    expect(mails('second').at(-1)!.text).not.toContain('Another1!pass');
  });

  it('deleting an account takes its notifications, its emails and what the admins see of it', async () => {
    await x(`INSERT INTO contacts (account_id, name, email, description, created_at, updated_at) VALUES (${ids.match}, 'match', 'match@tedix.test', 'Hello', ${now}, ${now})`);
    await alerts.scan();
    expect((await admin().del(`/app_users/${ids.match}`)).status).toBeLessThan(300);
    await alerts.scan();
    for (const sql of [`SELECT 1 FROM notifications WHERE account_id = ${ids.match}`, `SELECT 1 FROM notification_emails WHERE account_id = ${ids.match} OR recipient = 'match@tedix.test'`, `SELECT 1 FROM admin_alerts WHERE data->>'accountId' = '${ids.match}'`]) expect(await q(sql)).toEqual([]);
  });

  it('clean-up: old ones go, the numbers of an announcement stay, rows of the previous app are not touched', async () => {
    const [{ id }] = await q(`SELECT id::int FROM unified_notifications WHERE status = 'sent' AND withdrawn_at IS NULL AND stopped_at IS NULL AND email IS NOT TRUE ORDER BY id LIMIT 1`);
    const before = (await admin().get(`/notifications/${id}`)).body.data.delivery;
    await x(`UPDATE notifications SET created_at = created_at - interval '181 days'`);
    await x(`UPDATE unified_notifications SET sent_at = sent_at - interval '181 days' WHERE sent_at IS NOT NULL`);
    await x(`UPDATE notification_emails SET updated_at = updated_at - interval '91 days'`);
    (schedule as any).cleanedAt = 0;
    await schedule.work();
    expect(await q('SELECT 1 FROM notifications WHERE kind IS NOT NULL AND created_at < now() - interval \'180 days\'')).toEqual([]);
    expect(await q(`SELECT headings FROM notifications WHERE kind IS NULL`)).toEqual([{ headings: 'Old' }]);
    expect((await admin().get(`/notifications/${id}`)).body.data.delivery).toEqual(before);
    expect(await q(`SELECT 1 FROM notification_emails WHERE status IN ('sent', 'failed', 'cancelled')`)).toEqual([]);
  });

  it('038 is not undone while something waits to be sent; afterwards the old rows are as they were', async () => {
    await emails.enqueue(app.get(PrismaService), [{ key: 'waits', template: 'account-reactivated', to: 'waits@example.com' }]);
    await expect(run('down.sql')).rejects.toThrow(/Emails are waiting/);
    await emails.work();
    await run('down.sql');
    expect(await q(`SELECT headings FROM notifications`)).toEqual([{ headings: 'Old' }]);
    expect((await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name IN ('kind', 'data')`))).toEqual([]);
  });
});
