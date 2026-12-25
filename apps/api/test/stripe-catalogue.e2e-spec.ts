/**
 * End-to-end tests of the Stripe catalogue (db change 031) against a real Postgres and a simulated Stripe, which answers as the Stripe
 * documentation says: the price list has only active prices unless `active=false` is asked for, inline prices are in no list, pages are
 * followed with starting_after, cancelled subscriptions only with status=all. Any request that is not a GET fails the test: nothing may be
 * written to Stripe. Needs TEST_DATABASE_URL pointing at a throwaway database: its tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHmac } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { authenticator } from 'otplib';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { CatalogueSyncService } from '../src/app-api/billing/catalogue-sync.service';
import { StripeEventsService } from '../src/app-api/billing/stripe-events.service';
import { StripeReader } from '../src/app-api/billing/stripe-reader';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
const CHANGE = '031-stripe-catalogue';
/** bcrypt of "secret123" */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';
const PASSWORD = 'secret123';
const SECRET = 'whsec_e2e';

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

/** What Stripe holds. `inline`: left out of the lists. */
class FakeStripe {
  products: any[] = [];
  prices: any[] = [];
  subscriptions: any[] = [];
  livemode = false;
  /** Small pages, so that every list needs several. */
  pageSize = 2;
  requests: string[] = [];
  writes: string[] = [];
  /** Answers with an error instead: [path starts with, status, only after so many requests]. */
  fail: { path: string; status: number; skip?: number } | null = null;
  /** In neither list (moved while they were read), but there when asked for by id. */
  hiddenFromLists = new Set<string>();
  delayMs = 0;

  product(id: string, p: object = {}) {
    const o = { id, object: 'product', active: true, created: 1_780_000_000 + this.products.length, default_price: null, description: null, livemode: this.livemode, name: id, ...p };
    this.products.push(o);
    return o;
  }
  price(id: string, product: string, amount: number | null, p: any = {}) {
    const o = {
      id, object: 'price', active: true, billing_scheme: 'per_unit', created: 1_780_000_000 + this.prices.length, currency: 'eur', custom_unit_amount: null, livemode: this.livemode, lookup_key: null, metadata: {},
      nickname: null, product, recurring: { interval: 'year', interval_count: 1, trial_period_days: null, usage_type: 'licensed' }, tax_behavior: 'unspecified', tiers_mode: null, transform_quantity: null, type: 'recurring',
      unit_amount: amount, unit_amount_decimal: amount === null ? null : String(amount), ...p,
    };
    this.prices.push(o);
    return o;
  }
  subscription(id: string, status: string, priceIds: string[], manyItems = false) {
    const items = priceIds.map((x, i) => ({ id: `si_${id}_${i}`, object: 'subscription_item', price: this.show(this.prices.find((p) => p.id === x)!, []) }));
    this.subscriptions.push({ id, object: 'subscription', status, customer: 'cus_SECRET', livemode: this.livemode, all: items, items: { object: 'list', data: manyItems ? items.slice(0, 1) : items, has_more: manyItems } });
  }
  private show(p: any, expand: string[]) {
    const { inline: _inline, currency_options, ...o } = p;
    return expand.some((e) => e.endsWith('currency_options')) ? { ...o, currency_options: currency_options ?? { [o.currency]: {} } } : o;
  }

