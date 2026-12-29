import { emailedToken, expect, PASSWORD, test } from '../support/api';

test.describe('Account', { tag: '@account' }, () => {
  test('ACCOUNT-01 saves a changed name and leaves the rest', async ({ api }) => {
    const student = await api.student('editor');
    expect((await student.patch('/me', { firstName: 'Ioana' })).status).toBe(200);
    expect((await student.get('/me')).data).toMatchObject({ firstName: 'Ioana', lastName: 'Popescu', userName: 'editor' });
  });

  test('ACCOUNT-02 a wrong current password changes nothing', async ({ api }) => {
    const student = await api.student('wrongpass');
    const r = await student.post('/me/password', { currentPassword: 'nope', password: 'Better2026', passwordConfirmation: 'Better2026' });
    expect([r.status, Object.keys(r.errors!)]).toEqual([422, ['currentPassword']]);
    expect((await api.login('wrongpass@tedix.test')).status).toBe(200);
  });

  test('ACCOUNT-03 a new password signs out the other devices, not this one', async ({ api }) => {
    const [here, other] = [await api.student('newpass'), await api.student('newpass')];
    const r = await here.post('/me/password', { currentPassword: PASSWORD, password: 'Better2026', passwordConfirmation: 'Better2026' });
    expect(r.status).toBe(200);
    expect((await api.app('GET', '/me', { token: r.data.accessToken })).status).toBe(200);
    expect((await other.get('/me')).status).toBe(401);
    expect((await api.login('newpass@tedix.test', 'Better2026')).status).toBe(200);
  });

  test('ACCOUNT-04 a deleted account cannot sign in again', async ({ api }) => {
    const student = await api.student('leaver');
    expect((await student.post('/me/delete', { password: 'nope' })).status).toBe(422);
    expect((await student.post('/me/delete', { password: PASSWORD })).status).toBe(200);
    expect((await student.get('/me')).status).toBe(401);
    expect((await api.login('leaver@tedix.test')).status).toBe(401);
  });
});

test.describe('Parent consent', { tag: '@parent' }, () => {
  test('PARENT-01 the parent answers from the emailed link', async ({ api }) => {
    const student = await api.student('parent');
    const email = 'mum@example.com';
    expect((await student.put('/me/parent-consent', { parentEmail: email, parentPhone: '+40712345679' })).data.status).toBe('pending');
    const token = await emailedToken(email);
    const answer = (decision: string) => api.app('POST', '/parent-consent/decide', { body: { token, decision } });
    expect((await api.app('POST', '/parent-consent/view', { body: { token } })).data).toMatchObject({ childFirstName: 'Maria', canDecide: true });
    expect((await answer('accept')).data.status).toBe('accepted');
    expect((await answer('decline')).code).toBe('PARENT_CONSENT_DECIDED');
    expect((await student.get('/me/parent-consent')).data.status).toBe('accepted');
  });

  test('PARENT-02 an unknown link is refused', async ({ api }) => {
    expect((await api.app('POST', '/parent-consent/view', { body: { token: 'pc_unknown' } })).code).toBe('TOKEN_INVALID');
  });
});

test.describe('Contact', { tag: '@contact' }, () => {
  test('CONTACT-01 sends a message, then refuses the same one again', async ({ api, db }) => {
    const student = await api.student('contact');
    expect(Object.keys((await student.post('/contact', { message: 'short' })).errors!)).toEqual(['message']);
    const body = { message: 'I finished the lesson but got no XP.' };
    const sent = await student.post('/contact', body);
    expect([sent.status, sent.data.replyTo]).toEqual([201, 'contact@tedix.test']);
    // Past the limit of one message a minute.
    await db.$executeRaw`UPDATE contacts SET created_at = created_at - interval '2 minutes' WHERE account_id = ${student.id}`;
    const again = await student.post('/contact', body);
    expect([again.status, again.code]).toEqual([409, 'DUPLICATE_MESSAGE']);
  });
});

test.describe('Subscription', { tag: '@payments' }, () => {
  test('PAY-01 a new student has no Premium and no subscription', async ({ api }) => {
    const student = await api.student('payer');
    expect((await student.get('/me/premium')).data).toMatchObject({ tier: 'freemium', premium: false });
    expect((await student.get('/me/subscription')).data).toMatchObject({ state: 'none', plan: null });
  });

  test('PAY-02 a plan that is not on sale cannot be bought', async ({ api }) => {
    const student = await api.student('payer');
    expect((await student.get('/billing/plans')).data.plans).toEqual([]);
    expect((await student.post('/me/subscription/checkout', { planId: 1 })).status).toBeGreaterThanOrEqual(400);
    expect((await student.get('/me/premium')).data.premium).toBe(false);
  });

  test('PAY-03 a payment message without a signature of Stripe is refused', async ({ api }) => {
    const r = await api.app('POST', '/webhooks/stripe', { body: { type: 'checkout.session.completed' } });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });
});
