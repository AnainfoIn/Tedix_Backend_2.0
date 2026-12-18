import { ChallengeClock, clockCredit, clockRemaining } from './challenge-clock';

const c = (o: Partial<ChallengeClock> = {}): ChallengeClock => ({ closed: false, usedSeconds: 100, limitSeconds: 300, windowLeft: 10_000, gapSeconds: 20, paused: false, ...o });

describe('challenge clock (Weekly Challenge, Periodic and Special Arena)', () => {
  it('a call credits the stretch since the last call; the session goes on while time and window are left', () => {
    expect(clockCredit(c(), 'call')).toEqual({ seconds: 20, end: null });
    expect(clockCredit(c({ gapSeconds: 5000 }), 'call')).toEqual({ seconds: 200, end: 'time_limit' });
    expect(clockCredit(c({ usedSeconds: 0, gapSeconds: 5000 }), 'call')).toEqual({ seconds: 300, end: 'time_limit' });
    expect(clockRemaining(c())).toBe(180);
  });

  it('counts active time only: paused time never counts, and the 5 minutes are kept while the window is open', () => {
    expect(clockCredit(c({ paused: true, gapSeconds: 86_400 }), 'call')).toEqual({ seconds: 0, end: null });
    expect(clockCredit(c({ paused: true, gapSeconds: 86_400 }), 'away')).toEqual({ seconds: 0, end: null });
    expect(clockRemaining(c({ paused: true, gapSeconds: 86_400 }))).toBe(200);
  });

  it('opened again without a pause call: 60 s of the time away at most, never past the 5 minutes', () => {
    expect(clockCredit(c({ gapSeconds: 7200 }), 'away')).toEqual({ seconds: 60, end: null });
    expect(clockCredit(c({ gapSeconds: 25 }), 'away')).toEqual({ seconds: 25, end: null });
    expect(clockCredit(c({ usedSeconds: 270, gapSeconds: 7200 }), 'away')).toEqual({ seconds: 30, end: 'time_limit' });
  });

  it('the live window is real time: it ends the session whatever time is left; nothing counts past it', () => {
    expect(clockCredit(c({ windowLeft: 0, gapSeconds: 40 }), 'call')).toEqual({ seconds: 40, end: 'window' });
    expect(clockCredit(c({ windowLeft: -30, gapSeconds: 40 }), 'call')).toEqual({ seconds: 10, end: 'window' });
    expect(clockCredit(c({ windowLeft: -30, gapSeconds: 40, paused: true }), 'away')).toEqual({ seconds: 0, end: 'window' });
    // A short window: minutes of the 5 left, the window ends first.
    expect(clockRemaining(c({ usedSeconds: 50, gapSeconds: 0, windowLeft: 40 }))).toBe(40);
  });

  it('both ran out: the one that came first after the last call', () => {
    // 10 s of active time left, the window ended 50 s after the last call: the time ran out first.
    expect(clockCredit(c({ usedSeconds: 290, gapSeconds: 80, windowLeft: -30 }), 'call')).toEqual({ seconds: 10, end: 'time_limit' });
    // 100 s left, the window ended 20 s after the last call.
    expect(clockCredit(c({ usedSeconds: 200, gapSeconds: 80, windowLeft: -60 }), 'call')).toEqual({ seconds: 20, end: 'window' });
  });

  it('closed by an admin: ends, unless a clock had already ended it', () => {
    expect(clockCredit(c({ closed: true }), 'away')).toEqual({ seconds: 20, end: 'closed' });
    expect(clockCredit(c({ closed: true, usedSeconds: 300 }), 'away')).toEqual({ seconds: 0, end: 'time_limit' });
    expect(clockCredit(c({ closed: true, paused: true }), 'away')).toEqual({ seconds: 0, end: 'closed' });
  });

  it('used up already: ends at once with nothing more counted', () => {
    expect(clockCredit(c({ usedSeconds: 300, paused: true }), 'away')).toEqual({ seconds: 0, end: 'time_limit' });
    expect(clockRemaining(c({ usedSeconds: 300 }))).toBe(0);
  });
});