  fetch = async (input: string, init: any = {}) => {
    const url = new URL(input);
    const path = url.pathname.replace('/v1/', '');
    if (url.origin !== 'https://api.stripe.com') throw new Error(`Unexpected address ${input}`);
    if ((init.method ?? 'GET') !== 'GET') {
      this.writes.push(`${init.method} ${path}`);
      return this.answer({ error: { message: 'write' } }, 400);
    }
    this.requests.push(path + url.search);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.fail && path.startsWith(this.fail.path) && (this.fail.skip = (this.fail.skip ?? 0) - 1) < 0) return this.answer({ error: { message: 'simulated' } }, this.fail.status);
    const expand = url.searchParams.getAll('expand[]');
    const [resource, id] = path.split('/');
    if (id) {
      const found = (resource === 'products' ? this.products : this.prices).find((o) => o.id === id);
      return found ? this.answer(this.show(found, expand)) : this.answer({ error: { type: 'invalid_request_error', code: 'resource_missing', message: `No such ${resource}: '${id}'` } }, 404);
    }
    const active = url.searchParams.get('active');
    const listed = (o: any) => !o.inline && !this.hiddenFromLists.has(o.id);
    let rows: any[];
    if (resource === 'products') rows = this.products.filter((o) => listed(o) && (active === null || String(o.active) === active));
    else if (resource === 'prices') rows = this.prices.filter((o) => listed(o) && String(o.active) === (active ?? 'true'));
    else if (resource === 'subscriptions') rows = this.subscriptions.filter((s) => url.searchParams.get('status') === 'all' || s.status !== 'canceled').map(({ all: _all, ...s }) => s);
    else if (resource === 'subscription_items') rows = this.subscriptions.find((s) => s.id === url.searchParams.get('subscription')).all;
    else return this.answer({ error: { message: 'unknown' } }, 404);
    rows = [...rows].reverse();
    const after = url.searchParams.get('starting_after');
    const from = after ? rows.findIndex((o) => o.id === after) + 1 : 0;
    const size = Math.min(this.pageSize, Number(url.searchParams.get('limit') ?? 10));
    return this.answer({ object: 'list', url: `/v1/${resource}`, has_more: from + size < rows.length, data: rows.slice(from, from + size).map((o) => (o.object === 'price' ? this.show(o, expand) : o)) });
  };
  private answer(body: unknown, status = 200) {
    return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) };
  }
}

