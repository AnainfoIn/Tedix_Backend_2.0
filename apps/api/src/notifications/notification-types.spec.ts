import { failureOf } from '../mail/mail.service';
import { NOTIFICATION_KINDS, NotificationData, ordinal, prizesOf, SCREENS, show } from './notification-types';
import { shippedMessage, wonEmail, wonOf } from './prize-messages';

const SAMPLE: NotificationData = {
  arena_open: { arenaId: 1, arena: 'Winter Arena', arenaType: 'periodic' },
  arena_last_day: { arenaId: 1, arena: 'Winter Arena', arenaType: 'special', attemptsLeft: 1 },
  arena_results: { arenaId: 1, arena: 'Winter Arena', arenaType: 'periodic', place: 12, league: 'legend' },
  weekly_open: { challengeId: 1, challenge: null },
  tip_open: { tipId: 1, tip: 'Tips' },
  tip_voting_open: { tipId: 1, tip: 'Tips' },
  tip_results: { tipId: 1, tip: 'Tips', place: null },
  monthly_titles: { month: 11, year: 2026, titles: ['Best Achiever', 'Best Puzzle Mixer'], prizes: ['monthly-3'], xp: 200 },
  prize_reminder: { prizes: ['tip-1'], covers: ['tip-1'], count: 1, gift: null, askParent: false },
  parent_answered: { accepted: false },
  parent_link_expired: {},
  prize_shipped: { prizes: ['tip-1'], gift: null, tracking: null },
  prize_delivered: { prizes: ['tip-1'], gift: null },
  shield_complete: { shieldId: 1, shield: 'Dreamy' },
  learning_premium_on: { xp: 1000 },
  learning_premium_off: { xp: 990 },
  welcome: {},
  report_resolved: { exerciseId: null, lesson: null },
  premium_active: { gift: true, until: null, amount: null },
  payment_problem: { until: '2027-01-15T00:00:00Z' },
  price_question: { reminder: true, from: '2027-01-15T00:00:00Z' },
  premium_renews: { on: '2027-01-15T00:00:00Z', amount: '19.00 EUR' },
  premium_ended: { learning: false },
  premium_ends_soon: { on: '2027-01-15T00:00:00Z' },
  announcement: { title: 'Hello', text: 'Text' },
};

describe('the texts of notifications', () => {
  it.each(NOTIFICATION_KINDS)('%s: a title, a text and a screen the app knows, with nothing missing in them', (kind) => {
    const s = show(kind, SAMPLE[kind])!;
    expect(s.title.length).toBeGreaterThan(3);
    expect(s.body.length).toBeGreaterThan(3);
    expect(`${s.title} ${s.body}`).not.toMatch(/undefined|null|NaN|Invalid|\(\)| {2}/);
    if (s.action) expect(SCREENS).toContain(s.action.screen);
  });

  it('the button follows the prize: claim one, claim several, see it after the claim', () => {
    const d = { ...SAMPLE.arena_results, prizes: ['periodic-1', 'periodic-2'], gift: 'Headphones', xp: 40 };
    const label = (toClaim: string[]) => show('arena_results', d, { toClaim: new Set(toClaim) })!.action;
    expect(show('arena_results', d)!.body).toBe('Your prize: Headphones and 40 XP. Tell us where to send it.');
    expect(label(['periodic-1', 'periodic-2'])).toEqual({ label: 'Claim prizes', screen: 'prize', params: {} });
    expect(label(['periodic-2'])).toEqual({ label: 'Claim prize', screen: 'prize', params: { prizeId: 'periodic-2' } });
    expect(label([])).toMatchObject({ label: 'See prize' });
  });

  it('a kind of a newer version is not shown, and strange data does no harm', () => {
    expect(show('something_new', {})).toBeNull();
    expect(show('constructor', {})).toBeNull();
    expect(prizesOf({ prizes: ['periodic-1', 'x-1', "tip-1'; DROP", 7] })).toEqual(['periodic-1']);
    expect(prizesOf(null)).toEqual([]);
  });

  it('places', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 102, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '102nd', '111th']);
  });
});

describe('prizes', () => {
  it('an email only for a physical prize', () => {
    const xp = wonOf([{ key: 'tip-1', gift: null, xp: 40 }]);
    const both = wonOf([{ key: 'tip-1', gift: null, xp: 40 }, { key: 'tip-2', gift: 'Board', xp: null }]);
    expect(wonEmail(xp, 'x', 'https://a.b')).toBeUndefined();
    expect(both).toEqual({ prizes: ['tip-1', 'tip-2'], gift: 'Board', xp: 40 });
    expect(wonEmail(both, 'You finished 1st', 'https://a.b')).toMatchObject({ template: 'prize-won', values: { headline: 'You finished 1st', detail: 'Board' } });
  });

  it('the shipping email goes to the address of the delivery, else to the account', () => {
    const p = { key: 'tip-1' as const, accountId: 1n, gift: 'Board', tracking: 'RO1' };
    expect(shippedMessage({ ...p, email: ' mum@x.ro ' }, 'https://a.b').email).toMatchObject({ to: 'mum@x.ro', values: { detail: 'Tracking number: RO1' } });
    expect(shippedMessage({ ...p, email: null }, 'https://a.b').email).not.toHaveProperty('to');
  });
});

describe('why an email failed', () => {
  it.each([
    [{ code: 'EENVELOPE', responseCode: 550 }, /does not exist/, true],
    [{ code: 'EENVELOPE', responseCode: 452 }, /full/, false],
    [{ code: 'EENVELOPE', responseCode: 450 }, /450/, false],
    [{ code: 'EAUTH', responseCode: 535 }, /sign-in/, false],
    [{ code: 'ETIMEDOUT' }, /did not answer/, false],
    // Refused after the address was taken (spam rules, the sender): another try can pass.
    [{ code: 'EMESSAGE', responseCode: 550 }, /refused the email \(550\)/, false],
    [undefined, /could not be sent/, false],
  ])('%j', (error, reason, final) => {
    expect(failureOf(error)).toEqual({ reason: expect.stringMatching(reason), final });
  });
});
