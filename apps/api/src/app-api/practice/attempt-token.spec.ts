import { readAttempt, signAttempt } from './attempt-token';

const SECRET = 'test-secret-test-secret-test-secret-1234';
const claims = { a: '7', e: 812, v: '55', s: 424242, src: 'challenge' as const, exp: Math.floor(Date.now() / 1000) + 60 };

describe('attempt tokens', () => {
  it('round-trips the claims', () => {
    expect(readAttempt(SECRET, signAttempt(SECRET, claims))).toEqual(claims);
  });
  it('refuses a changed body, another secret, junk and an expired token', () => {
    const token = signAttempt(SECRET, claims);
    const [, sig] = token.split('.');
    const forged = `${Buffer.from(JSON.stringify({ ...claims, s: 1 })).toString('base64url')}.${sig}`;
    expect(readAttempt(SECRET, forged)).toBeNull();
    expect(readAttempt(SECRET + 'x', token)).toBeNull();
    expect(readAttempt(SECRET, 'not-a-token')).toBeNull();
    expect(readAttempt(SECRET, 42)).toBeNull();
    expect(readAttempt(SECRET, signAttempt(SECRET, { ...claims, exp: Math.floor(Date.now() / 1000) - 1 }))).toBeNull();
  });
});