describeDb('Stripe catalogue (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let sync: CatalogueSyncService;
  let events: StripeEventsService;
  let stripe: FakeStripe;
  const realFetch = global.fetch;
  const env = { key: process.env.STRIPE_SECRET_KEY, hook: process.env.STRIPE_WEBHOOK_SECRET };
  const tokens: Record<string, string> = {};
  const x = (sql: string) => prisma.$executeRawUnsafe(sql);
  const q = <T = any>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
  const http = () => request(app.getHttpServer());
  const get = (who = 'admin') => http().get('/admin/api/billing/catalogue').set('Authorization', `Bearer ${tokens[who]}`);
  const post = (url: string, body: object = {}, who = 'admin') => http().post(`/admin/api/billing/${url}`).set('Authorization', `Bearer ${tokens[who]}`).send(body);
  const catalogue = async () => (await get()).body.data;
  const priceOf = (data: any, id: string) => data.products.flatMap((p: any) => p.prices).find((p: any) => p.stripeId === id);
  const seen = (p: any) => ({ unitAmount: p.unitAmount, currency: p.currency, interval: p.interval, intervalCount: p.intervalCount });
  const publish = async (id: string, body: object = {}) => {
    const p = priceOf(await catalogue(), id);
    return post(`prices/${p.id}/publish`, { audience: 'everyone', seen: seen(p), currentPassword: PASSWORD, ...body });
  };
  const now = "(now() AT TIME ZONE 'UTC')";
  const sqlOf = (file: string) => statements(readFileSync(join(ROOT, 'db', 'changes', CHANGE, file), 'utf8'));
  const run = (file: string) => prisma.$transaction(sqlOf(file).map((s) => prisma.$executeRawUnsafe(s)));
  const oldTables = async () => [await q('SELECT * FROM bx_block_stripe_integration_plans ORDER BY id'), await q('SELECT * FROM bx_block_stripe_integration_subscriptions ORDER BY id'), await q('SELECT * FROM accounts ORDER BY id'), await q('SELECT * FROM premium_grants')];
  let untouched: unknown;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, ADMIN_JWT_SECRET: 'test-secret-test-secret-test-secret', APP_JWT_SECRET: 'app-test-secret-app-test-secret-app-test-secret', APP_WEB_URL: 'https://app.tedix.test/', MAIL_TRANSPORT: 'memory',
      STORAGE_SERVICE: 'memory', STRIPE_SECRET_KEY: 'rk_test_e2e', STRIPE_WEBHOOK_SECRET: SECRET,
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
    for (const [id, name] of [[1, 'Admin'], [2, 'Student'], [3, 'Editor'], [4, 'sub_admin']]) await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (${id}, '${name}', ${now}, ${now})`);
    for (const [email, role] of [['admin', 1], ['viewer', 3], ['sub', 4]]) await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('${email}@tedix.test', '${HASH}', ${role}, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'English', 'GBR', 'x', ${now}, ${now})`);
    await x(`INSERT INTO accounts (id, email, password_digest, activated, type, role_id, app_language_id, status, payment_premium, stripe_id, created_at, updated_at) VALUES (1, 's@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, true, 'cus_1', ${now}, ${now})`);
    // The two old plans as in the real data: whole euros in a column of cents, and a placeholder for the product.
    await x(`INSERT INTO bx_block_stripe_integration_plans (id, name, interval, interval_count, price_cents, active, stripe_price_id, stripe_product_id, created_at, updated_at) VALUES
      (7, 'ZeroTest', 0, 1, 0, true, 'price_zero', 'temp_product_id', ${now}, ${now}), (8, 'Premium', 1, 1, 19, true, 'price_premium', 'temp_product_id', ${now}, ${now}), (9, 'Lost', 1, 1, 5, false, 'price_lost', 'temp_product_id', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_stripe_integration_subscriptions (plan_id, account_id, status, created_at, updated_at) VALUES (7, 1, 'canceled', ${now}, ${now})`);
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d) && d < CHANGE).sort()) {
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    app.get(StripeReader).retryDelayMs = 0;
    sync = app.get(CatalogueSyncService);
    events = app.get(StripeEventsService);
    for (const who of ['admin', 'viewer', 'sub']) {
      const r = await http().post('/admin/api/auth/login').send({ email: `${who}@tedix.test`, password: PASSWORD });
      tokens[who] = r.body.data?.token ?? r.body.token;
      if (!tokens[who]) throw new Error(`login failed: ${JSON.stringify(r.body)}`);
    }
    untouched = await oldTables();

    // The account: the two real products, an archived one, and every kind of price Stripe has.
    stripe.product('prod_zero', { name: 'ZeroTest' });
    stripe.product('prod_premium', { name: 'Premium', default_price: 'price_premium' });
    stripe.product('prod_old', { name: 'Old', active: false });
    stripe.product('prod_other', { name: 'Other' });
    stripe.price('price_zero', 'prod_zero', 0, { recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } });
    stripe.price('price_premium', 'prod_premium', 1900);
    stripe.price('price_archived', 'prod_premium', 1500, { active: false });
    stripe.price('price_old', 'prod_old', 1000);
    stripe.price('price_once', 'prod_other', 900, { type: 'one_time', recurring: null });
    stripe.price('price_metered', 'prod_other', 900, { recurring: { interval: 'month', interval_count: 1, usage_type: 'metered', meter: 'mtr_1' } });
    stripe.price('price_tiered', 'prod_other', null, { billing_scheme: 'tiered', tiers_mode: 'graduated' });
    stripe.price('price_choose', 'prod_other', null, { type: 'one_time', recurring: null, custom_unit_amount: { minimum: 100 } });
    stripe.price('price_multi', 'prod_other', 2000, { currency_options: { eur: {}, ron: {} } });
    stripe.price('price_inline', 'prod_premium', 1200, { inline: true, active: false });
    stripe.subscription('sub_1', 'active', ['price_premium']);
    stripe.subscription('sub_2', 'past_due', ['price_premium']);
    stripe.subscription('sub_3', 'canceled', ['price_zero']);
    stripe.subscription('sub_4', 'active', ['price_archived', 'price_premium', 'price_inline'], true);
  }, 120_000);

  afterAll(async () => {
    global.fetch = realFetch;
    for (const [k, v] of [['STRIPE_SECRET_KEY', env.key], ['STRIPE_WEBHOOK_SECRET', env.hook]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await app?.close();
    await prisma?.$disconnect();
  });
  afterEach(async () => {
    stripe.fail = null;
    stripe.delayMs = 0;
    stripe.hiddenFromLists.clear();
    // Nothing is ever written to Stripe, and no student, old plan, old subscription or Premium changes.
    expect(stripe.writes).toEqual([]);
    expect(await oldTables()).toEqual(untouched);
  });

  const EVENT = { id: 'evt_1', object: 'event', api_version: '2026-12-16.endive', created: 1_790_000_000, livemode: false, type: 'price.updated', data: { object: { id: 'price_premium', object: 'price', nickname: 'Preț ă €' } } };
  const send = (event: object, o: { secret?: string; at?: number; body?: string } = {}) => {
    const body = JSON.stringify(event);
    const t = o.at ?? Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', o.secret ?? SECRET).update(`${t}.${body}`).digest('hex');
    return http().post('/api/v1/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', `t=${t},v1=${v1}`).send(o.body ?? body);
  };

  it('before db change 031: says so, reads nothing and asks Stripe to send its messages again', async () => {
    expect(await catalogue()).toMatchObject({ ready: false, stripe: { configured: true, mode: 'test', keyKind: 'restricted' }, products: [] });
    expect((await post('catalogue/sync')).status).toBe(503);
    expect((await send(EVENT)).body.code).toBe('STRIPE_NOT_CONFIGURED');
    expect(await sync.nightly()).toBe(false);
    expect(stripe.requests).toEqual([]);
  });

  it('db change 031 changes no existing row, and only runs once', async () => {
    await run('up.sql');
    await expect(run('up.sql')).rejects.toThrow(/already applied/);
    expect(await catalogue()).toMatchObject({ ready: true, products: [], lastRun: null, oldPlans: [{ id: 7, foundInStripe: null }, { id: 8 }, { id: 9 }] });
    // Nothing starts by itself before an admin asked for it.
    expect(await sync.nightly()).toBe(false);
    expect(stripe.requests).toEqual([]);
  });

  it('is for the Admin role only', async () => {
    expect((await http().get('/admin/api/billing/catalogue')).status).toBe(401);
    for (const who of ['viewer', 'sub']) {
      expect((await get(who)).status).toBe(403);
      expect((await post('catalogue/sync', {}, who)).status).toBe(403);
      expect((await post('prices/1/publish', {}, who)).status).toBe(403);
    }
  });

  it('reads active and inactive products and prices, page by page, and the inline ones; publishes nothing', async () => {
    const r = await post('catalogue/sync');
    expect(r.status).toBe(200);
    expect(r.body.data.stats).toMatchObject({ products: 4, prices: 10, inlinePrices: 1, added: 14, changed: 0, deleted: 0, takenOffSale: 0, subscriptionsRead: true, subscriptions: 4,
      unsupported: { one_time: 2, metered: 1, tiered: 1, customer_chooses: 1, several_currencies: 1, inline: 1 } });
    const asked = stripe.requests.map(decodeURIComponent);
    for (const active of ['true', 'false']) expect(asked.some((u) => u.startsWith(`prices?active=${active}`))).toBe(true);
    expect(asked.filter((u) => u.startsWith('prices?active=true') && u.includes('starting_after')).length).toBeGreaterThan(1);
    expect(asked).toContain('prices/price_inline?expand[]=currency_options');

    const data = r.body.data.catalogue;
    expect(data.products.map((p: any) => [p.name, p.active, p.prices.length])).toEqual([['Other', true, 5], ['Premium', true, 3], ['ZeroTest', true, 1], ['Old', false, 1]]);
    expect(data.products.flatMap((p: any) => p.prices).every((p: any) => p.status === 'review')).toBe(true);
    expect(priceOf(data, 'price_premium')).toMatchObject({ amount: '19.00', currency: 'eur', interval: 'year', intervalCount: 1, active: true, inline: false, isDefault: true, canPublish: true, unsupported: [], subscriptions: { active: 2, past_due: 1 },
      oldPlan: { id: 8, name: 'Premium', recordedPrice: 19, match: 'same' } });
    expect(priceOf(data, 'price_zero')).toMatchObject({ amount: '0.00', interval: 'month', subscriptions: { canceled: 1 }, oldPlan: { id: 7, match: 'same' } });
    expect(priceOf(data, 'price_archived')).toMatchObject({ active: false, inline: false, canPublish: false, subscriptions: { active: 1 } });
    expect(priceOf(data, 'price_old')).toMatchObject({ active: true, canPublish: false });
    expect(priceOf(data, 'price_inline')).toMatchObject({ inline: true, canPublish: false, subscriptions: { active: 1 }, unsupported: [{ code: 'inline' }] });
    expect(priceOf(data, 'price_multi')).toMatchObject({ otherCurrencies: ['ron'], unsupported: [{ code: 'several_currencies', text: expect.any(String) }] });
    expect(priceOf(data, 'price_choose').unsupported.map((u: any) => u.code)).toEqual(['one_time', 'customer_chooses']);
    // The price of plan 9 does not exist in this account.
    expect(data.oldPlans.map((p: any) => [p.id, p.foundInStripe, p.subscriptions, p.openSubscriptions])).toEqual([[7, true, 1, 0], [8, true, 0, 0], [9, false, 0, 0]]);
    expect(data.waitingForReview).toBe(2);
    expect(await q(`SELECT DISTINCT actor_type, actor_id::int, action FROM billing_audit_log ORDER BY action`)).toEqual([{ actor_type: 'admin', actor_id: 1, action: 'catalogue.price_added' }, { actor_type: 'admin', actor_id: 1, action: 'catalogue.product_added' }]);
    // No customer, subscription or payment id is kept.
    for (const t of ['billing_products', 'billing_prices', 'billing_sync_runs', 'billing_audit_log']) expect(JSON.stringify(await q(`SELECT row_to_json(t)::text AS r FROM ${t} t`))).not.toMatch(/cus_|sub_\d/);
  });

  it('reading again changes nothing', async () => {
    const before = await catalogue();
    const r = await post('catalogue/sync');
    expect(r.body.data.stats).toMatchObject({ added: 0, changed: 0, deleted: 0, takenOffSale: 0, prices: 10 });
    expect(r.body.data.catalogue.products).toEqual(before.products);
  });

  it('publishes a price only with the right password, amount and audience', async () => {
    const p = priceOf(await catalogue(), 'price_premium');
    expect((await publish('price_premium', { currentPassword: 'wrong' })).body.errors).toEqual({ currentPassword: ['Current password is incorrect'] });
    expect((await publish('price_premium', { audience: 'all', seen: {} })).body.errors).toMatchObject({ audience: [expect.any(String)], seen: [expect.any(String)] });
    expect((await publish('price_premium', { seen: { ...seen(p), unitAmount: 19 } })).status).toBe(409);
    expect((await publish('price_zero')).body.message).toContain('test accounts only');
    for (const [id, why] of [['price_once', 'One-time'], ['price_metered', 'Usage-based'], ['price_tiered', 'Tiered'], ['price_inline', 'archived'], ['price_archived', 'archived'], ['price_old', 'product is archived'], ['price_multi', 'several currencies']]) {
      const r = await publish(id);
      expect([id, r.status]).toEqual([id, 422]);
      expect(r.body.message).toContain(why);
    }
    expect((await catalogue()).products.flatMap((y: any) => y.prices).filter((y: any) => y.status === 'published')).toEqual([]);

    const r = await publish('price_premium');
    expect(r.status).toBe(200);
    expect(priceOf(r.body.data, 'price_premium')).toMatchObject({ status: 'published', audience: 'everyone', canPublish: false });
    expect(priceOf((await publish('price_zero', { audience: 'test_accounts' })).body.data, 'price_zero')).toMatchObject({ status: 'published', audience: 'test_accounts' });
    expect((await publish('price_premium')).body.message).toBe('This price is already on sale');
    expect(await q(`SELECT actor_id::int, after FROM billing_audit_log WHERE action = 'price.published' ORDER BY id LIMIT 1`)).toEqual([{ actor_id: 1, after: { status: 'published', audience: 'everyone', unitAmount: 1900, currency: 'eur', interval: 'year', intervalCount: 1 } }]);
  });

  it('asks for the 2FA code when it is on', async () => {
    const key = authenticator.generateSecret();
    await x(`UPDATE admin_users SET two_factor_enabled = true, google_secret = '${key}' WHERE email = 'admin@tedix.test'`);
    const zero = priceOf(await catalogue(), 'price_zero');
    await post(`prices/${zero.id}/take-off-sale`);
    expect((await publish('price_zero', { audience: 'test_accounts' })).body.errors).toHaveProperty('code');
    expect((await publish('price_zero', { audience: 'test_accounts', code: authenticator.generate(key) })).status).toBe(200);
    await x(`UPDATE admin_users SET two_factor_enabled = false, google_secret = NULL WHERE email = 'admin@tedix.test'`);
  });

  it('one price per product and period: a new amount replaces the old one', async () => {
    stripe.price('price_25', 'prod_premium', 2500);
    await post('catalogue/sync');
    const r = await publish('price_25');
    expect([r.status, r.body.message]).toEqual([409, expect.stringContaining('price_premium')]);
    // The database refuses it too.
    await expect(x(`UPDATE billing_prices SET status = 'published', audience = 'everyone', published_at = now(), published_by = 1 WHERE stripe_id = 'price_25'`)).rejects.toThrow(/one_on_sale|23505/);
    await expect(x(`UPDATE billing_prices SET status = 'published', audience = 'everyone', published_at = now(), published_by = 1 WHERE stripe_id = 'price_once'`)).rejects.toThrow(/billing_prices_sellable|23514/);
    await expect(x(`UPDATE billing_prices SET audience = 'everyone' WHERE stripe_id = 'price_zero'`)).rejects.toThrow(/billing_prices_free|23514/);
    const old = priceOf(await catalogue(), 'price_premium');
    expect(priceOf((await post(`prices/${old.id}/take-off-sale`)).body.data, 'price_premium').status).toBe('off_sale');
    expect((await publish('price_25')).status).toBe(200);
    await post(`prices/${priceOf(await catalogue(), 'price_25').id}/take-off-sale`);
    expect((await publish('price_premium')).status).toBe(200);
  });

  it('a price that moves between the two lists while they are read stays on sale', async () => {
    stripe.hiddenFromLists.add('price_premium').add('prod_premium');
    expect((await post('catalogue/sync')).body.data.stats).toMatchObject({ changed: 0, deleted: 0, takenOffSale: 0, inlinePrices: 1 });
    expect(priceOf(await catalogue(), 'price_premium')).toMatchObject({ status: 'published', inline: false });
  });

  it('a price archived in Stripe goes off sale, and does not come back by itself', async () => {
    const price = stripe.prices.find((p) => p.id === 'price_premium');
    price.active = false;
    expect((await post('catalogue/sync')).body.data.stats).toMatchObject({ changed: 1, takenOffSale: 1 });
    expect(priceOf(await catalogue(), 'price_premium')).toMatchObject({ status: 'off_sale', active: false, attention: 'archived', subscriptions: { active: 2, past_due: 1 } });
    price.active = true;
    await post('catalogue/sync');
    const p = priceOf(await catalogue(), 'price_premium');
    expect(p).toMatchObject({ status: 'off_sale', active: true, attention: 'activated', canPublish: true });
    expect(priceOf((await post(`prices/${p.id}/seen`)).body.data, 'price_premium').attention).toBeNull();
    expect((await publish('price_premium')).status).toBe(200);
  });

  it('a product archived in Stripe takes its prices off sale; a new name only shows a mark', async () => {
    const product = stripe.products.find((p) => p.id === 'prod_premium');
    product.name = 'Premium anual';
    expect((await post('catalogue/sync')).body.data.stats).toMatchObject({ changed: 1, takenOffSale: 0 });
    expect((await catalogue()).products.find((p: any) => p.stripeId === 'prod_premium')).toMatchObject({ name: 'Premium anual', attention: 'changed' });
    product.active = false;
    expect((await post('catalogue/sync')).body.data.stats).toMatchObject({ takenOffSale: 1 });
    expect(priceOf(await catalogue(), 'price_premium')).toMatchObject({ status: 'off_sale', attention: 'product_archived' });
    product.active = true;
    await post('catalogue/sync');
    expect((await publish('price_premium')).status).toBe(200);
  });

  it('a price deleted in Stripe is kept and marked', async () => {
    stripe.prices = stripe.prices.filter((p) => p.id !== 'price_25');
    expect((await post('catalogue/sync')).body.data.stats).toMatchObject({ deleted: 1 });
    expect(priceOf(await catalogue(), 'price_25')).toMatchObject({ deleted: true, active: false, canPublish: false, attention: 'deleted' });
    expect((await post('catalogue/sync')).body.data.stats).toMatchObject({ deleted: 0, changed: 0 });
  });

  it('a failure in the middle changes nothing and is shown', async () => {
    const before = await catalogue();
    stripe.prices.find((p) => p.id === 'price_premium').active = false;
    stripe.fail = { path: 'prices', status: 500, skip: 2 };
    const r = await post('catalogue/sync');
    expect(r.status).toBe(422);
    const after = await catalogue();
    expect(after.products).toEqual(before.products);
    expect(after.lastRun).toMatchObject({ status: 'failed', error: 'simulated', lastCompletedAt: before.lastRun.finishedAt });
    stripe.prices.find((p) => p.id === 'price_premium').active = true;
    for (const [status, text] of [[401, 'refused the key'], [403, 'no permission']] as const) {
      stripe.fail = { path: 'products', status };
      expect((await post('catalogue/sync')).body.message).toContain(text);
    }
  });

  it('works without permission to read subscriptions, keeping the last counts', async () => {
    stripe.fail = { path: 'subscriptions', status: 403 };
    expect((await post('catalogue/sync')).body.data.stats).toMatchObject({ subscriptionsRead: false, changed: 0, deleted: 0 });
    expect(priceOf(await catalogue(), 'price_premium')).toMatchObject({ status: 'published', subscriptions: { active: 2, past_due: 1 } });
    expect(priceOf(await catalogue(), 'price_inline')).toMatchObject({ inline: true, deleted: false });
  });

  it('a key of another account, or objects of the other mode, change nothing', async () => {
    const before = (await catalogue()).products;
    const mine = { products: stripe.products, prices: stripe.prices, subscriptions: stripe.subscriptions };
    Object.assign(stripe, { products: [], prices: [], subscriptions: [] });
    stripe.product('prod_x');
    stripe.price('price_x', 'prod_x', 500);
    expect((await post('catalogue/sync')).body.message).toContain('another account');
    Object.assign(stripe, mine, { prices: [...mine.prices, { ...mine.prices[1], id: 'price_live', livemode: true }] });
    expect((await post('catalogue/sync')).body.message).toContain('other mode');
    Object.assign(stripe, mine);
    expect((await catalogue()).products).toEqual(before);
  });

  it('two readings at once: one runs, the other is told to wait', async () => {
    stripe.delayMs = 30;
    const both = await Promise.all([post('catalogue/sync'), post('catalogue/sync')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  describe('messages', () => {
    const saved = () => q(`SELECT stripe_event_id AS id, type, object_id, status, attempts FROM billing_events ORDER BY id`);

    it('are refused without a valid signature, too old, of the other mode, or in another format', async () => {
      expect((await send(EVENT, { secret: 'whsec_other' })).body.code).toBe('STRIPE_SIGNATURE_INVALID');
      expect((await send(EVENT, { body: JSON.stringify({ ...EVENT, livemode: true }) })).body.code).toBe('STRIPE_SIGNATURE_INVALID');
      expect((await send(EVENT, { at: Math.floor(Date.now() / 1000) - 400 })).body.code).toBe('STRIPE_SIGNATURE_INVALID');
      expect((await http().post('/api/v1/webhooks/stripe').send(EVENT)).body.code).toBe('STRIPE_SIGNATURE_INVALID');
      expect((await send({ ...EVENT, livemode: true })).body.code).toBe('STRIPE_WRONG_MODE');
      expect((await send({ ...EVENT, object: 'v2.core.event' })).body.code).toBe('STRIPE_EVENT_INVALID');
      expect(await saved()).toEqual([]);
    });

    it('a change in Stripe is read by itself; the same message twice counts once', async () => {
      stripe.prices.find((p) => p.id === 'price_premium').nickname = 'Preț ă €';
      const [a, b] = await Promise.all([send(EVENT), send(EVENT)]);
      expect([a.status, b.status, a.body]).toEqual([200, 200, { received: true }]);
      await events.work();
      expect(await saved()).toEqual([{ id: 'evt_1', type: 'price.updated', object_id: 'price_premium', status: 'processed', attempts: 1 }]);
      expect(priceOf(await catalogue(), 'price_premium')).toMatchObject({ nickname: 'Preț ă €', status: 'published' });
      expect((await catalogue()).lastRun).toMatchObject({ trigger: 'webhook', status: 'completed' });
      const requests = stripe.requests.length;
      expect((await send(EVENT)).status).toBe(200);
      await events.work();
      expect(stripe.requests.length).toBe(requests);
    });

    it('what Tedix does not use yet is saved as ignored, without its contents', async () => {
      const requests = stripe.requests.length;
      expect((await send({ ...EVENT, id: 'evt_2', type: 'invoice.paid', data: { object: { id: 'in_1', customer_email: 'parent@example.com' } } })).status).toBe(200);
      await events.work();
      expect(stripe.requests.length).toBe(requests);
      expect((await saved())[1]).toEqual({ id: 'evt_2', type: 'invoice.paid', object_id: 'in_1', status: 'ignored', attempts: 0 });
      expect(JSON.stringify(await q('SELECT row_to_json(e)::text AS r FROM billing_events e'))).not.toContain('parent@');
    });

    it('a message is tried again when Stripe does not answer, then shown as failed', async () => {
      stripe.fail = { path: 'products', status: 500 };
      await send({ ...EVENT, id: 'evt_3' });
      await events.work();
      expect((await saved())[2]).toMatchObject({ status: 'received', attempts: expect.any(Number) });
      for (let i = 0; i < 10; i++) await events.work();
      expect((await saved())[2]).toMatchObject({ status: 'failed', attempts: 10 });
      expect((await catalogue()).messages).toMatchObject({ failed: 1, waiting: 0 });
    });
  });

  it('compares everything once a day, and waits after a failure', async () => {
    expect(await sync.nightly()).toBe(false);
    await x(`UPDATE billing_sync_runs SET started_at = started_at - interval '25 hours', finished_at = finished_at - interval '25 hours'`);
    expect(await sync.nightly()).toBe(true);
    expect((await catalogue()).lastRun).toMatchObject({ trigger: 'nightly', status: 'completed' });
    expect(await sync.nightly()).toBe(false);
  });

  it('without a key: says so and stays as it was', async () => {
    delete process.env.STRIPE_SECRET_KEY;
    expect((await catalogue()).stripe).toMatchObject({ configured: false, mode: null });
    expect((await post('catalogue/sync')).body.message).toContain('not configured');
    expect((await send(EVENT)).status).toBe(503);
    process.env.STRIPE_SECRET_KEY = 'rk_test_e2e';
  });

  it('the undo refuses while a price was published', async () => {
    await expect(run('down.sql')).rejects.toThrow(/was published/);
    expect((await q(`SELECT COUNT(*)::int AS n FROM billing_prices`))[0].n).toBe(11);
  });
});
