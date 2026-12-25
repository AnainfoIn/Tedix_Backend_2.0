import { parseStripeKey, STRIPE_API_VERSION, StripeReader, StripeReadError } from './stripe-reader';

describe('StripeReader', () => {
  const KEY = process.env.STRIPE_SECRET_KEY;
  const real = global.fetch;
  let calls: Array<{ url: URL; init: RequestInit }>;
  let answers: Array<{ status?: number; body?: unknown } | 'offline'>;
  let reader: StripeReader;

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = 'rk_test_unitTESTkey';
    calls = [];
    answers = [];
    reader = new StripeReader();
    reader.retryDelayMs = 0;
    global.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url: new URL(url), init });
      const a = answers.shift();
      if (!a || a === 'offline') throw new Error('connect ECONNREFUSED');
      return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.body };
    }) as never;
  });
  afterEach(() => {
    global.fetch = real;
    if (KEY === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = KEY;
  });
  const page = (ids: string[], has_more: boolean) => ({ body: { object: 'list', data: ids.map((id) => ({ id })), has_more } });

  it('knows the mode of a key, and refuses publishable and organisation keys', () => {
    expect(parseStripeKey('sk_live_abc')).toEqual({ mode: 'live', kind: 'full' });
    expect(parseStripeKey(' rk_test_abc ')).toEqual({ mode: 'test', kind: 'restricted' });
    for (const k of [undefined, '', 'pk_test_abc', 'sk_org_live_abc', 'whsec_abc']) expect(parseStripeKey(k)).toBeNull();
  });

  it('only sends GET requests, to a few resources, with the fixed API version', async () => {
    answers = [{ body: { id: 'price_1' } }];
    await reader.get('prices/price_1', { expand: ['currency_options'] });
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.body).toBeUndefined();
    expect(calls[0].url.href).toBe('https://api.stripe.com/v1/prices/price_1?expand%5B%5D=currency_options');
    expect(calls[0].init.headers).toMatchObject({ 'Stripe-Version': STRIPE_API_VERSION });
    for (const path of ['customers', 'invoices', 'checkout/sessions/cs_1/line_items', 'prices/../customers', 'refunds', 'customers/cus_1/sources', 'prices/a/b', 'https://evil.test']) await expect(reader.get(path)).rejects.toThrow('Not a readable');
    expect(calls).toHaveLength(1);
  });

  it('reads every page, 100 at a time, from the last id of the page before', async () => {
    answers = [page(['a', 'b'], true), page(['c', 'd'], true), page(['e'], false)];
    expect((await reader.list('prices', { active: false })).map((p) => p.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(calls.map((c) => Object.fromEntries(c.url.searchParams))).toEqual([
      { active: 'false', limit: '100' }, { active: 'false', limit: '100', starting_after: 'b' }, { active: 'false', limit: '100', starting_after: 'd' },
    ]);
  });

  it('never answers a part of a list as if it were everything', async () => {
    answers = [page(['a'], true), page([], true)];
    await expect(reader.list('prices')).rejects.toThrow('did not move forward');
    answers = [page(['a'], true), page(['a'], true)];
    await expect(reader.list('prices')).rejects.toThrow('did not move forward');
    answers = [page(['a'], true), { status: 400, body: { error: { message: 'No such price' } } }];
    await expect(reader.list('prices')).rejects.toThrow('No such price');
    answers = [{ body: { data: [] } }];
    await expect(reader.list('prices')).rejects.toThrow('Unexpected answer');
  });

  it('tries again after 429, 500 and no connection, and not after a refusal', async () => {
    answers = [{ status: 429, body: {} }, { status: 503, body: {} }, 'offline', { body: { id: 'x' } }];
    expect(await reader.get('products/x')).toEqual({ id: 'x' });
    expect(calls).toHaveLength(4);
    calls = [];
    answers = ['offline', 'offline', 'offline', 'offline'];
    await expect(reader.get('products/x')).rejects.toThrow('could not be reached');
    calls = [];
    answers = [{ status: 403, body: { error: { message: 'no' } } }];
    await expect(reader.get('products')).rejects.toMatchObject({ status: 403 });
    expect(calls).toHaveLength(1);
  });

  it('answers null for what does not exist, and only then', async () => {
    answers = [{ status: 404, body: { error: { code: 'resource_missing' } } }, { body: { id: 'prod_1', deleted: true } }, { status: 401, body: {} }];
    expect(await reader.find('prices', 'price_1')).toBeNull();
    expect(await reader.find('products', 'prod_1')).toBeNull();
    await expect(reader.find('prices', 'price_1')).rejects.toBeInstanceOf(StripeReadError);
  });

  it('never repeats a key in an error', async () => {
    answers = [{ status: 400, body: { error: { message: 'Bad key rk_test_********tKEY for sk_live_abc123' } } }];
    await expect(reader.get('prices')).rejects.toThrow('Bad key [key] for [key]');
  });
});
