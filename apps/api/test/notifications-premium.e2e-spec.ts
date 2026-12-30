/**
 * End-to-end tests of the notifications about paid Premium (db change 038) against a real Postgres and a simulated Stripe: bought, given,
 * renews soon, payment refused, ends soon, ended, a price question and a bank dispute; and that a renewal is never told twice or when it is
 * no longer true. T3 and T5 to T11 are scenarios of the agreed plan. Needs TEST_DATABASE_URL pointing at a throwaway database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHmac } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AlertsService } from '../src/admin/alerts/alerts.service';
import { AppModule } from '../src/app.module';
import { RenewalReminderService } from '../src/app-api/billing/renewal-reminder.service';
import { StripeEventsService } from '../src/app-api/billing/stripe-events.service';
import { StripeReader } from '../src/app-api/billing/stripe-reader';
import { StripeWriter } from '../src/app-api/billing/stripe-writer';
import { SubscriptionSyncService } from '../src/app-api/billing/subscription-sync.service';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { PremiumGrantsService } from '../src/app-api/entitlements/premium-grants.service';
import { MailService } from '../src/mail/mail.service';
import { NotificationEmailsService } from '../src/notifications/notification-emails.service';
import { NotificationScheduleService } from '../src/notifications/notification-schedule.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { APP_ENV } from '../src/config/env.module';
import { setupApp } from '../src/setup-app';
import { FakeStripe } from './support/fake-stripe';
import { statements } from './support/sql';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
/** bcrypt of "secret123" */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';
const SECRET = 'whsec_e2e';
const DAY = 86_400;
const now = "(now() AT TIME ZONE 'UTC')";

