import { APP_TIME_ZONE, dayOf, daysBetween, sqlDayEnd, sqlDayStart, sqlLocal, startOfDay } from './time-zone';

describe('the application time zone (India, Asia/Kolkata)', () => {
  it('is India time', () => expect(APP_TIME_ZONE).toBe('Asia/Kolkata'));

  it('counts days in India time: the day turns at 18:30 UTC', () => {
    expect(dayOf(new Date('2026-12-18T18:29:59Z'))).toBe('2026-12-18');
    expect(dayOf(new Date('2026-12-18T18:30:00Z'))).toBe('2026-12-19');
    expect(startOfDay(new Date('2026-12-19T02:00:00Z')).toISOString()).toBe('2026-12-18T18:30:00.000Z');
    expect(daysBetween(new Date('2026-12-18T18:00:00Z'), new Date('2026-12-18T19:00:00Z'))).toBe(1); // 23:30 → 00:30 IST
    expect(daysBetween(new Date('2026-12-18T00:00:00Z'), new Date('2026-12-18T18:00:00Z'))).toBe(0);
  });

  it('turns an admin day into the UTC wall-clock bounds of Rails columns', () => {
    expect(sqlDayStart('$1')).toBe("(($1::date)::timestamp AT TIME ZONE 'Asia/Kolkata' AT TIME ZONE 'UTC')");
    expect(sqlDayEnd('$2')).toBe("((($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' AT TIME ZONE 'UTC')");
    expect(sqlLocal('t.at')).toBe("((t.at) AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')");
  });
});
