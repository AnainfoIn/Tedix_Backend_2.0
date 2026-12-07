import { Prisma } from '@prisma/client';
import { SESSION_IDLE_CUTOFF_SQL, SESSION_IDLE_HOURS } from './lesson-session.constants';

describe('session idle cutoff SQL', () => {
  it('casts the hours to integer for make_interval (Prisma sends JS numbers as bigint)', () => {
    expect(SESSION_IDLE_CUTOFF_SQL.text).toBe("((now() AT TIME ZONE 'UTC') - make_interval(hours => $1::int))");
    expect(SESSION_IDLE_CUTOFF_SQL.values).toEqual([SESSION_IDLE_HOURS]);
  });

  it('keeps the cast when embedded in a larger query', () => {
    const q = Prisma.sql`SELECT id FROM lesson_sessions WHERE account_id = ${1n} AND COALESCE(last_activity_at, started_at) >= ${SESSION_IDLE_CUTOFF_SQL}`;
    expect(q.text).toContain('make_interval(hours => $2::int)');
    expect(q.values).toEqual([1n, 24]);
  });

  it('is 24 hours', () => {
    expect(SESSION_IDLE_HOURS).toBe(24);
  });
});
