import { emailedToken, expect, test } from '../support/api';

test.describe('Guest', { tag: '@guest' }, () => {
  test('GUEST-01 starts with the default unit and 3 minutes', async ({ api }) => {
    const r = await api.app('POST', '/guest/start', { body: { deviceId: 'playwright-guest-01' } });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ created: true, guest: { state: 'not_started', remainingSeconds: 180 }, content: { unit: { id: 2 } } });
  });

  test('GUEST-02 the AHA exercise gives 50 XP only once', async ({ api }) => {
    const guest = await api.guest();
    expect((await guest.post('/guest/aha-completed')).data).toMatchObject({ credited: true, xpAwarded: 50, totalXp: 50 });
    expect((await guest.post('/guest/aha-completed')).data).toMatchObject({ credited: false, xpAwarded: 0, totalXp: 50 });
  });

  test('GUEST-03 nothing new can be started after the 3 minutes', async ({ api, db }) => {
    const guest = await api.guest();
    expect((await guest.post('/guest/timer/start')).data.state).toBe('active');
    await db.$executeRaw`UPDATE app_guest_accounts SET window_started_at = window_started_at - interval '200 seconds', window_ends_at = window_ends_at - interval '200 seconds' WHERE account_id = ${guest.id}`;
    const r = await guest.post('/lessons/1/sessions');
    expect([r.status, r.code]).toEqual([403, 'GUEST_WINDOW_ENDED']);
    expect((await guest.get('/guest/me')).data).toMatchObject({ state: 'ended', remainingSeconds: 0 });
  });

  test('GUEST-04 signing up keeps the XP of the guest', async ({ api }) => {
    const guest = await api.guest();
    await guest.post('/guest/aha-completed');
    const email = 'guest.keeps@tedix.test';
    const done = await api.signUp(email, { guestToken: guest.refreshToken });
    expect([done.status, done.data.guestProgressKept]).toEqual([201, true]);
    const session = await api.app('POST', '/signup/verify-email', { body: { token: await emailedToken(email) } });
    expect((await api.app('GET', '/me', { token: session.data.accessToken })).data).toMatchObject({ isGuest: false, xp: { total: 50 } });
  });

  test('GUEST-05 arenas, collection and payments need an account', async ({ api }) => {
    const guest = await api.guest();
    for (const path of ['/periodic-arena/campaigns', '/special-arena/campaigns', '/collection', '/me/subscription', '/me/parent-consent']) {
      const r = await guest.get(path);
      expect([path, r.status, r.code]).toEqual([path, 403, 'ACCOUNT_REQUIRED']);
    }
  });
});
