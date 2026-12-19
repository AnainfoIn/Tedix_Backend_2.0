import { checkVoteSet, modeOf, phaseEndsAt, phaseOf, rankByVotes, replaceBlockedReason, votesRequired } from './tip-competitions.rules';

const at = (s: string) => new Date(`2027-01-${s}Z`);
// Submissions 05–15 Jan, voting 16–20 Jan.
const voting = (over: Partial<{ status: number; endDate: Date; rewardsFinalized: boolean }> = {}) => ({
  status: 1, startDate: at('05T00:00:00'), endDate: at('15T00:00:00'), votingStartDate: at('16T00:00:00'), votingEndDate: at('20T00:00:00'), rewardsFinalized: false, ...over,
});
const old = { status: 1, startDate: at('05T00:00:00'), endDate: at('15T00:00:00'), rewardsFinalized: false };

describe('TIP voting rules', () => {
  it('tells voting competitions from old ones by the voting window', () => {
    expect(modeOf(voting())).toBe('voting');
    expect(modeOf(old)).toBe('review');
    expect(modeOf({ ...old, votingStartDate: at('16T00:00:00'), votingEndDate: null })).toBe('review');
  });

  it('moves through submission, waiting, voting, counting and results by the dates', () => {
    expect(phaseOf(voting(), at('10T00:00:00'))).toBe('submission');
    expect(phaseOf(voting(), at('15T12:00:00'))).toBe('waiting');
    expect(phaseOf(voting(), at('17T00:00:00'))).toBe('voting');
    expect(phaseOf(voting(), at('21T00:00:00'))).toBe('counting');
    expect(phaseOf(voting({ status: 2, rewardsFinalized: true }), at('21T00:00:00'))).toBe('results');
  });

  it('keeps the voting phase after Rails closes the competition at its end', () => {
    expect(phaseOf(voting({ status: 2 }), at('17T00:00:00'))).toBe('voting');
    expect(phaseOf(voting({ status: 2 }), at('15T12:00:00'))).toBe('waiting');
  });

  it('keeps the old phases for competitions without a window', () => {
    expect(phaseOf(old, at('10T00:00:00'))).toBe('submission');
    expect(phaseOf(old, at('17T00:00:00'))).toBe('review');
    expect(phaseOf({ ...old, status: 2, rewardsFinalized: true }, at('17T00:00:00'))).toBe('results');
  });

  it('counts down to the end of the current phase', () => {
    const c = voting();
    expect(phaseEndsAt(c, 'submission')).toEqual(c.endDate);
    expect(phaseEndsAt(c, 'waiting')).toEqual(c.votingStartDate);
    expect(phaseEndsAt(c, 'voting')).toEqual(c.votingEndDate);
    expect(phaseEndsAt(c, 'counting')).toBeNull();
  });

  it('allows 3 uploads in all, only during submissions and before the first vote', () => {
    const during = at('10T00:00:00');
    expect(replaceBlockedReason(voting(), { uploadCount: 1, votes: 0 }, during)).toBeNull();
    expect(replaceBlockedReason(voting(), { uploadCount: 2, votes: 0 }, during)).toBeNull();
    expect(replaceBlockedReason(voting(), { uploadCount: 3, votes: 0 }, during)).toBe('no_uploads_left');
    expect(replaceBlockedReason(voting(), { uploadCount: 1, votes: 1 }, during)).toBe('has_votes');
    expect(replaceBlockedReason(voting(), { uploadCount: 1, votes: 0 }, at('17T00:00:00'))).toBe('not_open');
    expect(replaceBlockedReason(old, { uploadCount: 1, votes: 0 }, during)).toBe('old_competition');
  });

  it('asks for exactly 3 other entries, or all of them when there are fewer', () => {
    expect(votesRequired(10)).toBe(3);
    expect(votesRequired(2)).toBe(2);
    expect(votesRequired(0)).toBe(0);
    const eligible = new Set([1, 2, 3, 4]);
    expect(checkVoteSet([1, 2, 3], eligible, 3).error).toBeUndefined();
    expect(checkVoteSet([1, 2], eligible, 3).error).toBe('Pick exactly 3 entries');
    expect(checkVoteSet([1, 1, 2], eligible, 3).error).toBe('Pick each entry only once');
    expect(checkVoteSet([1, 2, 9], eligible, 3).error).toMatch(/other students/);
    expect(checkVoteSet([1, 2], new Set([1, 2]), 2).error).toBeUndefined();
    expect(checkVoteSet([1], new Set([1, 2]), 2).error).toBe('Pick all 2 other entries');
    expect(checkVoteSet([], new Set(), 0).error).toMatch(/no other entries/);
  });

  it('ranks by votes, the earlier entry first on a tie', () => {
    const ranked = rankByVotes([
      { id: 1n, votes: 5, submittedAt: at('12T00:00:00') },
      { id: 2n, votes: 9, submittedAt: at('13T00:00:00') },
      { id: 3n, votes: 5, submittedAt: at('11T00:00:00') },
      { id: 4n, votes: 5, submittedAt: at('11T00:00:00') },
    ]);
    expect(ranked.map((r) => [Number(r.id), r.place])).toEqual([[2, 1], [3, 2], [4, 3], [1, 4]]);
  });
});
