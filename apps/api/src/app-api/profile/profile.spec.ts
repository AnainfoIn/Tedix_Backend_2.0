import { Prisma } from '@prisma/client';
import { entitlementOf } from '../entitlements/entitlements.rules';
import { DefaultUnitService, isMathSubject, UnitView } from '../accounts/default-unit.service';
import { currentUnitSchema, meSchema } from './profile.schemas';
import { ProfileService } from './profile.service';

describe('default unit', () => {
  it('recognises Mathematics in any of the app languages, without accents or case', () => {
    for (const name of ['Mathematics', 'Matematică', 'MATEMATICA', ' maths ', 'Mathématiques', 'Mathematik']) expect(isMathSubject(name)).toBe(true);
    for (const name of ['Physics', 'Limba română', '', null]) expect(isMathSubject(name)).toBe(false);
  });

  it('accepts a unit of any grade of the student\'s country', () => {
    const s = new DefaultUnitService();
    const unit: UnitView = { id: 1, name: 'Fractions', countryId: 1, grade: { id: 7, name: 'Grade 5' }, subject: null, master: null, main: null };
    expect(s.inCountry(unit, 1)).toBe(true);
    expect(s.inCountry({ ...unit, grade: { id: 12, name: 'Grade 12' } }, 1)).toBe(true);
    expect(s.inCountry(unit, 2)).toBe(false);
    expect(s.inCountry(unit, null)).toBe(false);
  });
});

/** Units of country 1 in two grades (9 = the account grade, 12 = another), and one unit of country 2. */
const UNITS: Record<number, Record<string, unknown>> = {
  90: { id: 90n, name: 'Linear equations', country_id: 1n, grade_id: 9n, grade_name: 'Grade 9', subject_id: 3n, subject_name: 'Matematică', master_id: 30n, master_name: 'Algebra', main_id: 300n, main_name: 'Equations' },
  120: { id: 120n, name: 'Derivatives', country_id: 1n, grade_id: 12n, grade_name: 'Grade 12', subject_id: 3n, subject_name: 'Matematică', master_id: 31n, master_name: 'Calculus', main_id: 310n, main_name: 'Analysis' },
  500: { id: 500n, name: 'Other country', country_id: 2n, grade_id: 40n, grade_name: 'Year 9', subject_id: null, subject_name: null, master_id: null, master_name: null, main_id: null, main_name: null },
};

/** A Grade 9 student's profile in a fake database: answers the profile, unit and default-unit queries, records the saves. */
class FakeDb {
  profile = { id: 60n, unitid: null as string | null, country_id: 1n, category_id: 9n };
  saves: Array<{ unitid: string; unit_name: string; topic_name: string | null }> = [];
  writes: string[] = [];
  $transaction = async (fn: (tx: any) => any) => fn(this);
  $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => this.run(Prisma.sql(strings, ...values));
  $executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => this.run(Prisma.sql(strings, ...values));
  private run(q: Prisma.Sql): any {
    const t = q.text.replace(/\s+/g, ' ').trim();
    const v = q.values as any[];
    if (t.startsWith('SELECT id, unitid, country_id, category_id FROM bx_block_profile_profiles')) return [{ ...this.profile }];
    if (t.startsWith('SELECT a.id, a.email')) {
      // GET /me: the account grade comes from the profile's own grade column (category_id), never from the unit.
      const grade = this.profile.category_id === 9n ? { grade_id: 9n, grade_name: 'Grade 9' } : { grade_id: this.profile.category_id, grade_name: '?' };
      return [{ id: 7n, email: 'student@tedix.test', total_xp: 120, medals: 0, learning_premium: false, payment_premium: false, login_count: 3,
        last_sign_in_at: null, previous_sign_in_at: null, onboarding_challenge_completed: false, tedix_discovery_completed: false, streak_active_dates: [],
        role_id: 4n, role_name: 'Student', language_id: 4n, language_name: 'Romanian', language_code: 'ro', profile_id: 60n, user_name: 'test2',
        first_name: null, last_name: null, phone: null, parent_phone: null, parent_email: null, teacher_email: null, favorite_color: 'blue',
        avatar_health: null, daily_goal: null, streak_goal: null, daily_goal_count: 0, daily_notification: true,
        country_id: 1n, country_name: 'Romania', ...grade, city_id: null, city_name: null, school_id: null, school_name: null }];
    }
    // The streak (streak/streak.service.ts): no session tables in this fake database, so no active days.
    if (t.startsWith('SELECT table_name AS name FROM information_schema.tables')) return [];
    if (t.includes('FROM bx_block_profile_units u')) return UNITS[Number(v[0])] ? [UNITS[Number(v[0])]] : [];
    if (t.startsWith('SELECT id, name FROM sub_categories')) return [{ id: 3n, name: 'Matematică' }];
    if (t.startsWith('SELECT l.unit_id FROM bx_block_profile_lessons')) return Number(v[1]) === 9 ? [{ unit_id: 90n }] : [];
    if (t.startsWith('UPDATE bx_block_profile_profiles SET unitid')) {
      this.writes.push(t);
      this.saves.push({ unitid: v[0], unit_name: v[1], topic_name: v[2] });
      this.profile.unitid = v[0];
      return 1;
    }
    throw new Error(`unexpected SQL: ${t}`);
  }
}

