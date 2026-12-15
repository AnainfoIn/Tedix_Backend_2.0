import { claimStepBlockedReason, closeBlockedReason, editBlockedReason, finalizeBlockedReason, parsePrize, reorder, rewardLockedReason, stageOf } from './tip-rewards.rules';

const now = new Date('2026-12-01T10:00:00Z');
const past = '2026-11-20T10:00:00Z';
const future = '2026-12-20T10:00:00Z';

describe('TIP reward rules', () => {
  describe('stage', () => {
    it('follows status, end date and the finalize flag', () => {
      expect(stageOf({ status: 0, endDate: future, rewardsFinalized: false }, now)).toBe('draft');
      expect(stageOf({ status: 1, endDate: future, rewardsFinalized: false }, now)).toBe('scheduled_or_open');
      expect(stageOf({ status: 1, endDate: past, rewardsFinalized: false }, now)).toBe('ended');
      expect(stageOf({ status: 2, endDate: past, rewardsFinalized: false }, now)).toBe('review');
      expect(stageOf({ status: 2, endDate: past, rewardsFinalized: true }, now)).toBe('finalized');
      expect(stageOf({ status: 2, endDate: past, rewardsFinalized: null }, now)).toBe('review');
    });
  });

  describe('editing and finalizing', () => {
    it('allows changes only while closed and not finalized', () => {
      expect(editBlockedReason({ status: 2, endDate: past, rewardsFinalized: false }, now)).toBeNull();
      expect(editBlockedReason({ status: 1, endDate: past, rewardsFinalized: false }, now)).toMatch(/not closed yet/);
      expect(editBlockedReason({ status: 1, endDate: future, rewardsFinalized: false }, now)).toMatch(/once the competition is closed/);
      expect(editBlockedReason({ status: 2, endDate: past, rewardsFinalized: true }, now)).toMatch(/finalized/);
    });

    it('ends a live competition early, or closes one past its end; never a draft, a scheduled or a closed one', () => {
      expect(closeBlockedReason({ status: 1, endDate: past, rewardsFinalized: false }, now)).toBeNull();
      expect(closeBlockedReason({ status: 1, startDate: past, endDate: future, rewardsFinalized: false }, now)).toBeNull();
      expect(closeBlockedReason({ status: 1, startDate: future, endDate: future, rewardsFinalized: false }, now)).toMatch(/not started yet/);
      expect(closeBlockedReason({ status: 0, endDate: past, rewardsFinalized: false }, now)).toMatch(/Only a published/);
      expect(closeBlockedReason({ status: 2, endDate: past, rewardsFinalized: false }, now)).toMatch(/already closed/);
    });

    it('finalizes once, and only when closed', () => {
      expect(finalizeBlockedReason({ status: 2, endDate: past, rewardsFinalized: false }, now)).toBeNull();
      expect(finalizeBlockedReason({ status: 2, endDate: past, rewardsFinalized: true }, now)).toMatch(/already finalized/);
      expect(finalizeBlockedReason({ status: 1, endDate: past, rewardsFinalized: false }, now)).toMatch(/once the competition is closed/);
    });

    it('locks a reward once the student claimed it or it was shipped, delivered or credited', () => {
      expect(rewardLockedReason(0)).toBeNull();
      expect(rewardLockedReason(1)).toMatch(/claimed/);
      for (const status of [2, 3, 4]) expect(rewardLockedReason(status)).toMatch(/shipped, delivered or credited/);
    });
  });

  describe('prize', () => {
    it('accepts a gift or a whole XP amount of at least 1', () => {
      expect(parsePrize({ prizeType: 'gift', rewardGiftId: 3 }).prize).toEqual({ prizeType: 0, rewardGiftId: 3n, xpAmount: null });
      expect(parsePrize({ prizeType: 'xp', xpAmount: '250' }).prize).toEqual({ prizeType: 1, rewardGiftId: null, xpAmount: 250 });
    });

    it('refuses missing or invalid values with field errors', () => {
      expect(parsePrize({}).errors).toEqual({ prizeType: ['Choose a gift or XP'] });
      expect(parsePrize({ prizeType: 'gift' }).errors).toEqual({ rewardGiftId: ['Choose a reward gift'] });
      for (const xpAmount of [0, -5, 2.5, '', null, 'abc']) {
        expect(parsePrize({ prizeType: 'xp', xpAmount }).errors.xpAmount).toBeDefined();
      }
      expect(parsePrize({ prizeType: 'xp', xpAmount: 2_000_000 }).errors.xpAmount).toEqual(['XP must be at most 1,000,000']);
    });
  });

  describe('reorder', () => {
    it('moves a reward to a rank and keeps the rest in order', () => {
      expect(reorder(['a', 'b', 'c', 'd'], 'c', 1)).toEqual(['c', 'a', 'b', 'd']);
      expect(reorder(['a', 'b', 'c', 'd'], 'a', 2)).toEqual(['b', 'a', 'c', 'd']);
      expect(reorder(['a', 'b', 'c'], 'a', 99)).toEqual(['b', 'c', 'a']);
      expect(reorder(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b']);
    });
  });

  describe('gift claim steps', () => {
    const gift = (status: number) => ({ prizeType: 0, status });
    it('ships a claimed gift, then delivers a shipped one, after finalizing', () => {
      expect(claimStepBlockedReason('ship', gift(1), true)).toBeNull();
      expect(claimStepBlockedReason('deliver', gift(2), true)).toBeNull();
    });

    it('explains every step that is not possible', () => {
      expect(claimStepBlockedReason('ship', gift(1), false)).toMatch(/Finalize/);
      expect(claimStepBlockedReason('ship', gift(0), true)).toMatch(/not claimed/);
      expect(claimStepBlockedReason('ship', gift(2), true)).toMatch(/already been shipped/);
      expect(claimStepBlockedReason('deliver', gift(1), true)).toMatch(/shipped first/);
      expect(claimStepBlockedReason('deliver', gift(3), true)).toMatch(/already marked as delivered/);
      expect(claimStepBlockedReason('ship', { prizeType: 1, status: 0 }, true)).toMatch(/Only gifts/);
    });
  });
});
