import { DefaultUnitService, isMathSubject, UnitView } from '../accounts/default-unit.service';

describe('default unit', () => {
  it('recognises Mathematics in any of the app languages, without accents or case', () => {
    for (const name of ['Mathematics', 'Matematică', 'MATEMATICA', ' maths ', 'Mathématiques', 'Mathematik']) expect(isMathSubject(name)).toBe(true);
    for (const name of ['Physics', 'Limba română', '', null]) expect(isMathSubject(name)).toBe(false);
  });

  it('accepts a unit only in the student\'s country and grade', () => {
    const s = new DefaultUnitService();
    const unit: UnitView = { id: 1, name: 'Fractions', countryId: 1, grade: { id: 7, name: 'Grade 5' }, subject: null, master: null, main: null };
    expect(s.fits(unit, 1, 7)).toBe(true);
    expect(s.fits(unit, 1, 8)).toBe(false);
    expect(s.fits(unit, 2, 7)).toBe(false);
    expect(s.fits(unit, null, 7)).toBe(false);
  });
});
