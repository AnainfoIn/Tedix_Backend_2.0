/**
 * End-to-end tests of buying Premium (db change 032) against a real Postgres and a simulated Stripe (support/fake-stripe.ts): the plans a
 * student sees, the payment page, what opens Premium and what does not, renewals, late and refused payments, cancelling,
 * messages twice, late or lost, two purchases, and that nobody else's Premium changes. Needs TEST_DATABASE_URL pointing at a throwaway
 * database: its tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHmac } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { StripeEventsService } from '../src/app-api/billing/stripe-events.service';
import { StripeReader } from '../src/app-api/billing/stripe-reader';
import { StripeWriter } from '../src/app-api/billing/stripe-writer';
import { RENEWAL_CHECK_MS, RENEWAL_WAIT_MS } from '../src/app-api/billing/subscription.rules';
import { SubscriptionSyncService } from '../src/app-api/billing/subscription-sync.service';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { PremiumGrantsService } from '../src/app-api/entitlements/premium-grants.service';
import { APP_ENV } from '../src/config/env.module';
import { MailService } from '../src/mail/mail.service';
import { setupApp } from '../src/setup-app';
import { FakeStripe } from './support/fake-stripe';
import { statements } from './support/sql';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
const CHANGE = '032-stripe-purchases';
const PROBLEMS = '033-payment-problems';
const DISPUTES = '034-disputes-and-blocking';
const PRICES = '035-price-changes';
const EVERYONE = '036-plans-for-everyone';
const DAY = 86_400;
/** bcrypt of "secret123" */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';
const SECRET = 'whsec_e2e';

