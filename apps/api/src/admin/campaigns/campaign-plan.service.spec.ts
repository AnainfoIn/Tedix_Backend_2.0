import { AUTO_LESSONS, autoLessonIds, idsOf } from './campaign-plan.service';

const lesson = (id: number, startDate: string | null, endDate: string | null, eligible = true) => ({ id, startDate, endDate, eligible });

describe('campaign lessons: automatic selection (Rails auto_lessons_by_subject, eligible lessons only)', () => {
  const today = '2026-12-11';

  it('the eligible lessons that ran in the last 3 months, most recent first', () => {
    const ids = autoLessonIds([
      lesson(1, '2026-12-01', '2026-12-20'),
      lesson(2, '2026-10-01', '2026-10-31'),
      lesson(3, '2026-11-01', '2026-11-30', false), // no Challenge exercises
      lesson(4, '2026-06-01', '2026-06-30'), // ended more than 3 months ago
      lesson(5, '2027-01-05', '2027-01-30'), // not started
    ], today);
    expect(ids).toEqual([1, 2]);
  });

  it('10 at most', () => {
    const many = Array.from({ length: 14 }, (_, i) => lesson(i + 1, `2026-11-${String(i + 1).padStart(2, '0')}`, '2026-12-31'));
    const ids = autoLessonIds(many, today);
    expect(ids).toHaveLength(AUTO_LESSONS);
    expect(ids[0]).toBe(14);
  });

  it('none ran in the last 3 months: the most recently started eligible ones, then undated ones', () => {
    expect(autoLessonIds([lesson(1, '2025-01-01', '2025-02-01'), lesson(2, '2025-05-01', '2025-06-01'), lesson(3, null, null), lesson(4, '2027-02-01', '2027-03-01')], today))
      .toEqual([2, 1, 3, 4]);
  });

  it('nothing eligible: nothing selected', () => {
    expect(autoLessonIds([lesson(1, '2026-12-01', '2026-12-20', false)], today)).toEqual([]);
  });

  it('ids from a query string or a body', () => {
    expect(idsOf('3,1,3,,x,-2')).toEqual([3, 1]);
    expect(idsOf([5, '6', 5])).toEqual([5, 6]);
  });
});
