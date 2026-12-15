import { deletedEmail, deletedUserName, Place, PlaceFacts, placeChanges, textChanges, TextValues } from './account.rules';

const current: TextValues = {
  userName: 'maria.p',
  firstName: 'Maria',
  lastName: 'Popescu',
  phone: '0712345678', // old data: no "+", the old app accepted it
  parentPhone: '+40712345679',
  parentEmail: 'parent@example.com',
  teacherEmail: null,
};

describe('profile text fields', () => {
  it('saving the form unchanged changes and checks nothing, even old values the new rules refuse', () => {
    const r = textChanges(current, { ...current, phone: '0712345678', parentEmail: ' Parent@Example.com ', parentPhone: '+40 712-345-679' }, 'maria@example.com');
    expect(r).toEqual({ changes: {}, errors: {} });
  });

  it('checks only changed values with the sign-up rules', () => {
    const r = textChanges(current, { phone: '0799', firstName: 'Ana-Maria', lastName: 'X', userName: 'ana!' }, 'maria@example.com');
    expect(r.changes).toEqual({ firstName: 'Ana-Maria' });
    expect(r.errors.phone[0]).toMatch(/international number/);
    expect(r.errors.lastName[0]).toMatch(/at least 2/);
    expect(r.errors.userName[0]).toMatch(/can only contain/);
  });

  it('normalises new values (spaces, case) and accepts any alphabet in names', () => {
    const r = textChanges(current, { phone: '+40 (712) 000-111', teacherEmail: ' Teacher@School.RO ', lastName: '  Șerban   Ionescu ' }, 'maria@example.com');
    expect(r.changes).toEqual({ phone: '+40712000111', teacherEmail: 'teacher@school.ro', lastName: 'Șerban Ionescu' });
  });

  it('null or blank clears an optional field; the user name cannot be cleared; clearing an empty field is no change', () => {
    const r = textChanges(current, { phone: null, parentEmail: '  ', teacherEmail: null, userName: '' }, 'maria@example.com');
    expect(r.changes).toEqual({ phone: null, parentEmail: null });
    expect(r.errors).toEqual({ userName: ['Enter a user name'] });
  });

  it("refuses the student's own email as the parent or teacher email", () => {
    const r = textChanges(current, { parentEmail: 'MARIA@example.com', teacherEmail: 'maria@example.com' }, 'Maria@Example.com');
    expect(r.errors.parentEmail[0]).toMatch(/parent’s own email/);
    expect(r.errors.teacherEmail[0]).toMatch(/teacher’s own email/);
  });
});

describe('country, grade, city and school', () => {
  // Romania (1): grades 10, 11; Cluj (100) with school 1000; Iasi (101) with school 1010. Moldova (2): grade 20, Chisinau (200).
  const facts: PlaceFacts = {
    countries: new Set([1, 2]),
    gradeCountry: new Map([[10, 1], [11, 1], [20, 2]]),
    cityCountry: new Map([[100, 1], [101, 1], [200, 2]]),
    schoolCity: new Map([[1000, 100], [1010, 101]]),
  };
  const here: Place = { countryId: 1, gradeId: 10, cityId: 100, schoolId: 1000 };

  it('nothing sent or nothing different: no change and no check (old mismatches stay)', () => {
    const broken: Place = { countryId: 1, gradeId: 20, cityId: 100, schoolId: 1010 };
    expect(placeChanges(broken, {}, facts)).toEqual({ place: null, errors: {} });
    expect(placeChanges(broken, { countryId: 1, gradeId: 20, cityId: 100, schoolId: 1010 }, facts)).toEqual({ place: null, errors: {} });
  });

  it('a new grade of the same country', () => {
    expect(placeChanges(here, { gradeId: 11 }, facts)).toEqual({ place: { ...here, gradeId: 11 }, errors: {} });
    expect(placeChanges(here, { gradeId: 20 }, facts).errors.gradeId[0]).toMatch(/selected country/);
  });

  it('a new country needs its grade; the city and school that no longer fit are cleared', () => {
    expect(placeChanges(here, { countryId: 2 }, facts).errors.gradeId).toEqual(['Choose a grade of the new country']);
    expect(placeChanges(here, { countryId: 2, gradeId: 20 }, facts)).toEqual({ place: { countryId: 2, gradeId: 20, cityId: null, schoolId: null }, errors: {} });
    expect(placeChanges(here, { countryId: 2, gradeId: 20, cityId: 200 }, facts).place).toEqual({ countryId: 2, gradeId: 20, cityId: 200, schoolId: null });
  });

  it('a new city clears a school of the old city; a school must be in the city', () => {
    expect(placeChanges(here, { cityId: 101 }, facts).place).toEqual({ ...here, cityId: 101, schoolId: null });
    expect(placeChanges(here, { cityId: 101, schoolId: 1010 }, facts).place).toEqual({ ...here, cityId: 101, schoolId: 1010 });
    expect(placeChanges(here, { schoolId: 1010 }, facts).errors.schoolId[0]).toMatch(/school of the selected city/);
    expect(placeChanges(here, { cityId: null, schoolId: 1000 }, facts).errors.schoolId[0]).toMatch(/city of the school first/);
    expect(placeChanges(here, { cityId: null }, facts).place).toEqual({ ...here, cityId: null, schoolId: null });
  });

  it('refuses unknown ids and a city of another country', () => {
    expect(placeChanges(here, { countryId: 9, gradeId: 10 }, facts).errors.countryId).toEqual(['Choose a valid country']);
    expect(placeChanges(here, { cityId: 200 }, facts).errors.cityId).toEqual(['Choose a city of the selected country']);
    expect(placeChanges(here, { gradeId: 99 }, facts).errors.gradeId).toBeDefined();
  });
});

describe('deleted accounts', () => {
  it('get a unique placeholder email and user name within the Rails limits', () => {
    expect(deletedEmail(123n)).toBe('deleted-123@deleted.invalid');
    expect(deletedUserName(123n)).toBe('deleted_123');
    expect(deletedEmail(9_999_999_999n).length).toBeLessThanOrEqual(60);
    expect(deletedUserName(9_999_999_999n).length).toBeLessThanOrEqual(20);
  });
});