describeDb('Buying Premium (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let stripe: FakeStripe;
  let events: StripeEventsService;
  let purchases: SubscriptionSyncService;
  let mail: MailService;
  const realFetch = global.fetch;
  const env = { key: process.env.STRIPE_SECRET_KEY, hook: process.env.STRIPE_WEBHOOK_SECRET, on: process.env.BILLING_CHECKOUT_ENABLED };
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const plan: Record<string, number> = {};
  const now = "(now() AT TIME ZONE 'UTC')";
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const get = (who: string, url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
  const start = (who: string, planId: number, more: object = {}) => http().post('/api/v1/me/subscription/checkout').set('Authorization', `Bearer ${tokens[who]}`).send({ planId, ...more });
  const post = (who: string, url: string, body: object = {}) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body);
  const data = async (who: string, url: string) => (await get(who, url)).body.data;
  const premium = (who: string) => data(who, '/me/premium');
  const subscription = (who: string) => data(who, '/me/subscription');
  const admin = (method: 'get' | 'post', url: string, body: object = {}, who = 'admin') => {
    const r = http()[method](`/admin/api/billing/${url}`).set('Authorization', `Bearer ${tokens[who]}`);
    return method === 'post' ? r.send(body) : r;
  };
  const sessionOf = async (checkoutId: string) => (await q(`SELECT stripe_session_id AS id FROM billing_checkouts WHERE id = '${checkoutId}'`))[0].id as string;
  /** After the payment page; without the pause between two questions to Stripe. */
  const status = async (who: string, id: string) => {
    await x(`UPDATE billing_checkouts SET checked_at = NULL WHERE id = '${id}'`);
    return (await get(who, `/me/subscription/checkout/${id}`)).body.data?.status;
  };
  let eventNumber = 0;
  const message = async (type: string, objectId: string, id = `evt_${++eventNumber}`) => {
    const body = JSON.stringify({ id, object: 'event', api_version: 'x', created: 1_790_000_000, livemode: false, type, data: { object: { id: objectId } } });
    const t = Math.floor(Date.now() / 1000);
    const r = await http().post('/api/v1/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`).send(body);
    expect(r.status).toBe(200);
    await events.work();
    return (await q(`SELECT status, last_error FROM billing_events WHERE stripe_event_id = '${id}'`))[0];
  };
  const until = async (who: string) => new Date((await premium(who)).paid.until).getTime();
  const periodEnd = (sub: any) => sub.items.data[0].current_period_end * 1000;
  const emails = (who: string) => mail.sent.filter((m) => m.to === `${who}@tedix.test` && /Premium is active/.test(m.subject));
  /** Buys the yearly plan to the end and answers the subscription in Stripe. */
  const buy = async (who: string) => {
    const r = await start(who, plan.premium);
    expect([who, r.status, r.body.code]).toEqual([who, 200, undefined]);
    const sub = stripe.pay(await sessionOf(r.body.data.id));
    expect(await status(who, r.body.data.id)).toBe('completed');
    return { sub, checkout: r.body.data };
  };
  const sqlOf = (file: string, change = CHANGE) => statements(readFileSync(join(ROOT, 'db', 'changes', change, file), 'utf8'));
  const run = (file: string, change = CHANGE) => prisma.$transaction(sqlOf(file, change).map((s) => prisma.$executeRawUnsafe(s)));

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
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 'days', true, ${now}, ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'C', 1, ${now}, ${now})`);
    await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (1, 1, 'S1', 't', 'c', ${now}, ${now})`);
    for (const [id, name] of [[1, 'Admin'], [2, 'Student'], [3, 'Editor']]) await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (${id}, '${name}', ${now}, ${now})`);
    for (const [email, role] of [['admin', 1], ['viewer', 3]]) await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('${email}@tedix.test', '${HASH}', ${role}, ${now}, ${now})`);
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Grade 6', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'Romanian', 'ro', 'x', ${now}, ${now})`);
    const students: Array<[string, string, string]> = [
      ['ana', 'false', 'NULL'], ['bob', 'false', 'NULL'], ['tess', 'false', 'NULL'], ['legacy', 'true', 'NULL'], ['late', 'false', 'NULL'], ['lost', 'false', 'NULL'], ['cat', 'false', 'NULL'], ['odd', 'false', 'NULL'], ['dash', 'false', 'NULL'],
      ['twice', 'false', 'NULL'], ['old', 'true', 'NULL'], ['mine', 'false', "'cus_mine'"], ['stolen', 'false', "'cus_other'"], ['race', 'false', 'NULL'], ['gone', 'false', 'NULL'], ['quiet', 'false', 'NULL'], ['down', 'false', 'NULL'], ['cut', 'false', 'NULL'], ['stay', 'false', 'NULL'], ['refused', 'false', 'NULL'], ['draft', 'false', 'NULL'], ['cards', 'false', 'NULL'], ['leaver', 'false', 'NULL'], ['pair', 'false', 'NULL'], ['zero', 'false', 'NULL'], ['waits', 'false', 'NULL'], ['grace', 'false', 'NULL'], ['fooled', 'false', 'NULL'], ['nograce', 'false', 'NULL'], ['mixed', 'true', 'NULL'], ['never', 'false', 'NULL'], ['asked', 'false', 'NULL'], ['won', 'false', 'NULL'], ['lost2', 'false', 'NULL'], ['part', 'false', 'NULL'], ['older', 'true', 'NULL'], ['missed', 'false', 'NULL'], ['blocked', 'false', 'NULL'], ['pause', 'false', 'NULL'], ['outage', 'false', 'NULL'], ['paying', 'false', 'NULL'], ['byadmin', 'false', 'NULL'], ['yes', 'false', 'NULL'], ['no', 'false', 'NULL'], ['silent', 'false', 'NULL'], ['minds', 'false', 'NULL'], ['pdown', 'false', 'NULL'], ['near', 'false', 'NULL'], ['pfight', 'false', 'NULL'], ['keep1', 'false', 'NULL'], ['keep2', 'false', 'NULL'], ['pstop', 'false', 'NULL'], ['pmail', 'false', 'NULL'], ['mutt', 'false', 'NULL'], ['rails', 'true', "'cus_rails'"], ['rgift', 'true', "'cus_rgift'"], ['rfake', 'true', "'cus_rfake'"], ['gifted', 'false', 'NULL'], ['pair2', 'false', 'NULL'],
    ];
    for (const [who, paid, customer] of students) {
      const [a] = await q<{ id: bigint }>(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, payment_premium, stripe_id, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${paid}, ${customer}, ${now}, ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    // The previous app sold this one, and it runs.
    await x(`INSERT INTO bx_block_stripe_integration_plans (id, name, interval, price_cents, stripe_price_id, stripe_product_id, created_at, updated_at) VALUES (8, 'Premium', 1, 19, 'price_premium', 't', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_stripe_integration_subscriptions (plan_id, account_id, status, end_date, created_at, updated_at) VALUES (8, ${ids.old}, 'active', CURRENT_DATE + 30, ${now}, ${now})`);
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d) && d < CHANGE).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    app.get(StripeReader).retryDelayMs = 0;
    app.get(StripeWriter).retryDelayMs = 0;
    events = app.get(StripeEventsService);
    purchases = app.get(SubscriptionSyncService);
    mail = app.get(MailService);
    app.get(RateLimiterService).hit = () => undefined;
    for (const who of Object.keys(ids)) tokens[who] = (await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' })).body.data.accessToken;
    for (const who of ['admin', 'viewer']) {
      const r = await http().post('/admin/api/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' });
      tokens[who] = r.body.data?.token ?? r.body.token;
    }
    stripe.product('prod_premium', { name: 'Premium' });
    stripe.product('prod_zero', { name: 'ZeroTest' });
    stripe.price('price_premium', 'prod_premium', 1900);
    stripe.price('price_zero', 'prod_zero', 0, { recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } });
    stripe.customers.push({ id: 'cus_mine', livemode: false, metadata: { account_id: String(ids.mine) } }, { id: 'cus_other', livemode: false, metadata: { account_id: '999' } });
    stripe.allowWrites = true;
  }, 120_000);

  afterAll(async () => {
    global.fetch = realFetch;
    for (const [k, v] of [['STRIPE_SECRET_KEY', env.key], ['STRIPE_WEBHOOK_SECRET', env.hook], ['BILLING_CHECKOUT_ENABLED', env.on]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await app?.close();
    await prisma?.$disconnect();
  });
  afterEach(() => {
    stripe.fail = null;
    stripe.failWrites = false;
    stripe.sessionAmount = null;
    // The only things ever written to Stripe (customers/<id>: a deleted account's email is cleared).
    for (const w of stripe.writes) expect(w).toMatch(/^(POST (customers(\/cus_\d+)?|checkout\/sessions|prices|prices\/price_\w+|checkout\/sessions\/cs_test_\d+\/expire|subscriptions\/sub_\d+)|DELETE subscriptions\/sub_\d+)$/);
    // Never an amount, a period or a discount; a price only as a whole, without charging anything now.
    for (const [, sent] of stripe.changes) expect(decodeURIComponent(sent)).toMatch(/^(cancel_at_period_end=(true|false)|default_payment_method=pm_\d+|DELETE|items\[0\]\[id\]=si_sub_\d+&items\[0\]\[price\]=price_\w+&items\[0\]\[quantity\]=1&proration_behavior=none(&cancel_at_period_end=false)?)$/);
  });

  it('before db change 032: nothing can be bought and nothing is sent to Stripe', async () => {
    expect(await data('ana', '/billing/plans')).toEqual({ available: false, plans: [] });
    expect((await start('ana', 1)).body.code).toBe('CHECKOUT_NOT_AVAILABLE');
    expect(await subscription('ana')).toEqual({ state: 'none', plan: null, startedAt: null, renewsAt: null, endsAt: null, payment: null, disputed: false, previousApp: false, priceChange: null, actions: { cancel: false, resume: false, changeCard: false } });
    expect((await post('ana', '/me/subscription/cancel')).body.code).toBe('NO_SUBSCRIPTION');
    expect(await data('ana', '/me/subscription/invoices')).toEqual({ invoices: [] });
    expect((await admin('get', 'subscribers')).body.data).toMatchObject({ ready: false });
    expect((await message('invoice.paid', 'in_x')).status).toBe('ignored');
    expect(stripe.writes).toEqual([]);
  });

  it('db changes 032 to 034 change nobody, and only run once', async () => {
    const before = await q('SELECT * FROM accounts ORDER BY id');
    await run('up.sql');
    await expect(run('up.sql')).rejects.toThrow(/already applied/);
    expect(await q('SELECT * FROM accounts ORDER BY id')).toEqual(before);
    // Buying also needs 033; the pages of 032 work without it.
    expect(await data('ana', '/billing/plans')).toEqual({ available: false, plans: [] });
    expect((await admin('get', 'subscribers')).body.data).toMatchObject({ ready: true, total: 0 });
    expect((await admin('get', 'settings')).body.data).toMatchObject({ ready: false, graceDays: 7 });
    expect((await admin('post', 'settings', { graceDays: 5 })).status).toBe(503);
    await run('up.sql', PROBLEMS);
    await expect(run('up.sql', PROBLEMS)).rejects.toThrow(/already applied/);
    // The setting works; buying needs 034 too.
    expect((await admin('get', 'settings')).body.data).toMatchObject({ ready: true, graceDays: 7 });
    expect(await data('ana', '/billing/plans')).toEqual({ available: false, plans: [] });
    expect((await message('charge.dispute.created', 'du_x')).status).toBe('ignored');
    await run('up.sql', DISPUTES);
    await expect(run('up.sql', DISPUTES)).rejects.toThrow(/already applied/);
    expect(await q('SELECT * FROM accounts ORDER BY id')).toEqual(before);
    expect(await data('ana', '/billing/plans')).toEqual({ available: true, plans: [] });
  });

  it('nothing is on sale until an admin publishes it; what is on sale is for every student', async () => {
    await admin('post', 'catalogue/sync');
    expect((await data('ana', '/billing/plans')).plans).toEqual([]);
    const prices = (await admin('get', 'catalogue')).body.data.products.flatMap((p: any) => p.prices);
    for (const p of prices) plan[p.unitAmount === 0 ? 'zero' : 'premium'] = p.id;
    const publish = (id: number) => {
      const p = prices.find((x: any) => x.id === id);
      return admin('post', `prices/${id}/publish`, { currentPassword: 'secret123', seen: { unitAmount: p.unitAmount, currency: p.currency, interval: p.interval, intervalCount: p.intervalCount } });
    };
    const PREMIUM = { id: plan.premium, name: 'Premium', description: null, amount: '19.00', currency: 'EUR', interval: 'year', intervalCount: 1, free: false };
    // Before 036: Premium works, the free one waits for the change.
    expect((await publish(plan.premium)).status).toBe(200);
    const early = await publish(plan.zero);
    expect([early.status, early.body.message]).toEqual([503, expect.stringContaining('036')]);
    expect((await data('tess', '/billing/plans')).plans).toMatchObject([PREMIUM]);
    expect((await start('tess', plan.zero)).body.code).toBe('PLAN_NOT_AVAILABLE');

    // 036: nobody and no price changes, except the audience. The undo gives the rules back, and refuses while a free price is on sale.
    await x(`INSERT INTO billing_test_accounts (account_id, added_by) VALUES (${ids.tess}, 1)`);
    const state = async () => [await q('SELECT * FROM accounts ORDER BY id'), await q(`SELECT id, stripe_id, unit_amount, status, published_at, published_by, attention FROM billing_prices ORDER BY id`), await q('SELECT * FROM premium_grants ORDER BY id')];
    const before = await state();
    await run('up.sql', EVERYONE);
    await expect(run('up.sql', EVERYONE)).rejects.toThrow(/already applied/);
    await run('down.sql', EVERYONE);
    await expect(run('down.sql', EVERYONE)).rejects.toThrow(/not applied/);
    await expect(x(`UPDATE billing_prices SET status = 'published', audience = 'everyone', published_at = now(), published_by = 1 WHERE id = ${plan.zero}`)).rejects.toThrow(/billing_prices_free|23514/);
    expect(await q(`SELECT audience FROM billing_prices WHERE id = ${plan.premium}`)).toEqual([{ audience: 'everyone' }]);
    await run('up.sql', EVERYONE);
    expect(await state()).toEqual(before);
    expect((await publish(plan.zero)).status).toBe(200);
    await expect(run('down.sql', EVERYONE)).rejects.toThrow(/take it off sale first/);

    const zero = { id: plan.zero, name: 'ZeroTest', amount: '0.00', interval: 'month', free: true };
    for (const who of ['tess', 'ana']) {
      const { plans } = await data(who, '/billing/plans');
      expect(plans).toMatchObject([PREMIUM, zero]);
      expect(plans[0]).not.toHaveProperty('testAccountsOnly');
    }
    for (const [method, url] of [['get', 'test-accounts'], ['post', 'test-accounts']] as const) expect((await admin(method, url)).status).toBe(404);
    expect(stripe.writes).toEqual([]);
  });

  it('needs a signed-in student, and accepts nothing but the plan', async () => {
    expect((await http().post('/api/v1/me/subscription/checkout').send({ planId: 1 })).body.code).toBe('ACCESS_TOKEN_INVALID');
    for (const body of [{ planId: 'price_premium' }, { planId: -1 }]) expect((await start('ana', body.planId as number)).status).toBe(422);
    for (const more of [{ amount: 1 }, { customer: 'cus_1' }, { accountId: 1 }, { priceId: 'price_premium' }]) expect((await start('ana', plan.premium, more)).body.code).toBe('VALIDATION_FAILED');
    expect((await start('ana', 999_999)).body.code).toBe('PLAN_NOT_AVAILABLE');
  });

  it('buys: the page, the payment, Premium, one email', async () => {
    const r = await start('ana', plan.premium);
    expect(r.body.data).toMatchObject({ status: 'open', planId: plan.premium, url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//) });
    const { id } = r.body.data;
    const session = stripe.sessions[0];
    expect(session.form).toMatchObject({
      mode: 'subscription', client_reference_id: id, 'line_items[0][price]': 'price_premium', 'line_items[0][quantity]': '1', success_url: `https://app.tedix.test/Subscription?checkout=${id}&result=success`, cancel_url: `https://app.tedix.test/Subscription?checkout=${id}&result=cancelled`,
      locale: 'ro', payment_method_collection: 'if_required', 'adaptive_pricing[enabled]': 'false', 'subscription_data[metadata][checkout_id]': id, 'subscription_data[metadata][account_id]': String(ids.ana), 'subscription_data[metadata][environment]': 'app.tedix.test',
    });
    // Only the email and the account number: no name, school, phone or parent.
    expect(stripe.customers.at(-1)).toEqual({ id: expect.any(String), object: 'customer', livemode: false, email: 'ana@tedix.test', metadata: { account_id: String(ids.ana), environment: 'app.tedix.test' } });

    // Coming back without having paid opens nothing.
    expect(await status('ana', id)).toBe('open');
    expect((await premium('ana')).tier).toBe('freemium');
    // The same plan again is the same page.
    expect((await start('ana', plan.premium)).body.data).toMatchObject({ id, url: r.body.data.url });
    expect(stripe.sessions).toHaveLength(1);

    const sub = stripe.pay(session.id);
    expect(await status('bob', id)).toBeUndefined();
    expect((await get('bob', `/me/subscription/checkout/${id}`)).status).toBe(404);
    expect(await status('ana', id)).toBe('completed');
    expect(await premium('ana')).toMatchObject({ tier: 'paid', premium: true, paid: { active: true, sources: ['subscription'] }, periodicArena: { unlimited: true } });
    expect(await until('ana')).toBe(periodEnd(sub) + RENEWAL_CHECK_MS);
    expect(await subscription('ana')).toMatchObject({ state: 'active', plan: { name: 'Premium', amount: '19.00' }, renewsAt: new Date(periodEnd(sub)).toISOString(), endsAt: null });
    expect(emails('ana')).toHaveLength(1);
    expect(emails('ana')[0].text).toMatch(/19\.00 EUR per year\. It renews on \d+ \w+ \d{4}/);

    // The messages arrive afterwards, twice and in another order: nothing changes, no second email.
    const snapshot = await q(`SELECT ends_at, ended_at FROM premium_grants WHERE account_id = ${ids.ana}`);
    for (const [type, object] of [['invoice.paid', sub.latest_invoice], ['customer.subscription.created', sub.id], ['checkout.session.completed', session.id], ['invoice.paid', sub.latest_invoice]]) expect((await message(type, object)).status).toBe('processed');
    expect(await q(`SELECT ends_at, ended_at FROM premium_grants WHERE account_id = ${ids.ana}`)).toEqual(snapshot);
    expect(emails('ana')).toHaveLength(1);
    expect((await start('ana', plan.premium, { confirmAlreadyPremium: true })).body.code).toBe('SUBSCRIPTION_EXISTS');
    // Nothing secret or personal is kept.
    for (const t of ['billing_checkouts', 'billing_subscriptions', 'billing_invoices', 'billing_events', 'billing_audit_log']) expect(JSON.stringify(await q(`SELECT row_to_json(t)::text AS r FROM ${t} t`))).not.toMatch(/https?:|example\.com|@tedix/);
  });

  it('opens Premium from the message alone, when the student never comes back', async () => {
    const r = await start('bob', plan.premium);
    const session = await sessionOf(r.body.data.id);
    const sub = stripe.pay(session);
    expect((await message('checkout.session.completed', session)).status).toBe('processed');
    expect((await premium('bob')).tier).toBe('paid');
    expect(await status('bob', r.body.data.id)).toBe('completed');

    // A renewal moves the end. A refusal while paid time is left (not a normal renewal) never shortens it; the late payment moves it again.
    stripe.renew(sub, true);
    await message('invoice.paid', sub.latest_invoice);
    expect(await until('bob')).toBe(periodEnd(sub) + RENEWAL_CHECK_MS);
    const paidUntil = periodEnd(sub);
    stripe.renew(sub, false);
    await message('invoice.payment_failed', sub.latest_invoice);
    expect(await until('bob')).toBe(paidUntil);
    expect(await subscription('bob')).toMatchObject({ state: 'payment_problem', renewsAt: null });
    stripe.settle(sub);
    await message('invoice.paid', sub.latest_invoice);
    expect(await until('bob')).toBe(periodEnd(sub) + RENEWAL_CHECK_MS);
    expect(emails('bob')).toHaveLength(1);
    expect((await q(`SELECT COUNT(*)::int AS n FROM billing_invoices i JOIN billing_subscriptions s ON s.id = i.subscription_id WHERE s.account_id = ${ids.bob}`))[0].n).toBe(3);

    // Every try failed and Stripe gives up: Premium ends.
    stripe.renew(sub, false);
    sub.status = 'unpaid';
    await message('customer.subscription.updated', sub.id);
    expect((await premium('bob')).tier).toBe('freemium');
  });

  it('a payment on its way opens nothing until it arrives, and no second page can be opened', async () => {
    const r = await start('late', plan.premium);
    const session = await sessionOf(r.body.data.id);
    const sub = stripe.pay(session, { paid: false });
    expect((await message('checkout.session.completed', session)).status).toBe('processed');
    expect(await status('late', r.body.data.id)).toBe('processing');
    expect((await premium('late')).tier).toBe('freemium');
    expect(await subscription('late')).toMatchObject({ state: 'processing' });
    expect(['CHECKOUT_PROCESSING', 'SUBSCRIPTION_EXISTS']).toContain((await start('late', plan.premium)).body.code);
    stripe.settle(sub);
    await message('checkout.session.async_payment_succeeded', session);
    expect((await premium('late')).tier).toBe('paid');
    expect(await status('late', r.body.data.id)).toBe('completed');
  });

  it('a payment that never succeeds: said so, and the student can try again', async () => {
    const r = await start('cat', plan.premium);
    const sub = stripe.pay(await sessionOf(r.body.data.id), { paid: false });
    sub.status = 'incomplete_expired';
    expect(await status('cat', r.body.data.id)).toBe('failed');
    expect(await subscription('cat')).toMatchObject({ state: 'none' });
    const { sub: second } = await buy('cat');

    // Renewal off: Premium until the paid period ends, to the second; then it is over.
    Object.assign(second, { cancel_at_period_end: true, cancel_at: second.items.data[0].current_period_end });
    await message('customer.subscription.updated', second.id);
    expect(await until('cat')).toBe(periodEnd(second));
    expect(await subscription('cat')).toMatchObject({ state: 'cancelling', renewsAt: null, endsAt: new Date(periodEnd(second)).toISOString() });
    // Renewal on again.
    Object.assign(second, { cancel_at_period_end: false, cancel_at: null });
    await message('customer.subscription.updated', second.id);
    expect(await until('cat')).toBe(periodEnd(second) + RENEWAL_CHECK_MS);
  });

  it('cancelled at once in Stripe: the time already paid stays', async () => {
    const { sub } = await buy('cut');
    Object.assign(sub, { status: 'canceled', ended_at: Math.floor(Date.now() / 1000), canceled_at: Math.floor(Date.now() / 1000) });
    await message('customer.subscription.deleted', sub.id);
    expect((await premium('cut')).tier).toBe('paid');
    expect(await until('cut')).toBe(periodEnd(sub));
    expect(await subscription('cut')).toMatchObject({ state: 'ended' });
  });

  it('finds a payment whose message never came', async () => {
    const r = await start('lost', plan.premium);
    stripe.pay(await sessionOf(r.body.data.id));
    expect(await purchases.reconcile()).toBe(0);
    await x(`UPDATE billing_checkouts SET created_at = now() - interval '11 minutes' WHERE id = '${r.body.data.id}'`);
    expect(await purchases.reconcile()).toBe(1);
    expect((await premium('lost')).tier).toBe('paid');
  });

  it('a page closed or left open: expired, nothing charged, a new one can be opened', async () => {
    const first = (await start('quiet', plan.premium)).body.data;
    const session = stripe.sessions.at(-1);
    Object.assign(session, { status: 'expired', url: null });
    await message('checkout.session.expired', session.id);
    expect(await status('quiet', first.id)).toBe('expired');
    const second = (await start('quiet', plan.premium)).body.data;
    expect(second.id).not.toBe(first.id);
    // About to expire: closed in Stripe, so that it cannot be paid any more, and a new one is opened.
    await x(`UPDATE billing_checkouts SET expires_at = now() + interval '5 minutes' WHERE id = '${second.id}'`);
    const third = (await start('quiet', plan.premium)).body.data;
    expect(third.id).not.toBe(second.id);
    expect(stripe.sessions.filter((s) => s.customer === session.customer).map((s) => s.status)).toEqual(['expired', 'expired', 'open']);
    // Paid in another tab, then "buy" again: the payment counts, no second page.
    stripe.pay(await sessionOf(third.id));
    expect((await start('quiet', plan.premium)).body.code).toBe('SUBSCRIPTION_EXISTS');
    expect((await premium('quiet')).tier).toBe('paid');
  });

  it('five taps at once open one page', async () => {
    const all = await Promise.all(Array.from({ length: 5 }, () => start('race', plan.premium)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(all.map((r) => r.body.data.id)).size).toBe(1);
    expect(stripe.customers.filter((c) => c.metadata.account_id === String(ids.race))).toHaveLength(1);
  });

  it('ZeroTest: any student gets Premium without paying; Premium cannot be bought next to it', async () => {
    const r = await start('tess', plan.zero);
    stripe.pay(await sessionOf(r.body.data.id));
    expect(await status('tess', r.body.data.id)).toBe('completed');
    expect((await premium('tess')).tier).toBe('paid');
    expect(await subscription('tess')).toMatchObject({ state: 'active', plan: { id: plan.zero, amount: '0.00', free: true } });
    expect((await start('tess', plan.premium)).body.code).toBe('SUBSCRIPTION_EXISTS');
  });

  it('Premium from before stays when a subscription is bought and ends', async () => {
    expect((await start('legacy', plan.premium)).body.code).toBe('ALREADY_PREMIUM');
    const r = await start('legacy', plan.premium, { confirmAlreadyPremium: true });
    const sub = stripe.pay(await sessionOf(r.body.data.id));
    expect(await status('legacy', r.body.data.id)).toBe('completed');
    sub.status = 'unpaid';
    await message('customer.subscription.updated', sub.id);
    expect(await premium('legacy')).toMatchObject({ tier: 'paid', paid: { sources: ['legacy'], until: null } });
  });

  it('a subscription of the previous app: no second one, and neither system takes the Premium of the other', async () => {
    expect((await start('old', plan.premium, { confirmAlreadyPremium: true })).body.code).toBe('SUBSCRIPTION_EXISTS');
    const grants = app.get(PremiumGrantsService);
    const flag = async () => (await q(`SELECT payment_premium AS p FROM accounts WHERE id = ${ids.old}`))[0].p;
    const { grant } = await prisma.$transaction((tx) => grants.give(tx, { accountId: BigInt(ids.old), source: 'gift', endsAt: new Date(Date.now() + 3_600_000), actor: { type: 'system' } }));
    await prisma.$transaction((tx) => grants.end(tx, { grantId: grant.id, reason: 'test', actor: { type: 'system' } }));
    await grants.syncDue();
    expect([await flag(), (await premium('old')).tier]).toEqual([true, 'paid']);
    // It ends in the previous app: Premium ends too, not kept for ever as "legacy".
    await x(`UPDATE bx_block_stripe_integration_subscriptions SET status = 'canceled' WHERE account_id = ${ids.old}`);
    await grants.syncDue();
    expect([await flag(), (await premium('old')).tier]).toEqual([false, 'freemium']);
  });

  it("uses the previous app's Stripe customer only when it is this account's", async () => {
    await start('mine', plan.premium);
    expect(stripe.sessions.at(-1).customer).toBe('cus_mine');
    await start('stolen', plan.premium);
    expect(stripe.sessions.at(-1).customer).not.toBe('cus_other');
    expect((await q(`SELECT stripe_id FROM accounts WHERE id = ${ids.stolen}`))[0].stripe_id).toBe('cus_other');
  });

  it('what does not match opens nothing and is shown to the admin', async () => {
    const r = await start('odd', plan.premium);
    stripe.pay(await sessionOf(r.body.data.id), { discount: 1000 });
    expect(await status('odd', r.body.data.id)).toBe('review');
    expect((await premium('odd')).tier).toBe('freemium');
    expect(await subscription('odd')).toMatchObject({ state: 'checking' });

    // Made in the Stripe Dashboard for a known customer: found when the student wants to buy.
    await start('dash', plan.premium);
    const customer = stripe.customers.at(-1).id;
    const made = stripe.buy(customer, 'price_premium', {});
    expect((await start('dash', plan.premium)).body.code).toBe('SUBSCRIPTION_EXISTS');
    expect((await premium('dash')).tier).toBe('freemium');
    expect((await message('customer.subscription.updated', made.id)).status).toBe('processed');

    const list = (await admin('get', 'subscribers?view=review')).body.data;
    expect(list).toMatchObject({ total: 2, needsAttention: 2, items: [{ userName: 'dash', review: { code: 'not_from_tedix' }, plan: null }, { userName: 'odd', review: { code: 'amount' }, state: 'checking' }] });
    expect((await admin('get', 'subscribers')).body.data.items.find((i: any) => i.userName === 'ana')).toMatchObject({ state: 'active', paid: '19.00', paidInvoices: 1, review: null, plan: { name: 'Premium', amount: '19.00', currency: 'EUR' } });
    expect((await admin('get', 'subscribers', {}, 'viewer')).status).toBe(403);
  });

  it('two subscriptions paid at once: both count, and the admin is told', async () => {
    const { sub, checkout } = await buy('twice');
    const second = stripe.buy(sub.customer, 'price_premium', { checkout_id: checkout.id, account_id: String(ids.twice), environment: 'app.tedix.test' });
    await message('customer.subscription.created', second.id);
    expect((await admin('get', 'subscribers?view=review')).body.data.items[0]).toMatchObject({ userName: 'twice', review: { code: 'duplicate' } });
    sub.status = 'unpaid';
    await message('customer.subscription.updated', sub.id);
    expect((await premium('twice')).tier).toBe('paid');
  });

  it('messages of other installations and customers are ignored', async () => {
    const count = () => q('SELECT COUNT(*)::int AS n FROM billing_subscriptions');
    const before = await count();
    const ana = stripe.subscriptions.find((s) => s.metadata.account_id === String(ids.ana));
    const elsewhere = stripe.buy(ana.customer, 'price_premium', { account_id: String(ids.ana), environment: 'tedix.eu' });
    expect((await message('customer.subscription.created', elsewhere.id)).status).toBe('ignored');
    expect((await message('invoice.paid', stripe.buy('cus_stranger', 'price_premium', {}).latest_invoice)).status).toBe('ignored');
    expect((await message('checkout.session.completed', 'cs_test_stranger')).status).toBe('ignored');
    expect(await count()).toEqual(before);
  });

  it('Stripe down, or a page with another amount: nothing opens and nothing is left behind', async () => {
    stripe.fail = { path: 'subscriptions', status: 500 };
    expect(await start('down', plan.premium)).toMatchObject({ status: 502, body: { code: 'STRIPE_UNAVAILABLE' } });
    stripe.fail = null;
    stripe.sessionAmount = 2300;
    expect((await start('down', plan.premium)).body.code).toBe('STRIPE_UNAVAILABLE');
    expect(stripe.sessions.at(-1).status).toBe('expired');
    stripe.sessionAmount = null;
    expect(await q(`SELECT 1 FROM billing_checkouts WHERE account_id = ${ids.down}`)).toEqual([]);
    // A message that cannot be handled now waits for the next round.
    const ana = stripe.subscriptions.find((s) => s.metadata.account_id === String(ids.ana));
    stripe.fail = { path: 'subscriptions', status: 500 };
    expect(await message('customer.subscription.updated', ana.id)).toMatchObject({ status: 'received', last_error: 'simulated' });
    stripe.fail = null;
    await events.work();
    expect((await q(`SELECT status FROM billing_events ORDER BY id DESC LIMIT 1`))[0].status).toBe('processed');
    expect((await premium('ana')).tier).toBe('paid');
  });

  it('an account with a subscription or an open page cannot be deleted; paid after deletion, an admin is told', async () => {
    const remove = (who: string) => http().post('/api/v1/me/delete').set('Authorization', `Bearer ${tokens[who]}`).send({ password: 'secret123' });
    expect((await remove('ana')).body.code).toBe('SUBSCRIPTION_ACTIVE');
    const r = await start('gone', plan.premium);
    expect((await remove('gone')).body.code).toBe('SUBSCRIPTION_ACTIVE');
    const session = await sessionOf(r.body.data.id);
    // The page's time is over here, yet Stripe still took the payment.
    await x(`UPDATE billing_checkouts SET expires_at = now() - interval '1 second' WHERE id = '${r.body.data.id}'`);
    expect((await remove('gone')).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stripe.customers.find((c) => c.metadata.account_id === String(ids.gone)).email).toBe('');
    stripe.pay(session);
    await message('checkout.session.completed', session);
    expect((await q(`SELECT status FROM billing_checkouts WHERE id = '${r.body.data.id}'`))[0].status).toBe('review');
    expect(await q(`SELECT 1 FROM premium_grants WHERE account_id = ${ids.gone}`)).toEqual([]);
    expect((await admin('get', 'subscribers?view=review')).body.data.items[0]).toMatchObject({ review: { code: 'account_deleted' } });
  });

  // ------------------------------------------------------------------ phase 4: living with a subscription

  const offs = (who: string) => mail.sent.filter((m) => m.to === `${who}@tedix.test` && /Renewal of your Tedix Premium/.test(m.subject)).map((m) => m.subject.split(' ').pop());

  it('renewal off, on and off again: paid time stays, nothing is charged, one email each', async () => {
    const { sub } = await buy('stay');
    expect((await subscription('stay')).actions).toEqual({ cancel: true, resume: false, changeCard: true });
    const paid = [sub.latest_invoice, stripe.invoices.length];

    const off = await post('stay', '/me/subscription/cancel');
    expect(off.body.data).toMatchObject({ state: 'cancelling', renewsAt: null, endsAt: new Date(periodEnd(sub)).toISOString(), actions: { cancel: false, resume: true, changeCard: true } });
    expect(sub).toMatchObject({ status: 'active', cancel_at_period_end: true });
    expect(await until('stay')).toBe(periodEnd(sub));
    // Twice: the same answer, nothing sent, no second email.
    const sent = stripe.changes.length;
    expect((await post('stay', '/me/subscription/cancel')).body.data.state).toBe('cancelling');
    expect([stripe.changes.length, offs('stay')]).toEqual([sent, ['off']]);
    expect((await start('stay', plan.premium)).body.code).toBe('SUBSCRIPTION_EXISTS');

    const on = await post('stay', '/me/subscription/resume');
    expect(on.body.data).toMatchObject({ state: 'active', renewsAt: new Date(periodEnd(sub)).toISOString(), endsAt: null });
    expect(await until('stay')).toBe(periodEnd(sub) + RENEWAL_CHECK_MS);
    expect((await post('stay', '/me/subscription/resume')).body.data.state).toBe('active');
    // Again within a day: Stripe must do it again, not repeat its old answer.
    expect((await post('stay', '/me/subscription/cancel')).body.data.state).toBe('cancelling');
    expect(sub.cancel_at_period_end).toBe(true);
    expect(offs('stay')).toEqual(['off', 'on', 'off']);
    expect([sub.latest_invoice, stripe.invoices.length]).toEqual(paid);
    expect(mail.sent.filter((m) => m.to === 'stay@tedix.test').at(-1)!.text).toMatch(/stays yours until \d+ \w+ \d{4}\. Nothing more will be charged/);
    expect((await q(`SELECT actor_type, actor_id::int AS id FROM billing_audit_log WHERE account_id = ${ids.stay} AND action = 'subscription.changed' ORDER BY id`))).toEqual([1, 2, 3].map(() => ({ actor_type: 'student', id: ids.stay })));

    // The period ends in Stripe: over, and it cannot be switched on again.
    Object.assign(sub, { status: 'canceled', ended_at: sub.cancel_at });
    await message('customer.subscription.deleted', sub.id);
    expect((await post('stay', '/me/subscription/resume')).body.code).toBe('NO_SUBSCRIPTION');
  });

  it('renewal off when the new period is not paid: over now, and Stripe does not charge that period', async () => {
    for (const [who, status, invoice] of [['refused', 'past_due', 'open'], ['draft', 'active', 'draft']]) {
      const { sub } = await buy(who);
      stripe.renew(sub, false);
      sub.status = status;
      const unpaid = stripe.invoices.find((i) => i.id === sub.latest_invoice);
      unpaid.status = invoice;
      await message('customer.subscription.updated', sub.id);
      const r = await post(who, '/me/subscription/cancel');
      expect(r.body.data).toMatchObject({ state: 'ended' });
      expect([sub.status, unpaid.auto_advance]).toEqual(['canceled', false]);
      expect((await premium(who)).tier).toBe('freemium');
      expect(mail.sent.filter((m) => m.to === `${who}@tedix.test`).at(-1)!.text).toMatch(/was not paid, so your subscription has ended/);
    }
  });

  it('Stripe down while switching renewal off: said so, nothing changed, and it works the next time', async () => {
    const { sub } = await buy('pair');
    stripe.failWrites = true;
    expect(await post('pair', '/me/subscription/cancel')).toMatchObject({ status: 502, body: { code: 'STRIPE_UNAVAILABLE' } });
    expect(await subscription('pair')).toMatchObject({ state: 'active' });
    expect(offs('pair')).toEqual([]);
    stripe.failWrites = false;
    // Two subscriptions by mistake: after "off" neither is charged again.
    const second = stripe.buy(sub.customer, 'price_premium', sub.metadata);
    await message('customer.subscription.created', second.id);
    expect((await post('pair', '/me/subscription/cancel')).body.data.state).toBe('cancelling');
    expect([sub.cancel_at_period_end, second.cancel_at_period_end]).toEqual([true, true]);
    expect(offs('pair')).toEqual(['off']);
    // An end on a date chosen in Stripe is not taken back by the student.
    Object.assign(second, { cancel_at_period_end: false });
    expect((await post('pair', '/me/subscription/resume')).body.code).toBe('RESUME_NOT_POSSIBLE');
  });

  it('the card: shown without secrets, changed on Stripe, and the new one is really charged', async () => {
    const { sub } = await buy('cards');
    expect(await data('cards', '/me/subscription/card')).toEqual({ card: { type: 'card', brand: 'visa', last4: '4242', expiryMonth: 8, expiryYear: 2030, expired: false } });
    const page = await post('cards', '/me/subscription/card');
    expect(page.body.data.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const session = stripe.sessions.at(-1);
    expect(session.form).toMatchObject({ mode: 'setup', currency: 'eur', customer: sub.customer, success_url: 'https://app.tedix.test/Subscription?card=success', cancel_url: 'https://app.tedix.test/Subscription?card=cancelled', 'metadata[account_id]': String(ids.cards) });
    // Back without finishing it.
    expect((await post('cards', '/me/subscription/card/confirm')).body.data).toMatchObject({ updated: false, card: { last4: '4242' } });

    const second = stripe.saveCard(session.id, '1881');
    expect((await post('cards', '/me/subscription/card/confirm')).body.data).toMatchObject({ updated: true, card: { last4: '1881' } });
    expect(sub.default_payment_method).toBe(second.id);

    // Never comes back: the message does it. An older page whose message is late does not bring the old card back.
    await post('cards', '/me/subscription/card');
    const older = stripe.sessions.at(-1);
    stripe.saveCard(older.id, '0005', second.created - 10);
    await post('cards', '/me/subscription/card');
    const newer = stripe.sessions.at(-1);
    const third = stripe.saveCard(newer.id, '4444');
    expect((await message('checkout.session.completed', newer.id)).status).toBe('processed');
    expect((await message('checkout.session.completed', older.id)).status).toBe('processed');
    expect(sub.default_payment_method).toBe(third.id);
    // Another student's page never changes this card.
    expect((await post('ana', '/me/subscription/card/confirm')).body.data.updated).toBe(false);
    newer.metadata.environment = 'tedix.eu';
    expect((await message('checkout.session.completed', newer.id)).status).toBe('ignored');
    // No link, card id, brand or digits; the digits as a whole value, since a time or a uuid can contain them.
    for (const t of ['billing_checkouts', 'billing_subscriptions', 'billing_invoices', 'billing_events', 'billing_audit_log']) for (const { r } of await q(`SELECT row_to_json(t)::text AS r FROM ${t} t`)) expect(r).not.toMatch(/https?:|pm_\d|visa|last4|SECRET|"(4242|1881|0005|4444)"/);;
  });

  it('invoices: only the own ones, the links fresh from Stripe and never kept', async () => {
    const { invoices } = await data('bob', '/me/subscription/invoices');
    expect(invoices.length).toBeGreaterThan(2);
    expect(invoices.at(-1)).toMatchObject({ number: expect.stringMatching(/^T-/), amount: '19.00', currency: 'EUR', status: 'paid', plan: 'Premium' });
    expect(invoices[0].status).toBe('unpaid');
    expect(await data('bob', `/me/subscription/invoices/${invoices[0].id}`)).toEqual({ id: invoices[0].id, url: 'https://invoice.stripe.com/i/SECRET', pdf: 'https://pay.stripe.com/invoice/SECRET/pdf' });
    expect((await get('ana', `/me/subscription/invoices/${invoices[0].id}`)).status).toBe(404);
    for (const id of ['0', 'in_1', '1;2', '99999999']) expect((await get('bob', `/me/subscription/invoices/${encodeURIComponent(id)}`)).status).toBe(404);
  });

  it('a free plan: no card, and renewal off and on', async () => {
    const r = await start('zero', plan.zero);
    stripe.pay(await sessionOf(r.body.data.id));
    expect(await status('zero', r.body.data.id)).toBe('completed');
    expect((await subscription('zero')).actions).toEqual({ cancel: true, resume: false, changeCard: false });
    expect(await data('zero', '/me/subscription/card')).toEqual({ card: null });
    await post('zero', '/me/subscription/cancel');
    expect((await subscription('zero')).state).toBe('cancelling');
    await post('zero', '/me/subscription/resume');
    expect((await subscription('zero')).state).toBe('active');
  });

  it('an account can be deleted once renewal is off, after the student was told that paid time ends', async () => {
    const remove = (body: object) => post('leaver', '/me/delete', { password: 'secret123', ...body });
    const { sub } = await buy('leaver');
    expect((await remove({ endPremium: true })).body.code).toBe('SUBSCRIPTION_ACTIVE');
    await post('leaver', '/me/subscription/cancel');
    expect((await remove({})).body).toMatchObject({ code: 'PREMIUM_REMAINING', errors: { until: [new Date(periodEnd(sub)).toISOString()] } });
    // Switched on again in Stripe meanwhile, or Stripe down: nothing is deleted and nothing ends.
    Object.assign(sub, { cancel_at_period_end: false, cancel_at: null });
    expect((await remove({ endPremium: true })).body.code).toBe('SUBSCRIPTION_ACTIVE');
    Object.assign(sub, { cancel_at_period_end: true, cancel_at: sub.items.data[0].current_period_end });
    stripe.failWrites = true;
    expect((await remove({ endPremium: true })).body.code).toBe('STRIPE_UNAVAILABLE');
    expect([sub.status, (await q(`SELECT status FROM accounts WHERE id = ${ids.leaver}`))[0].status]).toEqual(['active', 0]);
    stripe.failWrites = false;
    expect((await remove({ endPremium: true })).status).toBe(200);
    expect(sub.status).toBe('canceled');
  });

  it('needs a signed-in student, and takes no ids', async () => {
    for (const url of ['cancel', 'resume', 'card', 'card/confirm']) expect((await http().post(`/api/v1/me/subscription/${url}`)).body.code).toBe('ACCESS_TOKEN_INVALID');
    const before = stripe.changes.length;
    expect((await post('down', '/me/subscription/cancel', { subscriptionId: 'sub_1', accountId: ids.ana })).body.code).toBe('NO_SUBSCRIPTION');
    expect(stripe.changes.length).toBe(before);
  });

  // ------------------------------------------------------------------ phase 5: a renewal that waits, and one that is refused

  /** The paid period of `who` ended `ago` seconds ago, for Stripe and for Tedix, and nobody was told. */
  const periodOver = async (who: string, sub: any, ago = 60) => {
    stripe.periodEnded(sub, ago);
    const end = `to_timestamp(${sub.items.data[0].current_period_end})`;
    await x(`UPDATE billing_subscriptions SET current_period_end = ${end}, paid_until = ${end}, synced_at = ${end} - interval '1 day' WHERE stripe_id = '${sub.id}'`);
    await x(`UPDATE premium_grants SET starts_at = ${end} - interval '300 days', ends_at = ${end} + interval '1 hour' WHERE source_ref = '${sub.id}'`);
  };
  const phase = async (sub: any) => (await q(`SELECT access_phase AS phase, grace_started_at AS since, grace_until AS until FROM billing_subscriptions WHERE stripe_id = '${sub.id}'`))[0];
  const paymentMails = (who: string) => mail.sent.filter((m) => m.to === `${who}@tedix.test` && /payment did not go through|has ended/.test(m.subject)).map((m) => (/through/.test(m.subject) ? 'failed' : 'ended'));
  const grantEnd = async (sub: any) => new Date((await q(`SELECT ends_at AS e FROM premium_grants WHERE source_ref = '${sub.id}'`))[0].e).getTime();
  const HOUR = 3600;

  it('a renewal that waits: Premium stays because Stripe confirmed it, for 72 hours at most, and no grace period starts', async () => {
    const { sub } = await buy('waits');
    await periodOver('waits', sub);
    const renewal = periodEnd(sub);
    // No message at all: the regular check asks Stripe within minutes. Stripe has not started the next period yet.
    await purchases.reconcile();
    expect(await phase(sub)).toMatchObject({ phase: 'renewal_check', since: null });
    expect(await grantEnd(sub)).toBe(renewal + RENEWAL_WAIT_MS);
    // It has started it, and waits to charge.
    stripe.renewalWaits(sub);
    await message('customer.subscription.updated', sub.id);
    expect(await subscription('waits')).toMatchObject({ state: 'renewing', renewsAt: null, payment: null });
    expect((await premium('waits')).tier).toBe('paid');
    expect(await grantEnd(sub)).toBe(renewal + RENEWAL_WAIT_MS);
    expect(paymentMails('waits')).toEqual([]);

    // Four days and still not charged: asked every hour, never longer than 72 hours from the renewal.
    const four = 4 * DAY;
    Object.assign(sub.items.data[0], { current_period_start: Math.floor(Date.now() / 1000) - four });
    await x(`UPDATE billing_subscriptions SET paid_until = now() - interval '4 days', synced_at = now() - interval '61 minutes' WHERE stripe_id = '${sub.id}'`);
    await purchases.reconcile();
    expect((await premium('waits')).tier).toBe('freemium');
    expect(paymentMails('waits')).toEqual([]);
    // Charged at last: open to the end of the new period.
    stripe.settle(sub);
    await message('invoice.paid', sub.latest_invoice);
    expect(await phase(sub)).toMatchObject({ phase: 'paid', since: null });
    expect(await until('waits')).toBe(periodEnd(sub) + RENEWAL_CHECK_MS);
  });

  it('messages alone open and extend nothing: Stripe is asked, and its answer counts', async () => {
    const { sub } = await buy('fooled');
    await periodOver('fooled', sub, 2 * HOUR);
    expect((await premium('fooled')).tier).toBe('freemium');
    // Stripe does not answer: no message and no check gives a minute more.
    stripe.fail = { path: 'subscriptions', status: 500 };
    expect((await message('customer.subscription.updated', sub.id)).status).toBe('received');
    await purchases.reconcile();
    expect((await premium('fooled')).tier).toBe('freemium');
    stripe.fail = null;
    // "Paid", says a late message; the invoice in Stripe was refused ten days ago, and the grace period is over too.
    stripe.renewalWaits(sub);
    sub.items.data[0].current_period_start = Math.floor(Date.now() / 1000) - 10 * DAY;
    await x(`UPDATE billing_subscriptions SET paid_until = now() - interval '10 days' WHERE stripe_id = '${sub.id}'`);
    stripe.refuse(sub, 10 * DAY);
    for (const type of ['invoice.paid', 'customer.subscription.updated']) expect((await message(type, type === 'invoice.paid' ? sub.latest_invoice : sub.id)).status).toBe('processed');
    expect((await premium('fooled')).tier).toBe('freemium');
    // Told once that it ended, not that days are left.
    expect(paymentMails('fooled')).toEqual(['ended']);
    // Cancelled in Stripe, and then an old "updated" message.
    Object.assign(sub, { status: 'canceled', ended_at: Math.floor(Date.now() / 1000) });
    await message('customer.subscription.updated', sub.id);
    expect((await premium('fooled')).tier).toBe('freemium');
  });

  it('a refused renewal: seven days from the first refusal, once, and paying opens it again', async () => {
    const { sub } = await buy('grace');
    await periodOver('grace', sub, 2 * HOUR);
    stripe.renewalWaits(sub);
    await message('customer.subscription.updated', sub.id);
    expect(await phase(sub)).toMatchObject({ phase: 'renewal_check' });
    stripe.refuse(sub, 600);
    const refused = stripe.invoices.find((i) => i.id === sub.latest_invoice).status_transitions.finalized_at * 1000;
    await message('invoice.payment_failed', sub.latest_invoice);
    expect(await grantEnd(sub)).toBe(refused + 7 * DAY * 1000);
    const view = await subscription('grace');
    expect(view).toMatchObject({ state: 'payment_problem', payment: { premiumUntil: new Date(refused + 7 * DAY * 1000).toISOString() } });
    expect((await data('grace', `/me/subscription/invoices/${view.payment.invoiceId}`)).url).toBe('https://invoice.stripe.com/i/SECRET');
    expect((await admin('get', 'subscribers')).body.data.items.find((i: any) => i.userName === 'grace')).toMatchObject({ state: 'payment_problem', graceUntil: new Date(refused + 7 * DAY * 1000).toISOString() });
    expect(paymentMails('grace')).toEqual(['failed']);
    expect(mail.sent.filter((m) => m.to === 'grace@tedix.test').at(-1)!.text).toMatch(/payment of 19\.00 EUR did not go through\. Your paid Premium stays open until \d+ \w+ \d{4}/);

    // Refused again by later tries, and the setting changed meanwhile: the date stays.
    expect((await admin('post', 'settings', { graceDays: 14 })).body.data).toMatchObject({ graceDays: 14, updatedBy: 'admin@tedix.test' });
    stripe.refuse(sub, 0);
    await message('invoice.payment_failed', sub.latest_invoice);
    expect([await grantEnd(sub), paymentMails('grace')]).toEqual([refused + 7 * DAY * 1000, ['failed']]);

    // The seven days are over: closed by the clock, one email, and the next waiting invoice does not open it again.
    await x(`UPDATE billing_subscriptions SET grace_started_at = grace_started_at - interval '8 days', grace_until = grace_until - interval '8 days', synced_at = now() - interval '2 days', paid_until = now() - interval '8 days' WHERE stripe_id = '${sub.id}'`);
    await purchases.reconcile();
    await purchases.reconcile();
    expect((await premium('grace')).tier).toBe('freemium');
    expect(paymentMails('grace')).toEqual(['failed', 'ended']);
    stripe.renewalWaits(sub);
    await message('customer.subscription.updated', sub.id);
    expect((await premium('grace')).tier).toBe('freemium');
    // Paid late: open again. A new refusal next time is a new grace period, with the new setting.
    stripe.settle(sub);
    await message('invoice.paid', sub.latest_invoice);
    expect((await premium('grace')).tier).toBe('paid');
    expect(await phase(sub)).toEqual({ phase: 'paid', since: null, until: null });
    await periodOver('grace', sub, 2 * HOUR);
    stripe.renewalWaits(sub);
    stripe.refuse(sub, 60);
    await message('invoice.payment_failed', sub.latest_invoice);
    const second = await phase(sub);
    expect(second.until - second.since).toBe(14 * DAY * 1000);
    expect(paymentMails('grace')).toEqual(['failed', 'ended', 'failed']);
    // Stripe gives up before the grace period ends: over, as Stripe says.
    sub.status = 'unpaid';
    await message('customer.subscription.updated', sub.id);
    expect((await premium('grace')).tier).toBe('freemium');
    expect(paymentMails('grace')).toEqual(['failed', 'ended', 'failed', 'ended']);
  });

  it('no grace days, a first payment that fails, and Premium from elsewhere', async () => {
    expect((await admin('post', 'settings', { graceDays: 0 })).body.data.graceDays).toBe(0);
    const { sub } = await buy('nograce');
    await periodOver('nograce', sub, 2 * HOUR);
    stripe.renewalWaits(sub);
    stripe.refuse(sub, 60);
    await message('invoice.payment_failed', sub.latest_invoice);
    expect([(await premium('nograce')).tier, paymentMails('nograce')]).toEqual(['freemium', ['ended']]);
    // The student turns renewal off: that email only.
    await post('nograce', '/me/subscription/cancel');
    expect(paymentMails('nograce')).toEqual(['ended']);
    await admin('post', 'settings', { graceDays: 7 });

    // Never paid: neither the 72 hours nor the grace period, whatever Stripe calls it.
    const r = await start('never', plan.premium);
    const first = stripe.pay(await sessionOf(r.body.data.id), { paid: false });
    for (const status of ['active', 'past_due']) {
      first.status = status;
      stripe.invoices.find((i) => i.id === first.latest_invoice).billing_reason = 'subscription_cycle';
      await message('customer.subscription.updated', first.id);
      expect((await premium('never')).tier).toBe('freemium');
    }
    expect(paymentMails('never')).toEqual([]);

    // Legacy Premium goes on when the grace period is over.
    const m = await start('mixed', plan.premium, { confirmAlreadyPremium: true });
    const bought = stripe.pay(await sessionOf(m.body.data.id));
    await status('mixed', m.body.data.id);
    await periodOver('mixed', bought, 9 * DAY);
    stripe.renewalWaits(bought);
    stripe.refuse(bought, 8 * DAY);
    await message('invoice.payment_failed', bought.latest_invoice);
    expect(await premium('mixed')).toMatchObject({ tier: 'paid', paid: { sources: ['legacy'] } });
  });

  it('the setting: whole days from 0 to 30, by the Admin role only, and recorded', async () => {
    for (const graceDays of [-1, 31, 1.5, '7', null]) expect((await admin('post', 'settings', { graceDays })).status).toBe(422);
    expect((await admin('post', 'settings', { graceDays: 3 }, 'viewer')).status).toBe(403);
    expect((await admin('get', 'settings', {}, 'viewer')).status).toBe(403);
    expect((await admin('get', 'settings')).body.data).toMatchObject({ ready: true, graceDays: 7, maxGraceDays: 30, buyingEnabled: true });
    expect((await q(`SELECT before, after FROM billing_audit_log WHERE action = 'settings.changed' ORDER BY id LIMIT 1`))[0]).toEqual({ before: { graceDays: 7 }, after: { graceDays: 14 } });
    await expect(run('down.sql', PROBLEMS)).rejects.toThrow(/A grace period is recorded/);
  });

  // ------------------------------------------------------------------ phase 5: bank disputes

  const row = async (who: string) => (await admin('get', 'subscribers')).body.data.items.find((i: any) => i.userName === who);
  const attention = async () => (await admin('get', 'subscribers?view=review')).body.data.items.map((i: any) => i.userName);
  const lastMail = (who: string) => mail.sent.filter((m) => m.to === `${who}@tedix.test`).at(-1)!;

  it('a question of the bank changes nothing and is shown to the admin; a dispute switches renewal off, Premium stays while the bank decides', async () => {
    const { sub } = await buy('asked');
    const d = stripe.dispute(sub.latest_invoice, { status: 'warning_needs_response', byCharge: true });
    expect((await message('charge.dispute.created', d.id)).status).toBe('processed');
    expect(sub.cancel_at_period_end).toBe(false);
    expect(await row('asked')).toMatchObject({ dispute: { stage: 'question', amount: '19.00', currency: 'EUR', reason: 'fraudulent' }, canTurnOff: true });
    expect(await attention()).toContain('asked');

    d.status = 'needs_response';
    await message('charge.dispute.updated', d.id);
    expect(sub).toMatchObject({ status: 'active', cancel_at_period_end: true });
    expect(await premium('asked')).toMatchObject({ tier: 'paid' });
    expect(await until('asked')).toBe(periodEnd(sub));
    expect(await subscription('asked')).toMatchObject({ state: 'cancelling', disputed: true, actions: { resume: false } });
    expect(lastMail('asked').text).toMatch(/being disputed with the bank, so renewal was turned off\. What you paid for stays yours until/);
    expect((await post('asked', '/me/subscription/resume')).body.code).toBe('RESUME_NOT_POSSIBLE');
    // The same again, and in another order: nothing more is sent.
    const sent = [stripe.changes.length, offs('asked').length];
    for (const type of ['charge.dispute.created', 'charge.dispute.funds_withdrawn', 'charge.dispute.updated']) await message(type, d.id);
    expect([stripe.changes.length, offs('asked').length]).toEqual(sent);
  });

  it('won: the student can switch renewal on again, and Tedix does not switch it off a second time', async () => {
    const { sub } = await buy('won');
    const d = stripe.dispute(sub.latest_invoice);
    await message('charge.dispute.created', d.id);
    d.status = 'won';
    await message('charge.dispute.closed', d.id);
    expect(sub.cancel_at_period_end).toBe(true);
    expect((await post('won', '/me/subscription/resume')).body.data).toMatchObject({ state: 'active', disputed: false });
    await message('charge.dispute.funds_reinstated', d.id);
    expect(sub.cancel_at_period_end).toBe(false);
    expect(await attention()).not.toContain('won');
  });

  it('lost: the Premium of exactly that payment ends, once told; "invoice paid" does not open it again; a late win does', async () => {
    const { sub } = await buy('lost2');
    const d = stripe.dispute(sub.latest_invoice, { status: 'under_review' });
    await message('charge.dispute.created', d.id);
    // The message says "closed"; Stripe says that the bank still decides.
    await message('charge.dispute.closed', d.id);
    expect((await premium('lost2')).tier).toBe('paid');
    // The exchange rate made it a little less.
    Object.assign(d, { status: 'lost', amount: 1850 });
    await message('charge.dispute.closed', d.id);
    expect((await premium('lost2')).tier).toBe('freemium');
    expect([sub.status, (await subscription('lost2')).state]).toEqual(['canceled', 'ended']);
    expect(lastMail('lost2').text).toMatch(/The bank returned the payment of 19\.00 EUR, so the paid Premium of that payment has ended/);
    const mails = mail.sent.length;
    expect(stripe.invoices.find((i) => i.id === sub.latest_invoice).status).toBe('paid');
    for (const [type, id] of [['invoice.paid', sub.latest_invoice], ['customer.subscription.updated', sub.id], ['charge.dispute.closed', d.id]]) await message(type, id);
    expect([(await premium('lost2')).tier, mail.sent.length]).toEqual(['freemium', mails]);
    // An appeal changes nothing yet; a late win gives the paid time back.
    d.status = 'appeal_under_review';
    await message('charge.dispute.updated', d.id);
    expect((await premium('lost2')).tier).toBe('freemium');
    d.status = 'won';
    await message('charge.dispute.closed', d.id);
    expect(await premium('lost2')).toMatchObject({ tier: 'paid', paid: { until: new Date(periodEnd(sub)).toISOString() } });
  });

  it('a part of the payment, an older payment, and Premium from elsewhere: only what was taken back ends', async () => {
    const { sub } = await buy('part');
    const p = stripe.dispute(sub.latest_invoice, { status: 'lost', amount: 500 });
    await message('charge.dispute.created', p.id);
    expect([(await premium('part')).tier, sub.status, sub.cancel_at_period_end]).toEqual(['paid', 'active', true]);

    const m = await start('older', plan.premium, { confirmAlreadyPremium: true });
    const old = stripe.pay(await sessionOf(m.body.data.id));
    await status('older', m.body.data.id);
    const firstInvoice = old.latest_invoice;
    stripe.renew(old, true);
    await message('invoice.paid', old.latest_invoice);
    const o = stripe.dispute(firstInvoice, { status: 'lost' });
    await message('charge.dispute.created', o.id);
    expect(await premium('older')).toMatchObject({ tier: 'paid', paid: { sources: ['subscription', 'legacy'] } });
    expect(old).toMatchObject({ status: 'active', cancel_at_period_end: true });
    // The current payment too: the subscription ends, legacy Premium stays.
    const c = stripe.dispute(old.latest_invoice, { status: 'lost' });
    await message('charge.dispute.created', c.id);
    expect(await premium('older')).toMatchObject({ tier: 'paid', paid: { sources: ['legacy'] } });
  });

  it('a dispute whose message never came is found; one that is not about our payments is ignored; Stripe down is tried again', async () => {
    const { sub } = await buy('missed');
    const d = stripe.dispute(sub.latest_invoice);
    stripe.failWrites = true;
    expect(await message('charge.dispute.created', d.id)).toMatchObject({ status: 'received' });
    expect(sub.cancel_at_period_end).toBe(false);
    expect(await q(`SELECT 1 FROM billing_disputes WHERE stripe_id = '${d.id}'`)).toEqual([]);
    stripe.failWrites = false;
    await x(`UPDATE billing_events SET status = 'failed' WHERE status = 'received'`);
    await events.check();
    expect(sub.cancel_at_period_end).toBe(true);

    const stranger = stripe.buy('cus_stranger', 'price_premium', {});
    expect((await message('charge.dispute.created', stripe.dispute(stranger.latest_invoice).id)).status).toBe('ignored');
    // While the bank decides, nothing can be bought, also when the subscription is over.
    Object.assign(sub, { status: 'canceled', ended_at: Math.floor(Date.now() / 1000) });
    await message('customer.subscription.deleted', sub.id);
    expect((await start('missed', plan.premium, { confirmAlreadyPremium: true })).body.code).toBe('PAYMENT_DISPUTED');
    // No evidence, name or card is kept.
    expect(JSON.stringify(await q('SELECT row_to_json(d)::text AS r FROM billing_disputes d'))).not.toMatch(/SECRET|https?:|@|pi_|ch_/);
  });

  // ------------------------------------------------------------------ phase 5: blocked accounts

  const users = (method: 'get' | 'post', url: string, body: object = {}) => {
    const r = http()[method](`/admin/api/app_users/${url}`).set('Authorization', `Bearer ${tokens.admin}`);
    return method === 'post' ? r.send(body) : r;
  };

  it('blocking asks what happens to the renewal; off keeps the paid time; unblocking does not switch it on', async () => {
    const { sub } = await buy('blocked');
    expect((await users('get', `${ids.blocked}`)).body.data.renewal).toMatchObject({ plan: 'Premium', amount: '19.00', currency: 'EUR' });
    const no = await users('post', `${ids.blocked}/suspend`, { until: null });
    expect([no.status, Object.keys(no.body.errors)]).toEqual([422, ['renewal']]);
    expect((await users('get', `${ids.blocked}`)).body.data.state).toBe('active');

    const r = await users('post', `${ids.blocked}/suspend`, { until: null, renewal: 'off' });
    expect(r.body.data).toMatchObject({ state: 'suspended', renewal: null });
    expect(r.body.data.renewalWarning).toBeUndefined();
    expect(sub).toMatchObject({ status: 'active', cancel_at_period_end: true });
    expect(await grantEnd(sub)).toBe(periodEnd(sub));
    expect(lastMail('blocked').text).toMatch(/Your account is blocked, so renewal was turned off\. What you paid for stays yours until/);
    expect(await row('blocked')).toMatchObject({ accountBlocked: true, canTurnOff: false, state: 'cancelling' });
    expect(await q(`SELECT actor_type, action FROM billing_audit_log WHERE account_id = ${ids.blocked} AND action LIKE 'account_blocked%'`)).toEqual([{ actor_type: 'admin', action: 'account_blocked.renewal_off' }]);

    await users('post', `${ids.blocked}/reactivate`);
    expect(sub.cancel_at_period_end).toBe(true);
    tokens.blocked = (await http().post('/api/v1/auth/login').send({ email: 'blocked@tedix.test', password: 'secret123' })).body.data.accessToken;
    expect((await post('blocked', '/me/subscription/resume')).body.data.state).toBe('active');
  });

  it('kept: nothing changes in Stripe, an admin can switch it off later; without a subscription nothing is asked', async () => {
    const { sub } = await buy('pause');
    expect((await users('post', `${ids.pause}/suspend`, { until: null, renewal: 'keep' })).status).toBe(200);
    expect(sub.cancel_at_period_end).toBe(false);
    expect(await attention()).toContain('pause');
    const item = await row('pause');
    expect((await admin('post', `subscribers/${item.id}/renewal-off`, {}, 'viewer')).status).toBe(403);
    expect((await admin('post', `subscribers/${item.id}/renewal-off`)).body.data).toEqual({ done: true });
    expect(sub.cancel_at_period_end).toBe(true);
    expect(lastMail('pause').text).toMatch(/Tedix turned renewal off for you/);
    expect((await admin('post', `subscribers/${item.id}/renewal-off`)).status).toBe(409);
    expect((await admin('post', 'subscribers/999999/renewal-off')).status).toBe(404);
    expect(await attention()).not.toContain('pause');
    expect((await users('post', `${ids.byadmin}/suspend`, { until: null })).status).toBe(200);
  });

  it('Stripe down while blocking: blocked at once, and the renewal goes off as soon as Stripe answers', async () => {
    const { sub } = await buy('outage');
    stripe.failWrites = true;
    const r = await users('post', `${ids.outage}/suspend`, { until: null, renewal: 'off' });
    expect(r.body.data).toMatchObject({ state: 'suspended', renewalWarning: expect.stringMatching(/as soon as Stripe answers/) });
    expect(sub.cancel_at_period_end).toBe(false);
    expect(await row('outage')).toMatchObject({ renewalOffPending: true, canTurnOff: false });
    expect(await attention()).toContain('outage');
    await events.check();
    expect(sub.cancel_at_period_end).toBe(false);
    stripe.failWrites = false;
    await events.check();
    expect(sub.cancel_at_period_end).toBe(true);
    expect(await row('outage')).toMatchObject({ renewalOffPending: false });
    expect(offs('outage')).toEqual(['off']);
  });

  it('an open payment page of a blocked account is closed', async () => {
    const page = (await start('paying', plan.premium)).body.data;
    await users('post', `${ids.paying}/suspend`, { until: null });
    expect(stripe.sessions.find((s) => s.form.client_reference_id === page.id).status).toBe('expired');
    await expect(run('down.sql', DISPUTES)).rejects.toThrow(/nothing was changed/);
  });

  // ------------------------------------------------------------------ phase 6: a higher price

  const change = (method: 'get' | 'post', url = '', body: object = {}, who = 'admin') => admin(method, `price-changes${url}`, body, who);
  /** The renewal of a subscription is `days` away: in Stripe, in Tedix, and in the question already asked. */
  const renewsIn = async (who: string, sub: any, days: number) => {
    const item = sub.items.data[0];
    const end = Math.floor(Date.now() / 1000 + days * DAY);
    Object.assign(item, { current_period_start: end - 365 * DAY, current_period_end: end });
    await x(`UPDATE billing_price_answers SET effective_at = to_timestamp(${end}), answer_by = to_timestamp(${end - DAY}) WHERE status IN ('asked', 'accepted', 'declined') AND subscription_id = (SELECT id FROM billing_subscriptions WHERE stripe_id = '${sub.id}')`);
    await message('customer.subscription.updated', sub.id);
  };
  const about = async (who: string) => (await subscription(who)).priceChange;
  const reply = async (who: string, what: 'accept' | 'decline', more: object = {}) => {
    const q = await about(who);
    return post(who, `/me/subscription/price-change/${what}`, { id: q.id, newAmount: q.newAmount, currency: q.currency, ...more });
  };
  const priceMails = (who: string) => mail.sent.filter((m) => m.to === `${who}@tedix.test` && /new (price|Tedix Premium price)/.test(m.subject)).map((m) => (/^Reminder/.test(m.subject) ? 'reminder' : /answer is needed/.test(m.subject) ? 'notice' : 'answer'));
  const priceOf = (sub: any) => sub.items.data[0].price.id;
  const invoiceCount = () => stripe.invoices.length;
  const subs: Record<string, any> = {};
  let running = 0;

  it('db change 035: before it nothing is asked; it changes nobody and only runs once', async () => {
    expect((await change('get')).body.data).toMatchObject({ ready: false, options: [] });
    expect((await change('post')).status).toBe(503);
    expect((await post('ana', '/me/subscription/price-change/accept', { id: 1, newAmount: '25.00', currency: 'EUR' })).body.code).toBe('NO_SUBSCRIPTION');
    for (const who of ['yes', 'no', 'silent', 'minds', 'pdown', 'near', 'pfight', 'pmail']) subs[who] = (await buy(who)).sub;
    const before = [await q('SELECT * FROM accounts ORDER BY id'), await q('SELECT * FROM billing_subscriptions ORDER BY id')];
    await run('up.sql', PRICES);
    await expect(run('up.sql', PRICES)).rejects.toThrow(/already applied/);
    await run('down.sql', PRICES);
    await run('up.sql', PRICES);
    expect([await q('SELECT * FROM accounts ORDER BY id'), await q('SELECT * FROM billing_subscriptions ORDER BY id')]).toEqual(before);
    expect((await change('get')).body.data).toMatchObject({ ready: true, options: [], changes: [] });
    expect(await about('yes')).toBeNull();
  });

  it('a price change needs a higher price on sale, of the same product and period, and the admin; starting it touches nothing in Stripe', async () => {
    const product = stripe.prices.find((p) => p.id === 'price_premium').product;
    // The new price is made in Admin: like the old one, with another amount.
    const make = (id: number, amount: unknown, more: object = {}, who = 'admin') => admin('post', `prices/${id}/new-amount`, { amount, currentPassword: 'secret123', ...more }, who);
    const made = stripe.prices.length;
    for (const amount of ['25.5', '-25.00', '0.19', '0.00', 'abc', 25, undefined]) expect([amount, (await make(plan.premium, amount)).status]).toEqual([amount, 422]);
    expect((await make(plan.premium, '25.00', { currentPassword: 'wrong' })).status).toBe(422);
    expect((await make(plan.premium, '25.00', {}, 'viewer')).status).toBe(403);
    expect((await make(plan.zero, '25.00')).status).toBe(422);
    expect((await make(999_999, '25.00')).status).toBe(404);
    expect((await make(plan.premium, '19.00')).status).toBe(409);
    expect(stripe.prices.length).toBe(made);
    const created = await make(plan.premium, '25,00');
    expect(created.body.data).toMatchObject({ read: true });
    expect(stripe.prices.at(-1)).toMatchObject({ product, unit_amount: 2500, currency: 'eur', active: true, recurring: { interval: 'year', interval_count: 1 } });
    expect(created.body.data.catalogue.products.flatMap((p: any) => p.prices).find((p: any) => p.amount === '25.00')).toMatchObject({ status: 'review', canPublish: true });
    expect((await make(plan.premium, '25.00')).status).toBe(409);
    expect(priceOf(subs.yes)).toBe('price_premium');
    // A fixed name for the steps below.
    stripe.prices.at(-1).id = 'price_25';
    await x(`UPDATE billing_prices SET stripe_id = 'price_25' WHERE unit_amount = 2500`);
    stripe.price('price_month', product, 2600, { recurring: { interval: 'month', interval_count: 1, trial_period_days: null, usage_type: 'licensed' } });
    await admin('post', 'catalogue/sync');
    const all = async () => (await admin('get', 'catalogue')).body.data.products.flatMap((p: any) => p.prices);
    const publish = async (p: any) => admin('post', `prices/${p.id}/publish`, { currentPassword: 'secret123', seen: { unitAmount: p.unitAmount, currency: p.currency, interval: p.interval, intervalCount: p.intervalCount } });
    const find = async (id: string) => (await all()).find((p: any) => p.stripeId === id);
    plan.p25 = (await find('price_25')).id;
    const body = { fromPriceId: plan.premium, toPriceId: plan.p25, noticeDays: 30, noAnswer: 'end', seen: { from: 1900, to: 2500 }, currentPassword: 'secret123' };
    expect((await change('post', '', body)).status).toBe(422);
    await admin('post', `prices/${plan.premium}/take-off-sale`);
    expect((await publish(await find('price_25'))).status).toBe(200);
    expect((await publish(await find('price_month'))).status).toBe(200);
    expect((await data('mutt', '/billing/plans')).plans.map((p: any) => p.amount)).toEqual(['26.00', '25.00', '0.00']);

    const [o, ...others] = (await change('get')).body.data.options;
    expect(others).toEqual([]);
    expect(o).toMatchObject({ fromPriceId: plan.premium, toPriceId: plan.p25, currentAmount: '19.00', newAmount: '25.00', seen: { from: 1900, to: 2500 } });
    expect(o.example.end).toMatch(/You pay it only if you accept it.*is not renewed and nothing is charged/);
    expect(o.example.keep).toMatch(/you go on paying 19\.00 EUR per year/);

    const month = (await find('price_month')).id;
    for (const bad of [{ toPriceId: month }, { fromPriceId: plan.zero }, { fromPriceId: plan.p25, toPriceId: plan.premium }, { noticeDays: 29 }, { noticeDays: 91 }, { noAnswer: undefined }, { seen: {} }, { currentPassword: 'wrong' }]) expect([bad, (await change('post', '', { ...body, ...bad })).status]).toEqual([bad, 422]);
    expect((await change('post', '', { ...body, seen: { from: 1900, to: 2600 } })).status).toBe(409);
    expect((await change('post', '', body, 'viewer')).status).toBe(403);
    expect((await change('get', '', {}, 'viewer')).status).toBe(403);
    await admin('post', `prices/${month}/take-off-sale`);

    const [writes, mails] = [stripe.writes.length, mail.sent.length];
    const r = await change('post', '', body);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ options: [], changes: [{ status: 'running', noticeDays: 30, noAnswer: 'end', startedBy: 'admin@tedix.test' }] });
    running = r.body.data.changes[0].id;
    expect((await change('post', '', body)).status).toBe(409);
    // Every renewal is a year away: nobody is told yet.
    await events.check();
    expect([stripe.writes.length, mail.sent.length]).toEqual([writes, mails]);
  });

  it('the notice: 30 to 37 days before the renewal, once, with both prices, the date and what happens without an answer', async () => {
    for (const who of ['yes', 'no', 'silent', 'minds', 'pdown', 'pfight']) await renewsIn(who, subs[who], 35);
    // Too near when the change starts: this renewal keeps the old price.
    await renewsIn('near', subs.near, 20);
    const writes = stripe.writes.length;
    await events.check();
    await events.check();
    expect(['yes', 'no', 'silent', 'minds', 'pdown', 'pfight', 'near'].map((w) => priceMails(w).length)).toEqual([1, 1, 1, 1, 1, 1, 0]);
    const m = lastMail('yes');
    expect(m.text).toMatch(/Today you pay 19\.00 EUR per year for Premium\. From \d+ \w+ \d+ the price is 25\.00 EUR per year\. You pay it only if you accept it, by/);
    expect(m.text).toContain('https://app.tedix.test/Subscription');
    // The link opens the page and answers nothing.
    expect(m.text).not.toMatch(/accept=|answer=|token/);
    const question = await about('yes');
    expect(question).toMatchObject({ state: 'asked', currentAmount: '19.00', newAmount: '25.00', currency: 'EUR', from: new Date(periodEnd(subs.yes)).toISOString(), withoutAnswer: 'renewal_off', pending: false, actions: { accept: true, decline: true } });
    expect(m.text).toContain(question.text);
    expect(await about('near')).toBeNull();
    expect(stripe.writes.length).toBe(writes);
    stripe.renew(subs.near, true);
    await message('invoice.paid', subs.near.latest_invoice);
    expect((await subscription('near')).plan.amount).toBe('19.00');
  });

  it('a yes counts for the amount shown and for the own question only', async () => {
    const mine = await about('yes');
    for (const [more, code] of [[{ newAmount: '19.00' }, 'PRICE_CHANGE_DIFFERENT'], [{ newAmount: '26.00' }, 'PRICE_CHANGE_DIFFERENT'], [{ currency: 'RON' }, 'PRICE_CHANGE_DIFFERENT'], [{ id: (await about('no')).id }, 'NOT_FOUND'], [{ id: 999_999 }, 'NOT_FOUND'], [{ priceId: 'price_1' }, 'VALIDATION_FAILED'], [{ newAmount: undefined }, 'VALIDATION_FAILED']] as const) expect([more, (await reply('yes', 'accept', more)).body.code]).toEqual([more, code]);
    expect(await about('yes')).toEqual(mine);
    expect(priceOf(subs.yes)).toBe('price_premium');
  });

  it('accepted: nothing is charged now, the date stays, the next renewal costs the new price, and the proof is kept', async () => {
    const [invoices, end] = [invoiceCount(), periodEnd(subs.yes)];
    const statement = (await about('yes')).statement;
    expect(statement).toMatch(/^I agree to pay 25\.00 EUR per year for Premium from \d+ \w+ \d+, instead of 19\.00 EUR per year\.$/);
    const r = await reply('yes', 'accept');
    expect(r.body.data).toMatchObject({ state: 'active', plan: { amount: '19.00' }, priceChange: { state: 'accepted', pending: false, actions: { accept: false, decline: true } } });
    expect([priceOf(subs.yes), invoiceCount(), periodEnd(subs.yes)]).toEqual(['price_25', invoices, end]);
    expect(priceMails('yes')).toEqual(['notice', 'answer']);
    const changes = stripe.changes.length;
    await reply('yes', 'accept');
    await message('customer.subscription.updated', subs.yes.id);
    expect([stripe.changes.length, priceMails('yes').length, await attention()]).toEqual([changes, 2, expect.not.arrayContaining(['yes'])]);
    expect(await until('yes')).toBe(end + RENEWAL_CHECK_MS);
    const [proof] = await q(`SELECT actor_type, account_id, after FROM billing_audit_log WHERE action = 'price_change.accepted'`);
    expect(proof).toMatchObject({ actor_type: 'student', account_id: BigInt(ids.yes), after: { oldAmount: 1900, newAmount: 2500, currency: 'eur', statement } });
    // Off and on again: at the price agreed to.
    await post('yes', '/me/subscription/cancel');
    await post('yes', '/me/subscription/resume');
    expect(lastMail('yes').text).toMatch(/The next charge is 25\.00 EUR/);

    stripe.renew(subs.yes, true);
    await message('invoice.paid', subs.yes.latest_invoice);
    expect(stripe.invoices.at(-1)).toMatchObject({ total: 2500, status: 'paid' });
    expect(await subscription('yes')).toMatchObject({ state: 'active', plan: { amount: '25.00' } });
    expect(await until('yes')).toBe(periodEnd(subs.yes) + RENEWAL_CHECK_MS);
    expect(await attention()).not.toContain('yes');
  });

  it('declined: the renewal goes off, paid time stays, and only a yes switches it on again', async () => {
    const r = await reply('no', 'decline');
    expect(r.body.data).toMatchObject({ state: 'cancelling', priceChange: { state: 'declined', actions: { accept: true } }, actions: { resume: false } });
    expect([priceOf(subs.no), subs.no.cancel_at_period_end]).toEqual(['price_premium', true]);
    expect(lastMail('no').text).toMatch(/You did not accept the new price, so renewal was turned off\. What you paid for stays yours until/);
    expect((await post('no', '/me/subscription/resume')).body.code).toBe('PRICE_ANSWER_NEEDED');
    expect(subs.no.cancel_at_period_end).toBe(true);
    // One request, so that it never renews at the old price or without the yes.
    const changes = stripe.changes.length;
    expect((await reply('no', 'accept')).body.data).toMatchObject({ state: 'active', priceChange: { state: 'accepted' } });
    expect([priceOf(subs.no), subs.no.cancel_at_period_end, stripe.changes.length]).toEqual(['price_25', false, changes + 1]);
  });

  it('a yes taken back: never charged more, also when the old price is archived in Stripe', async () => {
    await reply('minds', 'accept');
    expect((await reply('minds', 'decline')).body.data).toMatchObject({ state: 'cancelling', priceChange: { state: 'declined' } });
    expect([priceOf(subs.minds), subs.minds.cancel_at_period_end]).toEqual(['price_premium', true]);
    await reply('minds', 'accept');
    stripe.prices.find((p) => p.id === 'price_premium').active = false;
    await reply('minds', 'decline');
    expect([priceOf(subs.minds), subs.minds.cancel_at_period_end]).toEqual(['price_25', true]);
    expect(await about('minds')).toMatchObject({ state: 'declined', pending: false });
    expect(await attention()).not.toContain('minds');
    expect((await post('minds', '/me/subscription/resume')).body.code).toBe('PRICE_ANSWER_NEEDED');
    // Somebody switches the renewal on in the Stripe Dashboard: an admin is told, there is no yes.
    Object.assign(subs.minds, { cancel_at_period_end: false, cancel_at: null });
    await message('customer.subscription.updated', subs.minds.id);
    expect(await attention()).toContain('minds');
    expect((await premium('minds')).tier).toBe('paid');
    stripe.prices.find((p) => p.id === 'price_premium').active = true;
  });

  it('no answer: reminders 14 and 3 days before, then the renewal goes off and nothing is charged', async () => {
    await renewsIn('silent', subs.silent, 13);
    await events.check();
    await events.check();
    expect(priceMails('silent')).toEqual(['notice', 'reminder']);
    await renewsIn('silent', subs.silent, 2.5);
    await events.check();
    await events.check();
    expect(priceMails('silent')).toEqual(['notice', 'reminder', 'reminder']);
    expect(subs.silent.cancel_at_period_end).toBe(false);
    await renewsIn('silent', subs.silent, 0.9);
    await events.check();
    expect(subs.silent).toMatchObject({ status: 'active', cancel_at_period_end: true });
    expect([priceOf(subs.silent), (await premium('silent')).tier]).toEqual(['price_premium', 'paid']);
    expect(await about('silent')).toMatchObject({ state: 'no_answer', actions: { accept: true, decline: false } });
    expect(lastMail('silent').text).toMatch(/You did not answer about the new price, so renewal was turned off/);
    expect(priceMails('silent').length).toBe(3);
  });

  it('Stripe down: the yes is saved and done later; when the renewal comes first it costs the old price, and is asked again next time', async () => {
    stripe.failWrites = true;
    expect((await reply('pdown', 'accept')).body.data.priceChange).toMatchObject({ state: 'accepted', pending: true });
    expect([priceOf(subs.pdown), priceMails('pdown')]).toEqual(['price_premium', ['notice']]);
    await events.check();
    expect((await change('get')).body.data.changes[0].problems).toBe(1);
    expect((await change('get', `/${running}/answers`)).body.data.items[0]).toMatchObject({ userName: 'pdown', pending: true, problem: 'simulated', statement: expect.stringMatching(/^I agree/) });
    // The student turns renewal off meanwhile: the late yes must not switch it on again.
    Object.assign(subs.pdown, { cancel_at_period_end: true, cancel_at: subs.pdown.items.data[0].current_period_end });
    await post('pdown', '/me/subscription/cancel');
    stripe.failWrites = false;
    await events.check();
    expect([priceOf(subs.pdown), subs.pdown.cancel_at_period_end]).toEqual(['price_25', true]);

    stripe.failWrites = true;
    await reply('pfight', 'accept');
    stripe.renew(subs.pfight, true);
    stripe.failWrites = false;
    await events.check();
    expect(priceOf(subs.pfight)).toBe('price_premium');
    expect(stripe.invoices.at(-1)).toMatchObject({ total: 1900 });
    expect(await subscription('pfight')).toMatchObject({ state: 'active', plan: { amount: '19.00' }, priceChange: null });
    await renewsIn('pfight', subs.pfight, 36);
    await events.check();
    expect(await about('pfight')).toMatchObject({ state: 'asked' });
    const d = stripe.dispute(subs.pfight.latest_invoice);
    await message('charge.dispute.created', d.id);
    expect((await reply('pfight', 'accept')).body.code).toBe('RESUME_NOT_POSSIBLE');
    expect(priceOf(subs.pfight)).toBe('price_premium');
  });

  it('the new price without a yes, set in the Stripe Dashboard: shown to an admin, and its payment gives nothing by itself', async () => {
    const s = subs.near;
    s.items.data[0].price = { ...s.items.data[0].price, id: 'price_25', unit_amount: 2500 };
    await message('customer.subscription.updated', s.id);
    const end = await until('near');
    stripe.renew(s, true);
    await message('invoice.paid', s.latest_invoice);
    expect(await attention()).toContain('near');
    expect(await until('near')).toBe(end);
  });

  it('a notice that cannot be sent is no notice: tried again, and the old price stays when it is too late', async () => {
    await renewsIn('pmail', subs.pmail, 34);
    const send = jest.spyOn(mail, 'sendTemplate').mockResolvedValue(false);
    await events.check();
    expect(await about('pmail')).toBeNull();
    send.mockRestore();
    await events.check();
    expect(priceMails('pmail')).toEqual([]);
    await x(`UPDATE billing_price_answers SET notice_tried_at = now() - interval '2 hours' WHERE status = 'preparing'`);
    await events.check();
    expect([priceMails('pmail'), (await about('pmail')).state]).toEqual([['notice'], 'asked']);
  });

  it('stopped: who has not answered keeps the old price, who agreed keeps the agreement', async () => {
    expect((await change('post', `/${running}/stop`, {}, 'viewer')).status).toBe(403);
    const r = await change('post', `/${running}/stop`);
    expect(r.body.data.changes[0]).toMatchObject({ status: 'stopped', counts: { stopped: 2, accepted: 3, declined: 1, no_answer: 1 } });
    expect((await change('post', `/${running}/stop`)).status).toBe(409);
    expect(await about('pmail')).toBeNull();
    const changes = stripe.changes.length;
    await renewsIn('pmail', subs.pmail, 0.5);
    await events.check();
    expect([stripe.changes.length, subs.pmail.cancel_at_period_end, priceOf(subs.no)]).toEqual([changes, false, 'price_25']);
    await expect(run('down.sql', PRICES)).rejects.toThrow(/nothing was changed/);
  });

  it('the other choice, the old price stays: a no and silence change nothing, and nobody is asked twice', async () => {
    await admin('post', `prices/${plan.p25}/take-off-sale`);
    const old = (await admin('get', 'catalogue')).body.data.products.flatMap((p: any) => p.prices).find((p: any) => p.id === plan.premium);
    await admin('post', `prices/${old.id}/publish`, { currentPassword: 'secret123', seen: { unitAmount: 1900, currency: 'eur', interval: 'year', intervalCount: 1 } });
    for (const who of ['keep1', 'keep2', 'pstop']) subs[who] = (await buy(who)).sub;
    await admin('post', `prices/${old.id}/take-off-sale`);
    await admin('post', `prices/${plan.p25}/publish`, { currentPassword: 'secret123', seen: { unitAmount: 2500, currency: 'eur', interval: 'year', intervalCount: 1 } });
    expect((await change('post', '', { fromPriceId: plan.premium, toPriceId: plan.p25, noticeDays: 30, noAnswer: 'keep', seen: { from: 1900, to: 2500 }, currentPassword: 'secret123' })).status).toBe(200);
    for (const who of ['keep1', 'keep2', 'pstop']) await renewsIn(who, subs[who], 33);
    await events.check();

    expect((await reply('keep1', 'decline')).body.data).toMatchObject({ state: 'active', priceChange: { state: 'declined', withoutAnswer: 'price_stays' } });
    await reply('pstop', 'accept');
    expect(priceOf(subs.pstop)).toBe('price_25');
    expect((await reply('pstop', 'decline')).body.data).toMatchObject({ state: 'active', priceChange: { state: 'declined' } });
    expect([priceOf(subs.pstop), subs.pstop.cancel_at_period_end]).toEqual(['price_premium', false]);
    expect(lastMail('pstop').text).toMatch(/Your price stays 19\.00 EUR/);
    // The old price is gone in Stripe: renewal off, never the new price.
    await reply('pstop', 'accept');
    stripe.prices.find((p) => p.id === 'price_premium').active = false;
    await reply('pstop', 'decline');
    expect([priceOf(subs.pstop), subs.pstop.cancel_at_period_end]).toEqual(['price_25', true]);
    expect(lastMail('pstop').text).toMatch(/The old price is no longer available, so renewal was turned off/);
    expect((await post('pstop', '/me/subscription/resume')).body.code).toBe('PRICE_ANSWER_NEEDED');

    await renewsIn('keep2', subs.keep2, 0.9);
    await events.check();
    expect([(await about('keep2')).state, subs.keep2.cancel_at_period_end, priceOf(subs.keep2)]).toEqual(['no_answer', false, 'price_premium']);
    for (const who of ['keep1', 'keep2']) {
      stripe.renew(subs[who], true);
      await message('invoice.paid', subs[who].latest_invoice);
      await renewsIn(who, subs[who], 33);
    }
    await events.check();
    expect(['keep1', 'keep2'].map((w) => priceMails(w).filter((m) => m === 'notice').length)).toEqual([1, 1]);
    expect((await subscription('keep1')).plan.amount).toBe('19.00');
    // Nothing of a card, a link or a key is kept with the answers.
    expect(JSON.stringify(await q('SELECT row_to_json(r)::text AS r FROM billing_price_answers r'))).not.toMatch(/SECRET|https?:|@|cus_|pm_/);
  });

  // ------------------------------------------------------------------ subscriptions of the previous (Rails) app

  const sellInRails = async (who: string, o: { customer?: string; days?: number; stripeId?: string } = {}) => {
    const s = stripe.buy(o.customer ?? `cus_${who}`, 'price_premium', {});
    const end = new Date(Date.now() + (o.days ?? 300) * DAY * 1000);
    Object.assign(s.items.data[0], { current_period_end: Math.floor(end.getTime() / 1000), current_period_start: Math.floor(end.getTime() / 1000) - 365 * DAY });
    await x(`INSERT INTO bx_block_stripe_integration_subscriptions (plan_id, account_id, active, auto_renewal, stripe_id, status, start_date, end_date, created_at, updated_at)
      VALUES (8, ${ids[who]}, true, true, '${o.stripeId ?? s.id}', 'active', CURRENT_DATE, '${end.toISOString().slice(0, 10)}', ${now}, ${now})`);
    return s;
  };
  const railsRow = async (who: string) => (await q(`SELECT status, auto_renewal, end_date::text AS end_date FROM bx_block_stripe_integration_subscriptions WHERE account_id = ${ids[who]} ORDER BY id DESC LIMIT 1`))[0];
  const paidFlag = async (who: string) => (await q(`SELECT payment_premium AS p FROM accounts WHERE id = ${ids[who]}`))[0].p;

  it('a Rails subscriber: sees it, keeps Premium, cannot buy a second one, and can switch the renewal off and on', async () => {
    await x(`INSERT INTO bx_block_stripe_integration_plans (id, name, price_cents, interval, interval_count, active, stripe_price_id, stripe_product_id, created_at, updated_at) VALUES (8, 'Premium', 19, 1, 1, true, 'price_premium', 'prod_premium', ${now}, ${now}) ON CONFLICT (id) DO UPDATE SET stripe_price_id = 'price_premium'`);
    stripe.prices.find((p) => p.id === 'price_premium').active = true;
    const s = await sellInRails('rails');
    const seen = await subscription('rails');
    expect(seen).toMatchObject({ state: 'active', previousApp: true, plan: { name: 'Premium', amount: '19.00' }, actions: { cancel: true, resume: false, changeCard: false } });
    expect(seen.renewsAt.slice(0, 10)).toBe((await railsRow('rails')).end_date);
    expect((await start('rails', plan.p25, { confirmAlreadyPremium: true })).body.code).toBe('SUBSCRIPTION_EXISTS');

    const end = (await railsRow('rails')).end_date;
    expect((await post('rails', '/me/subscription/cancel')).body.data).toMatchObject({ state: 'cancelling', previousApp: true, actions: { cancel: false, resume: true } });
    expect(s.cancel_at_period_end).toBe(true);
    expect(await railsRow('rails')).toEqual({ status: 'active', auto_renewal: false, end_date: end });
    expect(await premium('rails')).toMatchObject({ tier: 'paid' });
    expect(lastMail('rails').text).toMatch(/What you paid for stays yours until .*Nothing more will be charged/);
    const mails = mail.sent.length;
    await post('rails', '/me/subscription/cancel');
    expect(mail.sent.length).toBe(mails);
    expect((await post('rails', '/me/subscription/resume')).body.data.state).toBe('active');
    expect([s.cancel_at_period_end, (await railsRow('rails')).auto_renewal]).toEqual([false, true]);
  });

  it('a Rails subscription that is not in this Stripe account, or of another customer, is never changed', async () => {
    const foreign = await sellInRails('rfake', { customer: 'cus_stranger' });
    expect((await subscription('rfake')).state).toBe('active');
    for (const what of ['cancel', 'resume']) expect((await post('rfake', `/me/subscription/${what}`)).body.code).toBe('PREVIOUS_APP_SUBSCRIPTION');
    await message('customer.subscription.updated', foreign.id);
    expect(foreign.cancel_at_period_end).toBe(false);
    expect((await railsRow('rfake')).auto_renewal).toBe(true);
    expect(await premium('rfake')).toMatchObject({ tier: 'paid' });
  });

  it('Rails switched off: a renewal is confirmed with Stripe and moves the end later, never earlier; nothing ever takes the Premium away', async () => {
    const s = await sellInRails('rgift', { days: 0 });
    // With a gift the account is counted from its records, so a missed renewal would end Premium.
    expect((await admin('post', 'premium', { account: 'rgift@tedix.test', until: new Date(Date.now() + 2 * DAY * 1000).toISOString().slice(0, 10), reason: 'Test gift' })).status).toBe(200);
    const before = (await railsRow('rgift')).end_date;
    stripe.renewalWaits(s);
    await message('customer.subscription.updated', s.id);
    expect((await railsRow('rgift')).end_date).toBe(before);
    stripe.settle(s);
    await message('invoice.paid', s.latest_invoice);
    const later = (await railsRow('rgift')).end_date;
    expect(later).toBe(new Date(periodEnd(s)).toISOString().slice(0, 10));
    expect(later > before).toBe(true);
    // A message that never came: found by the regular check.
    await x(`UPDATE bx_block_stripe_integration_subscriptions SET end_date = CURRENT_DATE - 1 WHERE account_id = ${ids.rgift}`);
    await events.check();
    expect((await railsRow('rgift')).end_date).toBe(later);
    expect(await premium('rgift')).toMatchObject({ tier: 'paid', paid: { sources: ['subscription', 'gift'] } });

    // Over in Stripe: no longer renews, but the end, the status and the Premium of the student stay as Rails leaves them.
    const r = stripe.subscriptions.find((i) => i.customer === 'cus_rails');
    const end = (await railsRow('rails')).end_date;
    Object.assign(r, { status: 'canceled', ended_at: 1 });
    await message('customer.subscription.deleted', r.id);
    expect(await railsRow('rails')).toEqual({ status: 'active', auto_renewal: false, end_date: end });
    await x(`UPDATE bx_block_stripe_integration_subscriptions SET end_date = CURRENT_DATE - 5 WHERE account_id = ${ids.rails}`);
    await events.check();
    await app.get(PremiumGrantsService).syncDue();
    expect([await paidFlag('rails'), (await premium('rails')).tier]).toEqual([true, 'paid']);
  });

  it('Admin compares them with Stripe: it shows what is different and corrects nothing', async () => {
    const rows = await q('SELECT * FROM bx_block_stripe_integration_subscriptions ORDER BY id');
    const writes = stripe.writes.length;
    const r = (await admin('post', 'previous-app/compare')).body.data;
    const of = (who: string) => r.items.find((i: any) => i.userName === who);
    expect(of('rgift')).toMatchObject({ premium: true, problems: [], stripe: { status: 'active', amount: '19.00' } });
    expect(of('rails').problems[0]).toMatch(/Stripe says "canceled"/);
    expect(of('rfake').problems[0]).toMatch(/Not found in this Stripe account/);
    expect(r.mode).toBe('test');
    expect([stripe.writes.length, await q('SELECT * FROM bx_block_stripe_integration_subscriptions ORDER BY id')]).toEqual([writes, rows]);
    expect((await admin('get', 'previous-app')).body.data.items.length).toBe(r.items.length);
    // Premium from before only: a purchase or a gift here also sets payment_premium.
    const [{ n }] = await q<{ n: bigint }>(`SELECT COUNT(*) AS n FROM accounts a WHERE payment_premium AND status IS DISTINCT FROM 2 AND EXISTS (SELECT 1 FROM premium_grants g WHERE g.account_id = a.id AND g.source = 'subscription' AND g.ended_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM premium_grants g WHERE g.account_id = a.id AND g.source = 'legacy')`);
    const [{ all }] = await q<{ all: bigint }>('SELECT COUNT(*) AS all FROM accounts WHERE payment_premium AND status IS DISTINCT FROM 2');
    expect(Number(n)).toBeGreaterThan(0);
    expect(r.legacyPremium).toBeLessThanOrEqual(Number(all) - Number(n));
    for (const url of ['previous-app', 'premium', 'history']) expect((await admin('get', url, {}, 'viewer')).status).toBe(403);
  });

  // ------------------------------------------------------------------ the rest of Admin

  it('gifts: given with a reason and an end, told to the student, ended by an admin; a subscription and legacy Premium are not touched', async () => {
    const day = (n: number) => new Date(Date.now() + n * DAY * 1000).toISOString().slice(0, 10);
    const ok = { account: 'gifted', until: day(30), reason: 'Winner of the school day' };
    for (const bad of [{ account: 'nobody' }, { account: '' }, { until: day(-2) }, { until: '2027-02-31' }, { until: 'soon' }, { until: undefined }, { until: '2099-01-01' }, { reason: 'x' }]) expect([bad, (await admin('post', 'premium', { ...ok, ...bad })).status]).toEqual([bad, 422]);
    expect((await admin('post', 'premium', ok, 'viewer')).status).toBe(403);
    expect((await admin('post', 'premium', ok)).status).toBe(200);
    expect(await premium('gifted')).toMatchObject({ tier: 'paid', paid: { sources: ['gift'], until: `${day(30)}T23:59:59.000Z` } });
    expect(lastMail('gifted').text).toMatch(/a gift from Tedix\. You pay nothing and nothing renews/);
    expect((await admin('post', 'premium', ok)).status).toBe(409);
    const items = (await admin('get', 'premium?search=gifted')).body.data.items;
    expect(items).toMatchObject([{ userName: 'gifted', source: 'gift', state: 'active', canEnd: true, reason: ok.reason }]);
    expect((await admin('post', `premium/${items[0].id}/end`, {})).status).toBe(422);
    expect((await admin('post', `premium/${items[0].id}/end`, { reason: 'Given by mistake' })).status).toBe(200);
    expect((await premium('gifted')).tier).toBe('freemium');
    expect((await admin('post', `premium/${items[0].id}/end`, { reason: 'Given by mistake' })).status).toBe(409);
    for (const source of ['subscription', 'legacy']) {
      const [g] = (await admin('get', `premium?source=${source}`)).body.data.items;
      expect([source, g.source, g.canEnd, (await admin('post', `premium/${g.id}/end`, { reason: 'Not allowed' })).status]).toEqual([source, source, false, 409]);
    }
    expect((await admin('post', 'premium/999999/end', { reason: 'Nothing there' })).status).toBe(404);
  });

  it('one subscriber: everything about it, search and filter, read again from Stripe, and the history', async () => {
    const list = async (query: string) => (await admin('get', `subscribers?${query}`)).body.data.items.map((i: any) => i.userName);
    expect(await list('search=pstop')).toEqual(['pstop']);
    expect(await list(`search=${subs.yes.id}`)).toEqual(['yes']);
    expect(await list('search=%25')).toEqual([]);
    expect(await list('state=constructor')).toEqual(await list(''));
    expect(await list('state=payment_problem&search=yes')).toEqual([]);
    const id = (await admin('get', 'subscribers?search=yes@')).body.data.items[0].id;
    const one = (await admin('get', `subscribers/${id}`)).body.data;
    expect(one).toMatchObject({ subscription: { userName: 'yes', plan: { amount: '25.00' } }, premium: { tier: 'paid', sources: [{ source: 'subscription', active: true }] }, priceQuestions: [{ status: 'accepted', newAmount: '25.00' }] });
    expect(one.invoices.map((i: any) => i.amount)).toEqual(['25.00', '19.00']);
    expect(one.history.map((h: any) => h.action)).toEqual(expect.arrayContaining(['price_change.accepted', 'checkout.opened']));
    expect(JSON.stringify(one)).not.toMatch(/SECRET|https?:|4242/);
    expect((await admin('get', 'subscribers/999999')).status).toBe(404);
    expect((await admin('post', `subscribers/${id}/read`, {}, 'viewer')).status).toBe(403);
    expect((await admin('post', `subscribers/${id}/read`)).status).toBe(200);
    stripe.fail = { path: 'subscriptions', status: 500 };
    expect((await admin('post', `subscribers/${id}/read`)).status).toBe(422);
    stripe.fail = null;
    const history = (await admin('get', 'history?search=yes@&action=price_change')).body.data;
    expect(history.items.map((h: any) => h.action)).toEqual(['price_change.applied', 'price_change.accepted', 'price_change.asked']);
    expect(history.items[1]).toMatchObject({ by: 'student', email: 'yes@tedix.test' });
  });

  it('two subscriptions by mistake: the admin stops exactly one, and marks it as looked at', async () => {
    await admin('post', `prices/${plan.p25}/publish`, { currentPassword: 'secret123', seen: { unitAmount: 2500, currency: 'eur', interval: 'year', intervalCount: 1 } });
    const r = await start('pair2', plan.p25);
    const first = stripe.pay(await sessionOf(r.body.data.id));
    await status('pair2', r.body.data.id);
    const second = stripe.buy(first.customer, 'price_25', first.metadata);
    await message('customer.subscription.created', second.id);
    const rows = (await admin('get', 'subscribers?search=pair2')).body.data.items;
    const dup = rows.find((i: any) => i.stripeId === second.id);
    expect(dup.review.code).toBe('duplicate');
    expect((await admin('post', `subscribers/${dup.id}/renewal-off`, { only: true })).body.data).toEqual({ done: true });
    expect([first.cancel_at_period_end, second.cancel_at_period_end]).toEqual([false, true]);
    expect((await admin('post', `subscribers/${dup.id}/checked`)).status).toBe(200);
    await message('customer.subscription.updated', second.id);
    expect(await attention()).not.toContain('pair2');
    expect((await admin('post', `subscribers/${rows.find((i: any) => i.stripeId === first.id).id}/checked`)).status).toBe(409);
  });

  it('archiving a price in Stripe: only off sale and when no price change needs it; its subscribers keep it', async () => {
    const pw = { currentPassword: 'secret123' };
    expect((await admin('post', `prices/${plan.p25}/archive`, pw)).status).toBe(422);
    expect((await admin('post', `prices/${plan.premium}/archive`, pw)).status).toBe(409);
    const month = (await admin('get', 'catalogue')).body.data.products.flatMap((p: any) => p.prices).find((p: any) => p.stripeId === 'price_month');
    expect((await admin('post', `prices/${month.id}/archive`, {})).status).toBe(422);
    expect((await admin('post', `prices/${month.id}/archive`, pw, 'viewer')).status).toBe(403);
    expect((await admin('post', `prices/${month.id}/archive`, pw)).status).toBe(200);
    expect(stripe.prices.find((p) => p.id === 'price_month').active).toBe(false);
    expect((await admin('post', `prices/${month.id}/activate`, pw)).body.data.catalogue.products.flatMap((p: any) => p.prices).find((p: any) => p.id === month.id)).toMatchObject({ active: true, status: expect.not.stringMatching('published') });
  });

  it('0.19 made by the old Admin instead of 19 is repaired: it cannot go on sale, a new price of 19.00 can, then the wrong one is archived', async () => {
    const pw = { currentPassword: 'secret123' };
    stripe.product('prod_old_admin', { name: 'Old admin plan' });
    stripe.price('price_019', 'prod_old_admin', 19);
    const [oldPlan] = await q<{ id: bigint }>(`INSERT INTO bx_block_stripe_integration_plans (name, interval, price_cents, stripe_price_id, stripe_product_id, created_at, updated_at) VALUES ('Old admin plan', 1, 19, 'price_019', 'prod_old_admin', now(), now()) RETURNING id`);
    const read = (await admin('post', 'catalogue/sync')).body.data.catalogue;
    const of = (c: any) => c.products.find((p: any) => p.stripeId === 'prod_old_admin').prices;
    const [wrong] = of(read);
    expect(wrong).toMatchObject({ amount: '0.19', canPublish: false, oldPlan: { id: Number(oldPlan.id), recordedPrice: 19, match: 'hundred_times_less' } });
    const made = await admin('post', `prices/${wrong.id}/new-amount`, { amount: '19.00', ...pw });
    expect(made.status).toBe(200);
    expect(stripe.prices.at(-1)).toMatchObject({ product: 'prod_old_admin', unit_amount: 1900, currency: 'eur', recurring: { interval: 'year' } });
    const right = of(made.body.data.catalogue).find((p: any) => p.amount === '19.00');
    expect(right).toMatchObject({ canPublish: true, unsupported: [] });
    expect((await admin('post', `prices/${wrong.id}/archive`, pw)).status).toBe(200);
    expect(stripe.prices.find((p) => p.id === 'price_019')).toMatchObject({ active: false, unit_amount: 19 });
    expect(await q(`SELECT price_cents FROM bx_block_stripe_integration_plans WHERE id = ${oldPlan.id}`)).toEqual([{ price_cents: 19 }]);
  });

  it('messages that failed are handled again when the admin asks; the bank asking to confirm a renewal is a payment problem', async () => {
    const s = subs.yes;
    stripe.renewalWaits(s);
    stripe.refuse(s);
    await message('invoice.payment_action_required', s.latest_invoice);
    expect(await subscription('yes')).toMatchObject({ state: 'payment_problem', payment: { invoiceId: expect.any(Number) } });
    stripe.settle(s);
    await message('invoice.paid', s.latest_invoice, 'evt_late');
    await x(`UPDATE billing_events SET status = 'failed' WHERE stripe_event_id = 'evt_late'`);
    expect((await admin('get', 'subscribers')).body.data.failedMessages).toBeGreaterThan(0);
    expect((await admin('post', 'messages/retry', {}, 'viewer')).status).toBe(403);
    expect((await admin('post', 'messages/retry')).body.data.left).toBe(0);
    expect((await admin('get', 'subscribers')).body.data.failedMessages).toBe(0);
  });

  it('the plan says when it would renew first', async () => {
    const [p] = (await data('mutt', '/billing/plans')).plans;
    expect(new Date(p.renewsAt).getTime() - Date.now()).toBeGreaterThan(364 * DAY * 1000);
  });

  it('switched off: no plan and no page, while messages and Premium go on', async () => {
    const settings = app.get(APP_ENV);
    settings.billing.checkoutEnabled = false;
    expect(await data('down', '/billing/plans')).toEqual({ available: false, plans: [] });
    expect((await start('down', plan.premium)).body.code).toBe('CHECKOUT_NOT_AVAILABLE');
    expect((await premium('ana')).tier).toBe('paid');
    settings.billing.checkoutEnabled = true;
    await expect(run('down.sql')).rejects.toThrow(/Purchases are recorded/);
  });
});
