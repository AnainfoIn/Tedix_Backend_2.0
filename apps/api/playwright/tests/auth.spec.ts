import { emailedToken, expect, PASSWORD, test } from '../support/api';

test.describe('Sign-up', { tag: '@signup' }, () => {
  test('SIGNUP-01 names every wrong field', async ({ api }) => {
    const r = await api.app('POST', '/signup/start', { body: { email: 'ana@', password: 'short', passwordConfirmation: 'other' } });
    expect([r.status, r.code]).toEqual([422, 'VALIDATION_FAILED']);
    expect(Object.keys(r.errors!).sort()).toEqual(['email', 'password', 'passwordConfirmation']);
  });

  test('SIGNUP-02 a new student verifies the email and is signed in', async ({ api }) => {
    const email = 'signup.new@tedix.test';
    expect((await api.signUp(email)).status).toBe(201);
    expect((await api.login(email, 'Tedix2026')).code).toBe('EMAIL_NOT_VERIFIED');

    const token = await emailedToken(email);
    const session = await api.app('POST', '/signup/verify-email', { body: { token } });
    expect(session.status).toBe(200);
    expect((await api.app('GET', '/me', { token: session.data.accessToken })).data.email).toBe(email);
    expect((await api.login(email, 'Tedix2026')).status).toBe(200);
    // The link works once.
    expect((await api.app('POST', '/signup/verify-email', { body: { token } })).status).toBeGreaterThanOrEqual(400);
  });

  test('SIGNUP-03 an email that has an account is refused', async ({ api }) => {
    const r = await api.app('POST', '/signup/start', { body: { email: 'login@tedix.test', password: 'Tedix2026', passwordConfirmation: 'Tedix2026' } });
    expect([r.status, r.code]).toEqual([409, 'EMAIL_ALREADY_REGISTERED']);
  });

  test('SIGNUP-04 a taken user name is refused', async ({ api }) => {
    const r = await api.signUp('signup.name@tedix.test', { userName: 'login' });
    expect([r.status, r.code]).toEqual([409, 'USER_NAME_TAKEN']);
  });

  test('SIGNUP-05 nobody can sign up as a teacher or an admin', async ({ api }) => {
    expect((await api.signUp('signup.teacher@tedix.test', { roleId: 3 })).status).toBe(422);
    expect((await api.signUp('signup.admin@tedix.test', { roleId: 1 })).status).toBe(422);
  });
});

test.describe('Login', { tag: '@login' }, () => {
  test('LOGIN-01 the right password signs in', async ({ api }) => {
    const student = await api.student('login');
    expect((await student.get('/auth/me')).status).toBe(200);
  });

  test('LOGIN-02 a wrong password and an unknown email get the same answer', async ({ api }) => {
    const wrong = await api.login('login@tedix.test', 'Wrong2026');
    const unknown = await api.login('nobody@tedix.test', 'Wrong2026');
    expect([wrong.status, wrong.code]).toEqual([401, 'INVALID_CREDENTIALS']);
    expect(unknown.body).toEqual(wrong.body);
  });

  test('LOGIN-03 guessing a password is stopped after 10 tries', async ({ api }) => {
    for (let i = 0; i < 10; i++) expect((await api.login('limited@tedix.test', `Guess${i}000`)).status).toBe(401);
    const r = await api.login('limited@tedix.test', PASSWORD);
    expect([r.status, r.code]).toEqual([429, 'RATE_LIMITED']);
    expect(r.body.retryAfterSeconds).toBeGreaterThan(0);
  });
});

test.describe('Session', { tag: '@session' }, () => {
  test('SESSION-01 the refresh token gives new tokens', async ({ api }) => {
    const student = await api.student('refresh');
    const r = await api.app('POST', '/auth/refresh', { body: { refreshToken: student.refreshToken } });
    expect(r.status).toBe(200);
    expect(r.data.refreshToken).not.toBe(student.refreshToken);
    expect((await api.app('GET', '/me', { token: r.data.accessToken })).status).toBe(200);
  });

  test('SESSION-02 signing out ends the session', async ({ api }) => {
    const student = await api.student('logout');
    expect((await api.app('POST', '/auth/logout', { body: { refreshToken: student.refreshToken } })).status).toBe(204);
    expect((await student.get('/me')).status).toBe(401);
    expect((await api.app('POST', '/auth/refresh', { body: { refreshToken: student.refreshToken } })).status).toBe(401);
  });

  test('SESSION-03 a changed token is refused', async ({ api }) => {
    const { accessToken } = await api.student('refresh');
    const [header, payload, signature] = accessToken.split('.');
    const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), sub: '1' })).toString('base64url');
    expect((await api.app('GET', '/me', { token: `${header}.${other}.${signature}` })).status).toBe(401);
  });
});

test.describe('Password reset', { tag: '@reset' }, () => {
  test('RESET-01 the emailed link sets a new password once and ends every session', async ({ api }) => {
    const email = 'reset@tedix.test';
    const before = await api.student('reset');
    expect((await api.app('POST', '/auth/password/forgot', { body: { email } })).status).toBe(202);
    const body = { token: await emailedToken(email), password: 'NewTedix2026', passwordConfirmation: 'NewTedix2026' };
    expect((await api.app('POST', '/auth/password/reset', { body })).status).toBe(200);
    expect((await before.get('/me')).status).toBe(401);
    expect((await api.login(email)).status).toBe(401);
    expect((await api.login(email, 'NewTedix2026')).status).toBe(200);
    expect((await api.app('POST', '/auth/password/reset', { body })).status).toBe(400);
  });

  test('RESET-02 the answer does not tell whether an email has an account', async ({ api }) => {
    const known = await api.app('POST', '/auth/password/forgot', { body: { email: 'login@tedix.test' } });
    const unknown = await api.app('POST', '/auth/password/forgot', { body: { email: 'nobody@tedix.test' } });
    expect(known.status).toBe(202);
    expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
  });

  test('RESET-03 an unknown link is refused', async ({ api }) => {
    const r = await api.app('POST', '/auth/password/reset/verify', { body: { token: 'pr_unknown' } });
    expect([r.status, r.code]).toEqual([400, 'TOKEN_INVALID']);
  });
});
