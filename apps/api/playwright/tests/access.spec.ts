import { expect, test } from '../support/api';

test.describe('Health and access', { tag: '@access' }, () => {
  test('HEALTH-01 the server and its database answer', async ({ api }) => {
    expect((await api.call('GET', '/healthcheck')).status).toBe(200);
    expect((await api.call('GET', '/healthcheck/db')).status).toBe(200);
  });

  /** The API's own list of routes, so a new route is checked without touching this test. */
  type Route = { method: string; path: string; locked: boolean };
  const routes = (doc: any): Route[] =>
    Object.entries<any>(doc.paths).flatMap(([path, item]) =>
      Object.entries<any>(item).map(([method, operation]) => ({
        method: method.toUpperCase(),
        path: path.replace(/\{[^}]+\}/g, '1'),
        locked: operation.security?.length > 0,
      })),
    );

  test('ACCESS-01 every locked app route refuses a call without a token', async ({ api }) => {
    const locked = routes((await api.call('GET', '/docs-json')).body).filter((r) => r.path.startsWith('/api/v1/') && r.locked);
    expect(locked.length).toBeGreaterThan(100);
    const open: string[] = [];
    for (const r of locked) if ((await api.call(r.method, r.path)).status !== 401) open.push(`${r.method} ${r.path}`);
    expect(open).toEqual([]);
  });

  test('ACCESS-02 only the known app routes are open to everyone', async ({ api }) => {
    const open = routes((await api.call('GET', '/docs-json')).body).filter((r) => r.path.startsWith('/api/v1/') && !r.locked);
    // Add a route to the list only when it is safe without signing in.
    expect(open.map((r) => `${r.method} ${r.path.replace('/api/v1', '')}`).sort()).toEqual(OPEN_ROUTES);
  });

  test('ACCESS-03 every admin route refuses no token and a student token', async ({ api }) => {
    const student = await api.student('intruder');
    const admin = routes((await api.call('GET', '/docs-json')).body).filter((r) => r.path.startsWith('/admin/api/') && !/\/auth\/(login|verify-otp)$/.test(r.path));
    expect(admin.length).toBeGreaterThan(100);
    const open: string[] = [];
    for (const r of admin) {
      for (const token of [undefined, student.accessToken]) {
        const { status } = await api.call(r.method, r.path, { token });
        if (status !== 401) open.push(`${r.method} ${r.path} answered ${status} ${token ? 'to a student' : 'without a token'}`);
      }
    }
    expect(open).toEqual([]);
  });

  test('ACCESS-04 an admin token does not open the app API', async ({ api }) => {
    expect((await api.app('GET', '/me', { token: await api.adminToken() })).status).toBe(401);
  });

  test("ACCESS-05 a student cannot read, answer or end another student's lesson", async ({ api }) => {
    const [owner, intruder] = [await api.student('owner'), await api.student('intruder')];
    const { data } = await owner.post('/lessons/1/sessions');
    const session = `/lesson-sessions/${data.session.sessionId}`;
    expect((await intruder.get(session)).status).toBe(404);
    expect((await intruder.answer('/lesson-sessions', data.session.sessionId, data.microLessons[0].exercises[0], true)).status).toBe(404);
    expect((await intruder.post(`${session}/exit`)).status).toBe(404);
    expect((await owner.get(session)).data.session.status).toBe('started');
  });
});

/** What anyone can call: lists for the sign-up form, sign-in, emailed links, the guest start and Stripe's signed messages. */
const OPEN_ROUTES = [
  'GET /avatar/base.svg',
  'GET /cities/1/schools',
  'GET /countries',
  'GET /countries/1/cities',
  'GET /countries/1/grades',
  'GET /languages',
  'GET /pages/about-us',
  'GET /pages/terms',
  'GET /roles',
  'POST /auth/email-change/confirm',
  'POST /auth/email-change/verify',
  'POST /auth/google',
  'POST /auth/login',
  'POST /auth/logout',
  'POST /auth/password/forgot',
  'POST /auth/password/reset',
  'POST /auth/password/reset/verify',
  'POST /auth/refresh',
  'POST /guest/discard',
  'POST /guest/start',
  'POST /parent-consent/decide',
  'POST /parent-consent/view',
  'POST /signup/complete',
  'POST /signup/google/complete',
  'POST /signup/resend-verification',
  'POST /signup/start',
  'POST /signup/verify-email',
  'POST /webhooks/stripe',
];
