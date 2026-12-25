import { AnswerRow, answerView, changeProblem, expectedPrice, needsAnswer, noticeTexts, shortestPeriod } from './price-change.rules';

const NOW = Date.UTC(2027, 10, 20);
const RENEWAL = Date.UTC(2027, 11, 25, 14, 31);
const from = { product_id: 1n, livemode: false, type: 'recurring', currency: 'eur', unit_amount: 1900n, recurring_interval: 'year', interval_count: 1, tax_behavior: 'unspecified', status: 'off_sale', audience: 'everyone', stripe_active: true, deleted_at: null };
const to = { ...from, unit_amount: 2500n, status: 'published' };
const row = (o: Partial<AnswerRow> = {}): AnswerRow => ({
  id: 5n, change_id: 1n, subscription_id: 1n, account_id: 1n, stripe_id: 'sub_1', status: 'asked', effective_at: new Date(RENEWAL), answer_by: new Date(RENEWAL - 86_400_000), old_amount: 1900n, new_amount: 2500n, currency: 'eur',
  notice_text: 'n', statement: 's', stripe_todo: null, no_answer: 'end', from_price_id: 1n, to_price_id: 2n, from_stripe: 'price_19', to_stripe: 'price_25', ...o,
});
const sub = (price: string, periodStart: number, cancel = false) => ({ cancel_at: null, cancel_at_period_end: cancel, items: { has_more: false, data: [{ id: 'si_1', current_period_start: periodStart / 1000, current_period_end: 0, price: { id: price } }] } }) as never;
const bought = { id: 1n, stripeId: 'price_19', unitAmount: 1900, currency: 'eur' };

describe('a higher price', () => {
  it('only between two prices that Stripe can swap without charging anything now', () => {
    expect(changeProblem(from, to)).toBeNull();
    for (const [f, t, why] of [
      [{}, { product_id: 2n }, /same product/], [{}, { currency: 'ron' }, /currency/], [{}, { recurring_interval: 'month' }, /same period/], [{}, { interval_count: 2 }, /same period/], [{}, { tax_behavior: 'exclusive' }, /tax/], [{ unit_amount: 0n }, {}, /free/i],
      [{}, { unit_amount: 1900n }, /higher/], [{}, { unit_amount: 1500n }, /higher/], [{}, { status: 'off_sale' }, /on sale/], [{}, { audience: 'test_accounts' }, /on sale/], [{}, { stripe_active: false }, /on sale/], [{}, { livemode: true }, /same product/],
    ] as const) expect(changeProblem({ ...from, ...f }, { ...to, ...t })).toMatch(why);
    expect([shortestPeriod('year', 1), shortestPeriod('month', 1), shortestPeriod('month', 3), shortestPeriod('month', 12)]).toEqual([365, 28, 84, 365]);
  });

  it('says both prices, the date, and what silence means', () => {
    const t = noticeTexts({ plan: 'Premium', oldAmount: 1900, newAmount: 2500, currency: 'eur', interval: 'year', intervalCount: 1, effectiveAt: new Date(RENEWAL), answerBy: new Date(RENEWAL - 86_400_000), noAnswer: 'end' });
    expect(t.notice).toBe('Today you pay 19.00 EUR per year for Premium. From 25 December 2027 the price is 25.00 EUR per year. You pay it only if you accept it, by 24 December 2027. Without your answer your Premium is not renewed and nothing is charged: it stays open until 25 December 2027.');
    expect(t.statement).toBe('I agree to pay 25.00 EUR per year for Premium from 25 December 2027, instead of 19.00 EUR per year.');
  });

  it('the price a subscription may have: bought or agreed to, and what its current period cost', () => {
    const yes = row({ status: 'accepted' });
    const before = RENEWAL - 365 * 86_400_000;
    const of = (s: never, rows: AnswerRow[]) => { const e = expectedPrice(s, bought, rows); return [e.stripeId, e.paidAmount]; };
    expect(of(sub('price_19', before), [yes])).toEqual(['price_19', 1900]);
    expect(of(sub('price_25', before), [yes])).toEqual(['price_25', 1900]);
    expect(of(sub('price_25', RENEWAL), [yes])).toEqual(['price_25', 2500]);
    // Never without the yes: then the bought price is expected, and the other one is a problem for an admin.
    for (const status of ['preparing', 'asked', 'declined', 'no_answer', 'missed', 'stopped', 'ended'] as const) expect(of(sub('price_25', RENEWAL), [row({ status })])).toEqual(['price_19', 1900]);
    expect(of(sub('price_25', before), [])).toEqual(['price_19', 1900]);
    expect(of(sub('price_25', before, true), [row({ status: 'declined' })])).toEqual(['price_25', 1900]);
    // A second increase later: the first one is the price now.
    const second = row({ id: 9n, status: 'accepted', from_stripe: 'price_25', to_stripe: 'price_30', old_amount: 2500n, new_amount: 3000n, effective_at: new Date(RENEWAL + 365 * 86_400_000) });
    expect(of(sub('price_30', RENEWAL), [second, yes])).toEqual(['price_30', 2500]);
    expect(of(sub('price_25', RENEWAL), [second, yes])).toEqual(['price_25', 2500]);
  });

  it('what can still be answered', () => {
    const can = (o: Partial<AnswerRow>, now = NOW) => answerView(row(o), now).actions;
    expect(can({})).toEqual({ accept: true, decline: true });
    expect(can({ status: 'accepted' })).toEqual({ accept: false, decline: true });
    expect(can({ status: 'declined' })).toEqual({ accept: true, decline: false });
    expect(can({ status: 'no_answer' })).toEqual({ accept: true, decline: false });
    expect(can({}, RENEWAL - 60_000)).toEqual({ accept: false, decline: true });
    expect(can({}, RENEWAL)).toEqual({ accept: false, decline: false });
    expect([needsAnswer(null, NOW), needsAnswer(row(), NOW), needsAnswer(row(), RENEWAL - 3_600_000), needsAnswer(row({ status: 'declined' }), NOW), needsAnswer(row({ status: 'declined', no_answer: 'keep' }), NOW), needsAnswer(row({ status: 'accepted' }), NOW)]).toEqual([false, false, true, true, false, false]);
  });
});
