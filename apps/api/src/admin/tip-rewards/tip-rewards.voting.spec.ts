import { validateVotingWindow } from '../records/rules/leadership';
import { closeBlockedReason, editBlockedReason, finalizeBlockedReason, isVotingCompetition, stageOf } from './tip-rewards.rules';

const at = (s: string) => `2027-01-${s}Z`;
const now = (s: string) => new Date(at(s));
const c = (over: Record<string, unknown> = {}) => ({
  status: 1, startDate: at('05T00:00:00'), endDate: at('15T00:00:00'), votingStartDate: at('16T00:00:00'), votingEndDate: at('20T00:00:00'), rewardsFinalized: false, ...over,
});

describe('TIP reward rules with voting', () => {
  it('adds the waiting and voting stages after the submissions, whatever the status', () => {
    expect(isVotingCompetition(c())).toBe(true);
    expect(isVotingCompetition(c({ votingStartDate: null, votingEndDate: null }))).toBe(false);
    expect(stageOf(c(), now('10T00:00:00'))).toBe('scheduled_or_open');
    expect(stageOf(c(), now('15T12:00:00'))).toBe('waiting');
    expect(stageOf(c({ status: 2 }), now('17T00:00:00'))).toBe('voting');
    expect(stageOf(c({ status: 2 }), now('21T00:00:00'))).toBe('review');
    expect(stageOf(c(), now('21T00:00:00'))).toBe('ended');
    expect(stageOf(c({ status: 2, rewardsFinalized: true }), now('21T00:00:00'))).toBe('finalized');
    expect(stageOf(c({ status: 0 }), now('17T00:00:00'))).toBe('draft');
  });

  it('gives prizes and finalizes only once voting ends', () => {
    const voting = c({ status: 2 });
    expect(editBlockedReason(voting, now('17T00:00:00'))).toBe('Prizes can be given once voting ends.');
    expect(finalizeBlockedReason(voting, now('17T00:00:00'))).toBe('Rewards can be finalized once voting ends.');
    expect(editBlockedReason(voting, now('21T00:00:00'))).toBeNull();
    expect(finalizeBlockedReason(voting, now('21T00:00:00'))).toBeNull();
  });

  it('lets End now stop the voting, but not a closed one', () => {
    expect(closeBlockedReason(c({ status: 2 }), now('15T12:00:00'))).toBeNull();
    expect(closeBlockedReason(c({ status: 2 }), now('17T00:00:00'))).toBeNull();
    expect(closeBlockedReason(c({ status: 2 }), now('21T00:00:00'))).toBe('The competition is already closed.');
  });

  it('keeps old competitions on the review flow', () => {
    const old = c({ votingStartDate: null, votingEndDate: null });
    expect(stageOf(old, now('17T00:00:00'))).toBe('ended');
    expect(stageOf({ ...old, status: 2 }, now('17T00:00:00'))).toBe('review');
  });
});

describe('Voting window of a TIP competition (admin form)', () => {
  const run = (values: Record<string, unknown>, current: Record<string, unknown> | null = null) => {
    const errors: Record<string, string[]> = {};
    validateVotingWindow(values, current, (f, m) => (errors[f] ??= []).push(m));
    return errors;
  };
  const base = { endDate: at('15T00:00:00') };

  it('requires both times on a new competition', () => {
    expect(run(base)).toEqual({ votingStartDate: ["Voting starts can't be blank"], votingEndDate: ["Voting ends can't be blank"] });
    expect(run({ ...base, votingStartDate: at('16T00:00:00'), votingEndDate: at('20T00:00:00') })).toEqual({});
  });

  it('starts at or after the end of submissions and ends after it starts', () => {
    expect(run({ ...base, votingStartDate: at('14T00:00:00'), votingEndDate: at('20T00:00:00') }).votingStartDate).toEqual(['Voting must start at or after the end date (when submissions close)']);
    expect(run({ ...base, votingStartDate: at('15T00:00:00'), votingEndDate: at('20T00:00:00') })).toEqual({});
    expect(run({ ...base, votingStartDate: at('16T00:00:00'), votingEndDate: at('16T00:00:00') }).votingEndDate).toEqual(['Voting must end after it starts']);
  });

  it('keeps old competitions without a window, unless both times are added; a window once set stays', () => {
    const old = { id: 1, endDate: at('15T00:00:00'), votingStartDate: null, votingEndDate: null };
    expect(run({ title: 'x' }, old)).toEqual({});
    expect(run({ votingStartDate: at('16T00:00:00') }, old).votingEndDate).toEqual(['Set both the voting start and end, or neither']);
    const set = { ...old, votingStartDate: at('16T00:00:00'), votingEndDate: at('20T00:00:00') };
    expect(run({ votingEndDate: null }, set).votingEndDate).toEqual(["Voting end can't be removed once set"]);
  });
});
