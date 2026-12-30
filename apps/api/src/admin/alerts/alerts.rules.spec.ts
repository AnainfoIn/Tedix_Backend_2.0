import { ALERT_GROUPS, ALERT_KINDS, AlertData, ALERTS, alertText, resourceOf, workOf } from './alerts.rules';

const SAMPLE: AlertData = {
  prizes_to_ship: { source: 'monthly', id: null, month: 11, year: 2026, name: 'Monthly titles, November 2026', count: 2 },
  parent_declined: { source: 'tip', id: 4, month: null, year: null, name: 'Tips', student: 'ana', accountId: 1 },
  tip_needs_prizes: { id: 4, name: 'Tips', voting: true },
  contact_message: { id: 9, student: 'ana', text: 'x'.repeat(200), accountId: null },
  new_reports: { exerciseId: 7, lessonId: null, count: 1, about: 'exercise 7' },
  dispute: { subscriptionId: 3, student: 'ana', accountId: 1, amount: '19.00 EUR', respondBy: null },
  subscription_review: { subscriptionId: 3, student: 'ana', accountId: 1, reason: 'Two subscriptions' },
  monthly_job: { month: 'November 2026', missing: 2, failed: false },
  arena_results_late: { id: 5, name: 'Winter Arena' },
  weekly_missing: { count: 1, grades: ['Grade 6, Romania'], weekStart: '2027-01-04T00:00:00Z' },
};

describe('the waiting work of admins', () => {
  it.each(ALERT_KINDS)('%s: says what waits and opens a page of the panel', (kind) => {
    const t = alertText(kind, SAMPLE[kind])!;
    expect(`${t.title} ${t.body} ${t.action.label}`).not.toMatch(/undefined|null|NaN|Invalid/);
    expect(t.action.to).toMatch(/^\/[a-z_/-]+/);
    expect(t.action.to).not.toMatch(/undefined|null/);
    expect(ALERT_GROUPS).toContain(ALERTS[kind].group);
    expect(t.body.length).toBeLessThan(260);
  });

  it('only roles that may do the work see it', () => {
    expect(workOf('Admin')).toContain('billing');
    for (const role of ['sub_admin', 'Editor', 'Viewer', '', null, undefined]) expect([role, workOf(role)]).toEqual([role, []]);
  });

  it('a prize belongs to the page where it is shipped; an unknown kind is not shown', () => {
    expect([resourceOf('prizes_to_ship', { source: 'monthly' }), resourceOf('prizes_to_ship', { source: 'tip' }), resourceOf('parent_declined', { source: 'campaign' })]).toEqual(['monthly_reward_configs', 'tip_competitions', 'campaigns']);
    expect(alertText('new_kind', {})).toBeNull();
  });
});
