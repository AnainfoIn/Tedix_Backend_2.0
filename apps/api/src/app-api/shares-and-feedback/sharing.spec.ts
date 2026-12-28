import { eventKeyOf, FLOWS, RAILS_SHARE_TYPE, rewardKeyOf, SHARE_FLOWS } from './sharing.rules';
import { shareSchema } from './sharing.schemas';

describe('sharing XP rules', () => {
  it('uses the Rails share events: lesson_* for the Lesson, competition_* for the challenges and arenas', () => {
    expect([eventKeyOf('EXERCISE_IMAGE', 'lesson'), eventKeyOf('RESULT', 'lesson')]).toEqual(['lesson_question_shared', 'lesson_scorecard_shared']);
    for (const flow of SHARE_FLOWS.filter((f) => f !== 'lesson')) {
      expect([eventKeyOf('EXERCISE_IMAGE', flow), eventKeyOf('RESULT', flow)]).toEqual(['competition_question_shared', 'competition_scorecard_shared']);
    }
    expect(RAILS_SHARE_TYPE).toEqual({ EXERCISE_IMAGE: 0, RESULT: 1 });
    expect([FLOWS.training_arena.arenaType, FLOWS.periodic_arena.arenaType, FLOWS.special_arena.arenaType]).toEqual([0, 1, 2]);
    expect(SHARE_FLOWS.map((f) => FLOWS[f].challengeType)).toEqual([null, 0, 2, 1, 3, 4]);
  });

  it('one reward per exercise of a flow and one per result of an activity, never the same key as the older per-session ones', () => {
    expect(rewardKeyOf('EXERCISE_IMAGE', 'weekly_challenge', 30, 812)).toBe('image:weekly_challenge:exercise:812');
    expect(rewardKeyOf('RESULT', 'weekly_challenge', 30)).toBe('result:weekly_challenge:activity:30');
    expect(rewardKeyOf('RESULT', 'lesson', 30)).not.toBe(rewardKeyOf('RESULT', 'weekly_challenge', 30));
  });

  it('needs the exerciseId of an image, a UUID request id and a known flow', () => {
    const base = { requestId: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', flow: 'lesson', sessionId: 5 };
    expect(shareSchema.safeParse({ ...base, type: 'RESULT' }).success).toBe(true);
    expect(shareSchema.safeParse({ ...base, type: 'EXERCISE_IMAGE' }).success).toBe(false);
    expect(shareSchema.safeParse({ ...base, type: 'EXERCISE_IMAGE', exerciseId: 9 }).success).toBe(true);
    expect(shareSchema.safeParse({ ...base, type: 'RESULT', requestId: 'x' }).success).toBe(false);
    expect(shareSchema.safeParse({ ...base, type: 'RESULT', flow: 'tip' }).success).toBe(false);
  });
});