describe('current unit of a Grade 9 student (GET and PUT /me/unit)', () => {
  const setup = () => {
    const db = new FakeDb();
    return { db, service: new ProfileService(db as any, new DefaultUnitService(), { pending: async () => null } as any, { worn: async () => null } as any, { of: async () => entitlementOf({ totalXp: 0, paymentPremium: false, hasGrants: false, grants: [] }) } as any) };
  };

  it('PUT saves a Grade 12 unit with its own grade and names; the account grade is not touched', async () => {
    const { db, service } = setup();
    const r = await service.selectUnit(7n, 120);
    expect(r).toEqual({
      unit: { id: 120, name: 'Derivatives', countryId: 1, grade: { id: 12, name: 'Grade 12' }, subject: { id: 3, name: 'Matematică' }, master: { id: 31, name: 'Calculus' }, main: { id: 310, name: 'Analysis' } },
      source: 'selected',
    });
    expect(db.saves).toEqual([{ unitid: '120', unit_name: 'Derivatives', topic_name: 'Calculus' }]);
    expect(db.writes.join(' ')).not.toMatch(/category_id|\bgrade\b/);
    expect(db.profile.category_id).toBe(9n);
  });

  it('GET keeps the saved Grade 12 unit (no reset to a Grade 9 default)', async () => {
    const { db, service } = setup();
    db.profile.unitid = '120';
    const r = await service.currentUnit(7n);
    expect(r.source).toBe('saved');
    expect(r.unit?.id).toBe(120);
    expect(r.unit?.grade).toEqual({ id: 12, name: 'Grade 12' });
    expect(db.saves).toHaveLength(0);
  });

  it('PUT refuses a unit of another country and an unknown unit; nothing is saved', async () => {
    const { db, service } = setup();
    await expect(service.selectUnit(7n, 500)).rejects.toMatchObject({ status: 422, code: 'UNIT_NOT_IN_GRADE' });
    await expect(service.selectUnit(7n, 999)).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(db.saves).toHaveLength(0);
  });

  it('GET with nothing usable saved assigns the default of the account grade (Grade 9)', async () => {
    const { db, service } = setup();
    db.profile.unitid = '500'; // another country: not kept
    const r = await service.currentUnit(7n);
    expect(r.source).toBe('default');
    expect(r.unit?.grade).toEqual({ id: 9, name: 'Grade 9' });
    expect(db.saves).toEqual([{ unitid: '90', unit_name: 'Linear equations', topic_name: 'Algebra' }]);
  });

  it('GET /me: account grade stays Grade 9; unit and unitSource are the saved Grade 12 unit', async () => {
    const { db, service } = setup();
    db.profile.unitid = '120';
    const me = await service.me(7n);
    expect(me.grade).toEqual({ id: 9, name: 'Grade 9' });
    expect(me.unit?.id).toBe(120);
    expect(me.unit?.grade).toEqual({ id: 12, name: 'Grade 12' });
    expect(me.unitSource).toBe('saved');
    expect(db.saves).toHaveLength(0);
    expect(Object.keys(me).sort()).toEqual(Object.keys(meSchema.shape).sort()); // same fields as before, none added
    expect(() => meSchema.parse(me)).not.toThrow();
  });

  it('PUT, then GET /me/unit and GET /me agree on the Grade 12 unit; the account grade never changes', async () => {
    const { db, service } = setup();
    db.profile.unitid = '90'; // currently on a Grade 9 unit
    const put = await service.selectUnit(7n, 120);
    const get = await service.currentUnit(7n);
    const me = await service.me(7n);
    expect(put.source).toBe('selected');
    expect(get.source).toBe('saved');
    expect(get.unit).toEqual(put.unit);
    expect(me.unit).toEqual(put.unit);
    expect(me.unitSource).toBe('saved');
    expect(put.unit.grade).toEqual({ id: 12, name: 'Grade 12' });
    expect(me.grade).toEqual({ id: 9, name: 'Grade 9' });
    expect(db.profile.category_id).toBe(9n);
    expect(db.writes.join(' ')).not.toMatch(/category_id|\bgrade\b/);
    for (const r of [put, get]) {
      expect(Object.keys(r).sort()).toEqual(Object.keys(currentUnitSchema.shape).sort());
      expect(() => currentUnitSchema.parse(r)).not.toThrow();
    }
  });

  it('switching back to a Grade 9 unit works the same way', async () => {
    const { db, service } = setup();
    await service.selectUnit(7n, 120);
    const back = await service.selectUnit(7n, 90);
    expect(back.unit.grade).toEqual({ id: 9, name: 'Grade 9' });
    expect((await service.me(7n)).unit?.id).toBe(90);
    expect(db.saves.map((x) => x.unitid)).toEqual(['120', '90']);
  });
});
