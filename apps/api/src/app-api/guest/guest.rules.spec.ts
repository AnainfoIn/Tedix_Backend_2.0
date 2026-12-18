import { chooseGuestUnit, gradeNumber, UnitCandidate } from './guest-defaults.service';
import { guestCallOutcome, GuestClock, isGuestEmail, remainingOf, stateOf } from './guest.rules';

const clock = (o: Partial<GuestClock> = {}): GuestClock => ({ windowStarted: true, windowLeft: 100, deleteLeft: 1300, ...o });

describe('guest 3 minutes', () => {
  it('state and seconds left come from the server clock only', () => {
    expect([stateOf(clock({ windowStarted: false, windowLeft: null })), remainingOf(clock({ windowStarted: false, windowLeft: null }))]).toEqual(['not_started', 180]);
    expect([stateOf(clock()), remainingOf(clock())]).toEqual(['active', 100]);
    expect([stateOf(clock({ windowLeft: 0 })), remainingOf(clock({ windowLeft: -40 }))]).toEqual(['ended', 0]);
  });

  it('reads always; writes while running; a first write starts the 3 minutes', () => {
    expect(guestCallOutcome(clock({ windowLeft: -999 }), 'GET', {})).toBe('ok');
    expect(guestCallOutcome(clock(), 'POST', {})).toBe('ok');
    expect(guestCallOutcome(clock({ windowStarted: false, windowLeft: null }), 'POST', {})).toBe('start-window');
    expect(guestCallOutcome(clock({ windowStarted: false, windowLeft: null }), 'POST', { start: true })).toBe('start-window');
  });

  it('after the 3 minutes: pause and guest calls only; 5 s of grace for an answer, never for a start', () => {
    expect(guestCallOutcome(clock({ windowLeft: -600 }), 'POST', { pause: true })).toBe('ok');
    expect(guestCallOutcome(clock({ windowLeft: -600 }), 'POST', { anytime: true })).toBe('ok');
    expect(guestCallOutcome(clock({ windowLeft: -3 }), 'POST', {})).toBe('ok');
    expect(guestCallOutcome(clock({ windowLeft: -5 }), 'POST', {})).toBe('ended');
    expect(guestCallOutcome(clock({ windowLeft: 0 }), 'POST', { start: true })).toBe('ended');
    expect(guestCallOutcome(clock({ windowLeft: -600 }), 'POST', {})).toBe('ended');
  });

  it('reserves the guest email domain', () => {
    expect(isGuestEmail('guest-abc@guest.invalid')).toBe(true);
    expect(isGuestEmail('Someone@Guest.Invalid')).toBe(true);
    expect(isGuestEmail('ana@gmail.com')).toBe(false);
  });
});

describe('guest content: always some playable unit', () => {
  let id = 0;
  const unit = (o: Partial<UnitCandidate>): UnitCandidate => ({
    unitId: ++id, unitName: '1 Unit', mainName: '1 Chapter', countryId: 1, countryName: 'Romania', gradeId: 9, gradeName: '9',
    subjectName: 'Matematica', courseName: 'Algebra', ...o,
  });

  it('grade numbers in any naming', () => {
    expect([gradeNumber('9'), gradeNumber('Grade 9'), gradeNumber('Grade09'), gradeNumber('Clasa a 9-a'), gradeNumber('Kindergarten')]).toEqual([9, 9, 9, 9, null]);
  });

  it('1. Romania, grade 9, Algebra: the first unit in curriculum order (not the newest, not a copy with a higher id)', () => {
    const units = [
      unit({ unitName: '2 Propozitie', mainName: '1 Multimi' }),
      unit({ unitName: '1 Siruri', mainName: '2 Functii' }),
      unit({ unitName: '1 Multimea numerelor reale', mainName: '1 Multimi' }),
      unit({ unitName: '1 Multimea numerelor reale COPY', mainName: '1 Multimi' }),
      unit({ unitName: '1 Vectori', mainName: '1 Vectori', courseName: 'Geometrie' }),
      unit({ countryName: 'Romania (magyar)', unitName: '0 Other' }),
    ];
    expect(chooseGuestUnit(units)).toMatchObject({ match: 'preferred', unit: { unitName: '1 Multimea numerelor reale' } });
  });

  it('2-3. no Algebra: a Mathematics unit of grade 9, else any subject of grade 9', () => {
    expect(chooseGuestUnit([unit({ courseName: 'Geometrie', unitName: '3 G' }), unit({ subjectName: 'Fizica', courseName: 'Mecanica', unitName: '1 F' })])).toMatchObject({
      match: 'grade_math',
      unit: { unitName: '3 G' },
    });
    expect(chooseGuestUnit([unit({ subjectName: 'Fizica', courseName: 'Mecanica', unitName: '1 F' })])).toMatchObject({ match: 'grade_any' });
  });

  it('4. no grade 9: the nearest grade of Romania (10, then 8, then 11...), Mathematics first', () => {
    const units = [
      unit({ gradeId: 8, gradeName: '8', unitName: '1 Eight' }),
      unit({ gradeId: 11, gradeName: '11', unitName: '1 Eleven' }),
      unit({ gradeId: 10, gradeName: '10', subjectName: 'Fizica', courseName: 'X', unitName: '1 Ten physics' }),
      unit({ gradeId: 10, gradeName: '10', unitName: '2 Ten math' }),
    ];
    expect(chooseGuestUnit(units)).toMatchObject({ match: 'nearest_grade', unit: { unitName: '2 Ten math' } });
    expect(chooseGuestUnit(units.filter((u) => u.gradeId !== 10))).toMatchObject({ unit: { unitName: '1 Eight' } });
  });

  it('5. no Romania: any country, Mathematics first; nothing playable at all: null (503 GUEST_NOT_AVAILABLE)', () => {
    const units = [
      unit({ countryName: 'Hungary', subjectName: 'Fizika', courseName: 'X', unitName: '1 H' }),
      unit({ countryName: 'Hungary', subjectName: 'Matematika', courseName: 'Y', unitName: '2 M' }),
    ];
    expect(chooseGuestUnit(units)).toMatchObject({ match: 'any_country', unit: { unitName: '2 M' } });
    expect(chooseGuestUnit([])).toBeNull();
  });
});
