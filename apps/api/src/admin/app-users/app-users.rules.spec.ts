import { idInput, signInMethods, stateOf, suspensionInput, textInput } from './app-users.rules';

describe('App Users rules', () => {
  const today = '2026-12-21';
  const base = { status: 0, activated: true, isBlacklisted: false, suspendUntil: null };

  it('decides the state as the app does at sign-in', () => {
    expect(stateOf(base, today)).toEqual({ state: 'active', suspension: null });
    expect(stateOf({ ...base, status: null }, today).state).toBe('active');
    expect(stateOf({ ...base, activated: false }, today).state).toBe('unverified');
    expect(stateOf({ ...base, activated: null }, today).state).toBe('unverified');
    expect(stateOf({ ...base, status: 1 }, today)).toEqual({ state: 'suspended', suspension: { kind: 'indefinite' } });
    expect(stateOf({ ...base, isBlacklisted: true }, today)).toEqual({ state: 'suspended', suspension: { kind: 'blocked' } });
    // The end day is included; the day after, the account works again.
    expect(stateOf({ ...base, suspendUntil: today }, today)).toEqual({ state: 'suspended', suspension: { kind: 'until', until: today } });
    expect(stateOf({ ...base, suspendUntil: '2026-12-20' }, today).state).toBe('active');
    // Deleted wins over everything; a suspended unverified account shows as suspended.
    expect(stateOf({ ...base, status: 2, isBlacklisted: true }, today).state).toBe('deleted');
    expect(stateOf({ ...base, activated: false, status: 1 }, today).state).toBe('suspended');
  });

  it('checks the suspension end day', () => {
    expect(suspensionInput({}, today)).toEqual({ until: null, errors: {} });
    expect(suspensionInput({ until: null }, today)).toEqual({ until: null, errors: {} });
    expect(suspensionInput(undefined, today)).toEqual({ until: null, errors: {} });
    expect(suspensionInput({ until: today }, today)).toEqual({ until: today, errors: {} });
    expect(suspensionInput({ until: '2027-01-15' }, today).until).toBe('2027-01-15');
    expect(suspensionInput({ until: '2026-12-20' }, today).errors.until).toEqual(['Choose today or a later day']);
    expect(suspensionInput({ until: '2026-02-30' }, today).errors.until).toEqual(['Enter a valid date']);
    expect(suspensionInput({ until: '21/12/2026' }, today).errors.until).toEqual(['Enter a valid date']);
    expect(suspensionInput({ until: 5 }, today).errors.until).toEqual(['Enter a valid date']);
    // 3650 days (three leap days on the way).
    expect(suspensionInput({ until: '2036-12-18' }, today).until).toBe('2036-12-18');
    expect(suspensionInput({ until: '2036-12-19' }, today).errors.until?.[0]).toMatch(/within 10 years/);
  });

  it('reads ids and texts of the form', () => {
    expect(idInput(undefined, false)).toEqual({});
    expect(idInput(7, false)).toEqual({ value: 7 });
    expect(idInput('12', false)).toEqual({ value: 12 });
    expect(idInput(null, true)).toEqual({ value: null });
    expect(idInput('', true)).toEqual({ value: null });
    expect(idInput(null, false).error).toBe('Choose a value');
    expect(idInput(-1, false).error).toBe('Choose a valid value');
    expect(idInput('1.5', false).error).toBe('Choose a valid value');
    expect(textInput(undefined)).toEqual({});
    expect(textInput(null)).toEqual({ value: null });
    expect(textInput('Ana')).toEqual({ value: 'Ana' });
    expect(textInput(3).error).toBe('Must be text');
    expect(textInput('x'.repeat(201)).error).toBe('Too long');
  });

  it('lists the sign-in methods', () => {
    expect(signInMethods('user_set', false)).toEqual(['password']);
    expect(signInMethods(null, true)).toEqual(['password', 'google']);
    expect(signInMethods('social_auto', true)).toEqual(['google']);
  });
});
