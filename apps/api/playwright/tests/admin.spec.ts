import { expect, test } from '../support/api';

test.describe('Admin', { tag: '@admin' }, () => {
  test('ADMIN-01 an admin signs in; a wrong password is refused', async ({ api }) => {
    const token = await api.adminToken();
    expect((await api.admin('GET', '/auth/me', { token })).status).toBe(200);
    expect((await api.admin('POST', '/auth/login', { body: { email: 'admin@tedix.test', password: 'Wrong2026' } })).status).toBe(401);
  });

  test('ADMIN-02 a student cannot sign in to the admin panel', async ({ api }) => {
    expect((await api.admin('POST', '/auth/login', { body: { email: 'login@tedix.test', password: 'secret123' } })).status).toBe(401);
  });

  test('ADMIN-03 suspending a student signs them out until they are reactivated', async ({ api }) => {
    const token = await api.adminToken();
    const student = await api.student('suspended');
    expect((await api.admin('POST', `/app_users/${student.id}/suspend`, { token, body: {} })).status).toBe(200);
    expect((await student.get('/me')).status).toBe(403);
    expect((await api.app('POST', '/auth/refresh', { body: { refreshToken: student.refreshToken } })).status).toBe(401);
    expect((await api.login('suspended@tedix.test')).code).toBe('ACCOUNT_DISABLED');
    expect((await api.admin('POST', `/app_users/${student.id}/reactivate`, { token })).status).toBe(200);
    expect((await api.login('suspended@tedix.test')).status).toBe(200);
  });

  test('ADMIN-04 the dashboard counts the content', async ({ api }) => {
    const r = await api.admin('GET', '/dashboard/content', { token: await api.adminToken() });
    expect(r.status).toBe(200);
  });
});
