import { creditForCall, creditOnResume, limitUsedUp, LOST_PAUSE_CREDIT_SECONDS, remainingSeconds, STRETCH_CAP_SECONDS } from './session-clock';

const active = { pausedAt: null };
const paused = { pausedAt: new Date() };

describe('session clock (open flows)', () => {
  it('a call credits the seconds since the mark, at most 300', () => {
    expect(creditForCall({ ...active, gapSeconds: 42 })).toEqual({ seconds: 42, limitReached: false });
    expect(creditForCall({ ...active, gapSeconds: 4000 })).toEqual({ seconds: STRETCH_CAP_SECONDS, limitReached: false });
    expect(creditForCall({ ...active, gapSeconds: -3 })).toEqual({ seconds: 0, limitReached: false });
  });
  it('a paused session counts nothing, also on resume', () => {
    expect(creditForCall({ ...paused, gapSeconds: 900 })).toEqual({ seconds: 0, limitReached: false });
    expect(creditOnResume({ ...paused, gapSeconds: 900 })).toEqual({ seconds: 0, limitReached: false });
  });
  it('resumed without a pause call (network, app closed): a reasonable part of the gap only', () => {
    expect(creditOnResume({ ...active, gapSeconds: 7200 })).toEqual({ seconds: LOST_PAUSE_CREDIT_SECONDS, limitReached: false });
    expect(creditOnResume({ ...active, gapSeconds: 20 })).toEqual({ seconds: 20, limitReached: false });
    expect(remainingSeconds({ ...active, gapSeconds: 20 })).toBeNull();
  });
});

describe('session clock (5-minute flows)', () => {
  const limit = { limitSeconds: 300 };
  it('a call counts up to the remaining time; reaching it ends the session', () => {
    expect(creditForCall({ ...active, ...limit, usedSeconds: 100, gapSeconds: 50 })).toEqual({ seconds: 50, limitReached: false });
    expect(creditForCall({ ...active, ...limit, usedSeconds: 280, gapSeconds: 50 })).toEqual({ seconds: 20, limitReached: true });
    expect(creditForCall({ ...active, ...limit, usedSeconds: 299, gapSeconds: 1 })).toEqual({ seconds: 1, limitReached: true });
  });
  it('pausing keeps the remaining time; resuming after a lost pause counts 60 s of the gap at most', () => {
    expect(remainingSeconds({ ...paused, ...limit, usedSeconds: 100, gapSeconds: 5000 })).toBe(200);
    expect(creditOnResume({ ...paused, ...limit, usedSeconds: 100, gapSeconds: 5000 })).toEqual({ seconds: 0, limitReached: false });
    expect(creditOnResume({ ...active, ...limit, usedSeconds: 100, gapSeconds: 5000 })).toEqual({ seconds: LOST_PAUSE_CREDIT_SECONDS, limitReached: false });
    expect(creditOnResume({ ...active, ...limit, usedSeconds: 100, gapSeconds: 25 })).toEqual({ seconds: 25, limitReached: false });
  });
  it('the 60 s adjustment never passes the remaining time: reaching it ends the session', () => {
    expect(creditOnResume({ ...active, ...limit, usedSeconds: 270, gapSeconds: 5000 })).toEqual({ seconds: 30, limitReached: true });
  });
  it('remaining time counts the open stretch of an active session; used up means expired', () => {
    expect(remainingSeconds({ ...active, ...limit, usedSeconds: 100, gapSeconds: 30 })).toBe(170);
    expect(limitUsedUp({ ...active, ...limit, usedSeconds: 250, gapSeconds: 60 })).toBe(true);
    expect(limitUsedUp({ ...paused, ...limit, usedSeconds: 250, gapSeconds: 6000 })).toBe(false);
    expect(creditOnResume({ ...paused, ...limit, usedSeconds: 300, gapSeconds: 1 })).toEqual({ seconds: 0, limitReached: true });
  });
});