describeDb('Notifications about Premium (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let stripe: FakeStripe;
  let events: StripeEventsService;
  let mail: MailService;
  let renewals: RenewalReminderService;
  let schedule: NotificationScheduleService;
  const realFetch = global.fetch;
  const env = { key: process.env.STRIPE_SECRET_KEY, hook: process.env.STRIPE_WEBHOOK_SECRET, on: process.env.BILLING_CHECKOUT_ENABLED };
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  let year = 0;
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const post = (who: string, url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body);
  const admin = (method: 'get' | 'post', url: string, body: object = {}) => {
    const r = http()[method](`/admin/api${url}`).set('Authorization', `Bearer ${tokens.admin}`);
    return method === 'post' ? r.send(body) : r;
  };
  let eventNumber = 0;
  const message = async (type: string, objectId: string) => {
    const body = JSON.stringify({ id: `evt_${++eventNumber}`, object: 'event', api_version: 'x', created: 1_790_000_000, livemode: false, type, data: { object: { id: objectId } } });
    const t = Math.floor(Date.now() / 1000);
    await http().post('/api/v1/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`).send(body).expect(200);
    await events.work();
  };
  async function student(who: string, xp = 0) {
    const [a] = await q(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, payment_premium, created_at, updated_at)
      VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, ${xp}, false, ${now}, ${now}) RETURNING id`);
    ids[who] = Number(a.id);
    await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    tokens[who] = (await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' })).body.data.accessToken;
  }
  /** Buys the yearly plan to the end and answers the subscription in Stripe. */
  const buy = async (who: string) => {
    const r = await post(who, '/me/subscription/checkout', { planId: year, confirmAlreadyPremium: true });
    expect([who, r.status, r.body.code]).toEqual([who, 200, undefined]);
    const [{ id }] = await q(`SELECT stripe_session_id AS id FROM billing_checkouts WHERE id = '${r.body.data.id}'`);
    const sub = stripe.pay(id);
    await message('checkout.session.completed', id);
    return sub;
  };
  /** The renewal is `days` away: in Stripe and in Tedix. */
  const renewsIn = async (sub: any, days: number) => {
    const end = Math.floor(Date.now() / 1000 + days * DAY);
    Object.assign(sub.items.data[0], { current_period_start: end - 365 * DAY, current_period_end: end });
    await message('customer.subscription.updated', sub.id);
    await x(`UPDATE premium_grants SET starts_at = now() - interval '300 days' WHERE source_ref = '${sub.id}'`);
  };
  const rows = (who: string) => q(`SELECT kind, headings AS title, contents AS body, data FROM notifications WHERE account_id = ${ids[who]} AND kind IS NOT NULL ORDER BY id`);
  const kinds = async (who: string) => (await rows(who)).map((r) => r.kind);
  const mails = (who: string) => mail.sent.filter((m) => m.to === `${who}@tedix.test`);
  /** Every timer of the server once, twice over. */
  const time = async () => {
    for (let i = 0; i < 2; i++) {
      (renewals as any).tried.clear();
      await renewals.work();
      await schedule.work();
      await app.get(SubscriptionSyncService).reconcile();
      await events.check();
      await app.get(NotificationEmailsService).work();
    }
  };
  /** The Premium of a student is over: the grants ended a minute ago, and the server looks. */
  const over = async (who: string) => {
    await x(`UPDATE premium_grants SET starts_at = LEAST(starts_at, now() - interval '20 days'), ends_at = now() - interval '1 minute' WHERE account_id = ${ids[who]} AND ended_at IS NULL`);
    await app.get(PremiumGrantsService).syncDue();
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, ADMIN_JWT_SECRET: 'test-secret-test-secret-test-secret', APP_JWT_SECRET: 'app-test-secret-app-test-secret-app-test-secret', APP_WEB_URL: 'https://app.tedix.test/', MAIL_TRANSPORT: 'memory',
      STORAGE_SERVICE: 'memory', STRIPE_SECRET_KEY: 'rk_test_e2e', STRIPE_WEBHOOK_SECRET: SECRET, BILLING_CHECKOUT_ENABLED: 'true',
    });
    stripe = new FakeStripe();
    global.fetch = stripe.fetch as never;
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    for (const [id, name] of [[1, 'Admin'], [2, 'Student']]) await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (${id}, '${name}', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${now}, ${now})`);
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'Romanian', 'ro', 'x', ${now}, ${now})`);
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    app.get(StripeReader).retryDelayMs = 0;
    app.get(StripeWriter).retryDelayMs = 0;
    app.get(RateLimiterService).hit = () => undefined;
    events = app.get(StripeEventsService);
    mail = app.get(MailService);
    renewals = app.get(RenewalReminderService);
    schedule = app.get(NotificationScheduleService);
    tokens.admin = (await http().post('/admin/api/auth/login').send({ email: 'admin@tedix.test', password: 'secret123' })).body.data.token;
    stripe.product('prod_premium', { name: 'Premium' });
    stripe.price('price_19', 'prod_premium', 1900);
    stripe.allowWrites = true;
    year = await publish('price_19');
  }, 120_000);
  afterAll(async () => {
    global.fetch = realFetch;
    for (const [k, v] of [['STRIPE_SECRET_KEY', env.key], ['STRIPE_WEBHOOK_SECRET', env.hook], ['BILLING_CHECKOUT_ENABLED', env.on]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await app?.close();
    await prisma?.$disconnect();
  });
  afterEach(() => { stripe.fail = null; });
  async function publish(stripeId: string) {
    await admin('post', '/billing/catalogue/sync');
    const p = (await admin('get', '/billing/catalogue')).body.data.products.flatMap((r: any) => r.prices).find((r: any) => r.stripeId === stripeId);
    expect((await admin('post', `/billing/prices/${p.id}/publish`, { currentPassword: 'secret123', seen: { unitAmount: p.unitAmount, currency: p.currency, interval: p.interval, intervalCount: p.intervalCount } })).status).toBe(200);
    return p.id as number;
  }

  it('T3: with Learning Premium, buying gives the message and the email of paid Premium only, once', async () => {
    await student('learner', 1200);
    const sub = await buy('learner');
    for (const type of ['invoice.paid', 'invoice.paid']) await message(type, sub.latest_invoice);
    await time();
    expect(await rows('learner')).toMatchObject([{ kind: 'premium_active', title: 'Your Premium is active' }]);
    expect(mails('learner').map((m) => m.subject)).toEqual([expect.stringMatching(/Premium is active/)]);
  });

  it('T5: Premium that ends: one message, with the right text for 1,200 and for 300 XP, and nothing about Learning Premium', async () => {
    for (const [who, xp] of [['rich', 1200], ['poor', 300]] as const) {
      await student(who, xp);
      const until = new Date(Date.now() + 5 * DAY * 1000).toISOString().slice(0, 10);
      expect((await admin('post', '/billing/premium', { account: `${who}@tedix.test`, until, reason: 'Test gift' })).status).toBe(200);
      await over(who);
      await over(who);
    }
    await time();
    expect(await rows('rich')).toMatchObject([{ kind: 'premium_active', title: 'A gift: Tedix Premium' }, { kind: 'premium_ended', body: 'You still have Learning Premium, so everything stays open for you.' }]);
    expect(await rows('poor')).toMatchObject([{ kind: 'premium_active' }, { kind: 'premium_ended', body: expect.stringMatching(/are closed/) }]);
    expect(mails('rich')).toHaveLength(1);
  });

  it('T6: a gift that ends while a subscription runs: nothing', async () => {
    await student('both');
    await admin('post', '/billing/premium', { account: 'both@tedix.test', until: new Date(Date.now() + 5 * DAY * 1000).toISOString().slice(0, 10), reason: 'Test gift' });
    const r = await post('both', '/me/subscription/checkout', { planId: year, confirmAlreadyPremium: true });
    const [{ id }] = await q(`SELECT stripe_session_id AS id FROM billing_checkouts WHERE id = '${r.body.data.id}'`);
    stripe.pay(id);
    await message('checkout.session.completed', id);
    await x(`UPDATE premium_grants SET starts_at = now() - interval '40 days' WHERE account_id = ${ids.both} AND source = 'gift'`);
    await time();
    await x(`UPDATE premium_grants SET ends_at = now() - interval '1 minute' WHERE account_id = ${ids.both} AND source = 'gift'`);
    await app.get(PremiumGrantsService).syncDue();
    await time();
    expect(await kinds('both')).toEqual(['premium_active', 'premium_active']);
  });

  it('T7: a yearly renewal in 14 days: one message and one email, also with two servers and repeated runs', async () => {
    await student('yearly');
    const sub = await buy('yearly');
    await renewsIn(sub, 15);
    await time();
    expect(await kinds('yearly')).toEqual(['premium_active']);
    await renewsIn(sub, 13.9);
    const other = new RenewalReminderService(app.get(PrismaService), app.get(StripeReader), app.get(SubscriptionSyncService), app.get(NotificationEmailsService), app.get(NotificationsService), app.get(APP_ENV));
    const writes = stripe.writes.length;
    await Promise.all([renewals.work(), other.work()]);
    await time();
    const [, told, ...more] = await rows('yearly');
    expect([told, more]).toEqual([expect.objectContaining({ kind: 'premium_renews', title: 'Your Premium renews soon', body: expect.stringMatching(/^On \d+ \w+ \d{4} we charge 19\.00 EUR\. To stop it, turn renewal off before that day\.$/) }), []]);
    expect(mails('yearly')).toHaveLength(2);
    expect(mails('yearly')[1].text).toMatch(/we charge 19\.00 EUR for the next period/);
    // Stripe is only read.
    expect(stripe.writes).toHaveLength(writes);
    // The next year is another renewal.
    stripe.renew(sub, true);
    await message('invoice.paid', sub.latest_invoice);
    await time();
    expect((await kinds('yearly')).filter((k) => k === 'premium_renews')).toHaveLength(1);
    await renewsIn(sub, 13);
    await time();
    expect((await kinds('yearly')).filter((k) => k === 'premium_renews')).toHaveLength(1 + 1);
  });

  it('a renewal is not told when it was switched off, also in Stripe alone, when Stripe does not answer, or when the email had to wait and it is no longer true', async () => {
    for (const who of ['offapp', 'offstripe', 'down', 'waited']) await student(who);
    const subs: Record<string, any> = {};
    for (const who of ['offapp', 'offstripe', 'down', 'waited']) { subs[who] = await buy(who); await renewsIn(subs[who], 13); }
    expect((await post('offapp', '/me/subscription/cancel')).status).toBe(200);
    // Switched off in the Stripe Dashboard, and that message is late.
    Object.assign(subs.offstripe, { cancel_at_period_end: true, cancel_at: subs.offstripe.items.data[0].current_period_end });
    await x(`UPDATE billing_subscriptions SET livemode = true WHERE account_id IN (${ids.down}, ${ids.waited})`);
    await time();
    for (const who of ['offapp', 'offstripe']) expect([who, await kinds(who)]).toEqual([who, ['premium_active']]);
    // Test and Live are separate: a subscription of the other mode is left alone.
    expect(await kinds('down')).toEqual(['premium_active']);

    await x(`UPDATE billing_subscriptions SET livemode = false WHERE account_id = ${ids.down}`);
    const syncs = jest.spyOn(app.get(SubscriptionSyncService), 'syncSubscription').mockRejectedValue(new Error('Stripe does not answer'));
    await renewals.work();
    syncs.mockRestore();
    expect(await kinds('down')).toEqual(['premium_active']);
    // Asked again later, once.
    await time();
    expect(await kinds('down')).toEqual(['premium_active', 'premium_renews']);

    await x(`UPDATE billing_subscriptions SET livemode = false WHERE account_id = ${ids.waited}`);
    const outage = jest.spyOn(mail, 'attempt').mockResolvedValue({ sent: false, reason: 'The mail server did not answer', final: false });
    (renewals as any).tried.clear();
    await renewals.work();
    outage.mockRestore();
    expect(await kinds('waited')).toEqual(['premium_active', 'premium_renews']);
    const before = mails('waited').filter((m) => /renews soon/.test(m.subject)).length;
    expect((await post('waited', '/me/subscription/cancel')).status).toBe(200);
    await x(`UPDATE notification_emails SET next_attempt_at = now() WHERE status = 'pending'`);
    await time();
    expect([before, mails('waited').filter((m) => /renews soon/.test(m.subject)).length]).toEqual([0, 0]);
    expect(await q(`SELECT status, last_error FROM notification_emails WHERE account_id = ${ids.waited} AND template = 'premium-renews-soon'`)).toEqual([{ status: 'cancelled', last_error: 'No longer true' }]);
  });

  it('T9, T10: a refused renewal is told once; paid in time nothing ends, never paid it ends', async () => {
    for (const who of ['pays', 'fails']) {
      await student(who);
      const sub = await buy(who);
      stripe.periodEnded(sub, 7200);
      const end = `to_timestamp(${sub.items.data[0].current_period_end})`;
      await x(`UPDATE billing_subscriptions SET current_period_end = ${end}, paid_until = ${end}, synced_at = ${end} - interval '1 day' WHERE stripe_id = '${sub.id}'`);
      await x(`UPDATE premium_grants SET starts_at = ${end} - interval '300 days', ends_at = ${end} + interval '1 hour' WHERE source_ref = '${sub.id}'`);
      stripe.renewalWaits(sub);
      stripe.refuse(sub, 600);
      for (let i = 0; i < 2; i++) await message('invoice.payment_failed', sub.latest_invoice);
      await time();
      expect([who, await kinds(who)]).toEqual([who, ['premium_active', 'payment_problem']]);
      if (who === 'pays') {
        stripe.settle(sub);
        await message('invoice.paid', sub.latest_invoice);
      } else {
        await x(`UPDATE billing_subscriptions SET grace_started_at = grace_started_at - interval '8 days', grace_until = grace_until - interval '8 days', synced_at = now() - interval '2 days', paid_until = now() - interval '8 days' WHERE stripe_id = '${sub.id}'`);
      }
      await time();
    }
    expect(await kinds('pays')).toEqual(['premium_active', 'payment_problem']);
    expect(await kinds('fails')).toEqual(['premium_active', 'payment_problem', 'premium_ended']);
    expect([mails('pays').length, mails('fails').length]).toEqual([2, 3]);
  });

  it('T11: renewal off and 7 days left: told once, then that it ended; no extra email', async () => {
    await student('leaves');
    const sub = await buy('leaves');
    await renewsIn(sub, 8);
    expect((await post('leaves', '/me/subscription/cancel')).status).toBe(200);
    const sent = mails('leaves').length;
    await time();
    expect(await kinds('leaves')).toEqual(['premium_active']);
    await x(`UPDATE premium_grants SET ends_at = now() + interval '6 days 12 hours' WHERE account_id = ${ids.leaves}`);
    for (let i = 0; i < 2; i++) await schedule.work();
    expect(await kinds('leaves')).toEqual(['premium_active', 'premium_ends_soon']);
    await over('leaves');
    await over('leaves');
    expect(await kinds('leaves')).toEqual(['premium_active', 'premium_ends_soon', 'premium_ended']);
    expect(mails('leaves')).toHaveLength(sent);
  });

  it('T8: with a price question open only the question is told, also 14 days before; an accepted price is the one that is told', async () => {
    for (const who of ['asked', 'agrees']) await student(who);
    const subs = { asked: await buy('asked'), agrees: await buy('agrees') };
    stripe.price('price_25', 'prod_premium', 2500);
    await admin('post', '/billing/catalogue/sync');
    await admin('post', `/billing/prices/${year}/take-off-sale`);
    const next = await publish('price_25');
    const r = await admin('post', '/billing/price-changes', { fromPriceId: year, toPriceId: next, noticeDays: 30, noAnswer: 'end', seen: { from: 1900, to: 2500 }, currentPassword: 'secret123' });
    expect([r.status, r.body.message]).toEqual([200, undefined]);
    year = next;
    for (const sub of Object.values(subs)) await renewsIn(sub, 35);
    await time();
    for (const who of ['asked', 'agrees']) expect([who, await kinds(who)]).toEqual([who, ['premium_active', 'price_question']]);
    const q1 = (await http().get('/api/v1/me/subscription').set('Authorization', `Bearer ${tokens.agrees}`)).body.data.priceChange;
    expect((await post('agrees', '/me/subscription/price-change/accept', { id: q1.id, newAmount: q1.newAmount, currency: q1.currency })).status).toBe(200);
    for (const sub of Object.values(subs)) {
      const end = Math.floor(Date.now() / 1000 + 13 * DAY);
      await x(`UPDATE billing_price_answers SET effective_at = to_timestamp(${end}), answer_by = to_timestamp(${end - DAY}) WHERE subscription_id = (SELECT id FROM billing_subscriptions WHERE stripe_id = '${sub.id}')`);
      await renewsIn(sub, 13);
    }
    await time();
    expect(await kinds('asked')).toEqual(['premium_active', 'price_question', 'price_question']);
    expect((await rows('agrees')).at(-1)).toMatchObject({ kind: 'premium_renews', body: expect.stringMatching(/we charge 25\.00 EUR/) });
  });

  it('a bank dispute: waiting work and one email for the admin, again in the last 2 days, and it closes by itself', async () => {
    await student('disputes');
    const sub = await buy('disputes');
    const d = stripe.dispute(sub.latest_invoice);
    await message('charge.dispute.created', d.id);
    const alerts = app.get(AlertsService);
    const mine = async () => (await admin('get', '/alerts?group=premium')).body.data.items.filter((i: any) => i.kind === 'dispute');
    const work = async () => { for (let i = 0; i < 2; i++) { await alerts.scan(); await app.get(NotificationEmailsService).work(); } };
    await work();
    expect(await mine()).toMatchObject([{ title: 'A bank dispute needs an answer', body: expect.stringMatching(/^disputes, 25\.00 EUR\. Answer it in Stripe by \d+ \w+ \d{4}\.$/), canMarkDone: false }]);
    expect(mails('admin')).toHaveLength(1);
    await x(`UPDATE billing_disputes SET respond_by = now() + interval '40 hours'`);
    await work();
    expect(mails('admin')).toHaveLength(2);
    d.status = 'won';
    await message('charge.dispute.closed', d.id);
    await work();
    expect(await mine()).toEqual([]);
    expect(mails('admin')).toHaveLength(2);
  });
});
