import {
  addDays,
  dailyGoalKeyOf,
  dailyGoalOf,
  monthOf,
  monthRange,
  streakGoalKeyOf,
  streakGoalOf,
  streakOf,
} from './streak.rules';

describe('Streak rules', () => {
  const today = '2026-12-21';

  it('starts at 1 on the first active day, and counts each day once', () => {
    expect(streakOf([], today)).toEqual({ current: 0, startedOn: null, lastActiveOn: null, todayActive: false, longest: 0 });
    expect(streakOf([today, today, today], today)).toMatchObject({ current: 1, startedOn: today, todayActive: true, longest: 1 });
  });

  it('continues day after day, and is kept until today ends (yesterday was the last active day)', () => {
    const days = ['2026-12-18', '2026-12-19', '2026-12-20'];
    expect(streakOf(days, today)).toMatchObject({ current: 3, startedOn: '2026-12-18', todayActive: false, lastActiveOn: '2026-12-20' });
    expect(streakOf([...days, today], today)).toMatchObject({ current: 4, startedOn: '2026-12-18', todayActive: true });
  });

  it('resets to 0 after a whole missed day, and starts again at 1', () => {
    expect(streakOf(['2026-12-18', '2026-12-19'], today)).toMatchObject({ current: 0, startedOn: null, lastActiveOn: '2026-12-19', longest: 2 });
    expect(streakOf(['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-19', today], today)).toMatchObject({ current: 1, startedOn: today, longest: 3 });
  });

  it('keeps counting after the goal (no reset at the goal, as Rails did)', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => addDays('2026-12-10', i));
    expect(streakOf(twelve, today)).toMatchObject({ current: 12, startedOn: '2026-12-10', longest: 12 });
  });

  it('ignores days after today and works across months and years', () => {
    expect(streakOf(['2026-12-31', '2027-01-01', '2027-01-02'], '2027-01-02')).toMatchObject({ current: 3, startedOn: '2026-12-31' });
    expect(streakOf([today, '2026-12-22'], today)).toMatchObject({ current: 1, lastActiveOn: today });
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('goals: Rails enum values ↔ numbers, defaults 1 lesson and 2 days', () => {
    expect([dailyGoalOf('super_easy'), dailyGoalOf('easy'), dailyGoalOf('really_committed'), dailyGoalOf('totally_dedicated')]).toEqual([1, 2, 3, 4]);
    expect([streakGoalOf('easy'), streakGoalOf('dedicated'), streakGoalOf('super_dedicated'), streakGoalOf('wow_look_at_you')]).toEqual([2, 4, 7, 10]);
    expect([dailyGoalOf(null), dailyGoalOf('odd'), streakGoalOf(null), streakGoalOf('')]).toEqual([1, 1, 2, 2]);
    expect([dailyGoalKeyOf(3), dailyGoalKeyOf(5), streakGoalKeyOf(7), streakGoalKeyOf(3)]).toEqual(['really_committed', null, 'super_dedicated', null]);
  });

  it('calendar month: YYYY-MM or the current month', () => {
    expect(monthOf(undefined, today)).toBe('2026-12');
    expect(monthOf('2026-02', today)).toBe('2026-02');
    expect(monthOf('2026-13', today)).toBeNull();
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2027-01-01' });
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-03-01' });
  });
});
