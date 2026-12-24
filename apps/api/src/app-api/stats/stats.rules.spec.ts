import { averageGrade, bestPart, compareGrades, firstDayOf, LessonDone, monthBefore, overviewStats, partsOf, periodAfter, periodBefore, periodOf, PeriodOutOfRange, periodStats, resolvePeriod, StatsHistory } from './stats.rules';

const lesson = (lessonId: string, day: string, firstTry: number, total = 10): LessonDone => ({ lessonId, day, firstTry, total });
const history = (h: Partial<StatsHistory> = {}): StatsHistory => ({ lessons: [], seconds: [], beaten: [], ...h });
const NOV = { from: '2026-11-01', to: '2026-11-30' };

describe('statistics: periods', () => {
  it('weeks are Monday to Sunday, months and years calendar ones', () => {
    for (const day of ['2026-11-16', '2026-11-18', '2026-11-22']) expect(periodOf('week', day)).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(periodOf('week', '2027-01-01')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    expect(periodOf('month', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(periodOf('month', '2026-12-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodOf('year', '2026-07-04')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(periodBefore('month', periodOf('month', '2027-01-15'))).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodAfter('week', periodOf('week', '2026-12-31'))).toEqual({ from: '2027-01-04', to: '2027-01-10' });
  });

  it('the parts: 7 days, weeks cut at the month\'s edges, 12 months', () => {
    expect(partsOf('week', periodOf('week', '2026-11-18')).map((p) => p.from)).toEqual(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']);
    // November 2026 starts on a Sunday and ends on a Monday.
    expect(partsOf('month', NOV)).toEqual([
      { from: '2026-11-01', to: '2026-11-01' }, { from: '2026-11-02', to: '2026-11-08' }, { from: '2026-11-09', to: '2026-11-15' },
      { from: '2026-11-16', to: '2026-11-22' }, { from: '2026-11-23', to: '2026-11-29' }, { from: '2026-11-30', to: '2026-11-30' },
    ]);
    const months = partsOf('year', periodOf('year', '2028-01-01'));
    expect([months.length, months[1], months[11]]).toEqual([12, { from: '2028-02-01', to: '2028-02-29' }, { from: '2028-12-01', to: '2028-12-31' }]);
  });

  it('a month before: the same day, or the last one of a shorter month', () => {
    expect(monthBefore('2026-12-24')).toBe('2026-11-24');
    expect(monthBefore('2026-03-31')).toBe('2026-02-28');
    expect(monthBefore('2028-03-30')).toBe('2028-02-29');
    expect(monthBefore('2027-01-05')).toBe('2026-12-05');
  });

  it('starts at the first activity, never before the account; today without any', () => {
    const h = history({ lessons: [lesson('1', '2026-05-06', 5)], seconds: [{ day: '2026-05-02', seconds: 0 }], beaten: [{ day: '2026-06-01', count: 1 }] });
    expect(firstDayOf(h, null, '2026-01-01', '2026-12-24')).toBe('2026-05-02');
    expect(firstDayOf(h, '2026-04-20', '2026-01-01', '2026-12-24')).toBe('2026-04-20');
    expect(firstDayOf(h, '2026-04-20', '2026-05-01', '2026-12-24')).toBe('2026-05-01');
    expect(firstDayOf(history(), null, '2024-02-26', '2026-12-24')).toBe('2026-12-24');
  });

  it('navigation stops at the first period and at the current one; outside: refused with the allowed dates', () => {
    const [first, today] = ['2026-10-28', '2026-11-18'];
    expect(resolvePeriod('week', undefined, first, today)).toEqual({ period: { from: '2026-11-16', to: '2026-11-22' }, inProgress: true, navigation: { previous: '2026-11-09', next: null } });
    expect(resolvePeriod('week', '2026-10-26', first, today)).toMatchObject({ inProgress: false, navigation: { previous: null, next: '2026-11-02' } });
    // A later day of the current period is still the current period.
    expect(resolvePeriod('year', '2026-12-31', first, today)).toMatchObject({ inProgress: true, navigation: { previous: null, next: null } });
    for (const date of ['2026-10-25', '2026-11-23']) {
      try {
        resolvePeriod('week', date, first, today);
        throw new Error('not refused');
      } catch (e) {
        expect(e).toBeInstanceOf(PeriodOutOfRange);
        expect((e as PeriodOutOfRange).allowed).toEqual({ from: '2026-10-26', to: today });
      }
    }
  });
});

describe('statistics: calculations', () => {
  it('average grade: each Lesson once with its best grade in the range, 1 at least, Lessons without exercises left out', () => {
    const lessons = [lesson('1', '2026-11-02', 4), lesson('1', '2026-11-20', 9), lesson('1', '2026-12-01', 10), lesson('2', '2026-11-05', 7), lesson('3', '2026-11-06', 0), lesson('4', '2026-11-07', 0, 0)];
    expect(averageGrade(lessons, NOV)).toBe(5.7); // (9 + 7 + 1) / 3
    expect(averageGrade(lessons, { from: '2026-11-01', to: '2026-11-08' })).toBe(4); // (4 + 7 + 1) / 3
    expect(averageGrade([lesson('4', '2026-11-07', 0, 0)], NOV)).toBeNull();
    // Its own row counted twice can never pass 10.
    expect(averageGrade([lesson('1', '2026-11-07', 3, 2)], NOV)).toBe(10);
  });

  it('compares grades as they are shown; no comparison without both', () => {
    expect(compareGrades(8.1, 7.8)).toEqual({ averageGrade: 7.8, change: 0.3, trend: 'up' });
    expect(compareGrades(6.4, 7)).toEqual({ averageGrade: 7, change: -0.6, trend: 'down' });
    expect(compareGrades(7, 7)).toEqual({ averageGrade: 7, change: 0, trend: 'same' });
    expect([compareGrades(null, 7), compareGrades(7, null)]).toEqual([null, null]);
  });

  it('the best part: the highest average, the latest when equal, a day, a week or a month', () => {
    const lessons = [lesson('1', '2026-11-03', 9), lesson('2', '2026-11-17', 9), lesson('3', '2026-11-18', 8), lesson('4', '2026-10-05', 9)];
    expect(bestPart('month', NOV, lessons)).toEqual({ unit: 'week', from: '2026-11-02', to: '2026-11-08', averageGrade: 9 });
    expect(bestPart('week', periodOf('week', '2026-11-18'), lessons)).toEqual({ unit: 'day', from: '2026-11-17', to: '2026-11-17', averageGrade: 9 });
    expect(bestPart('year', periodOf('year', '2026-01-01'), [...lessons, lesson('5', '2026-12-01', 9)])).toEqual({ unit: 'month', from: '2026-12-01', to: '2026-12-31', averageGrade: 9 });
    expect(bestPart('month', NOV, [])).toBeNull();
  });

  it('a period: different Lessons, seconds added before rounding down, only its own days', () => {
    const h = history({
      lessons: [lesson('1', '2026-11-16', 8), lesson('1', '2026-11-22', 6), lesson('4', '2026-11-17', 0, 0), lesson('1', '2026-11-10', 5), lesson('2', '2026-11-23', 10)],
      seconds: [{ day: '2026-11-15', seconds: 600 }, { day: '2026-11-16', seconds: 50 }, { day: '2026-11-22', seconds: 75 }],
      beaten: [{ day: '2026-11-16', count: 2 }, { day: '2026-11-22', count: 1 }, { day: '2026-11-23', count: 5 }],
    });
    expect(periodStats('week', periodOf('week', '2026-11-18'), h)).toEqual({
      averageGrade: 8, lessonsFinished: 2, minutesSpent: 2, challengesBeaten: 3, comparison: { averageGrade: 5, change: 3, trend: 'up' },
      best: { unit: 'day', from: '2026-11-16', to: '2026-11-16', averageGrade: 8 },
    });
  });

  it('the overview: the whole history, against the whole history of a month ago', () => {
    const lessons = [lesson('1', '2026-10-01', 5), lesson('1', '2026-11-25', 9), lesson('2', '2026-11-24', 7)];
    expect(overviewStats({ lessons, beaten: [{ day: '2026-05-01', count: 2 }, { day: '2026-12-24', count: 1 }] }, '2026-12-24')).toEqual({
      averageGrade: 8, comparison: { averageGrade: 6, change: 2, trend: 'up' }, lessonsFinished: 2, challengesBeaten: 3, // before: (5 + 7) / 2
    });
    expect(overviewStats({ lessons: [], beaten: [] }, '2026-12-24')).toEqual({ averageGrade: null, comparison: null, lessonsFinished: 0, challengesBeaten: 0 });
  });
});
