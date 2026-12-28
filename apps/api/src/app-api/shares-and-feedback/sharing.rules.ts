/**
 * Sharing XP (POST /shares): two common share events for every flow, as the app shows them:
 * - EXERCISE_IMAGE: the image of an exercise of a session (Rails share_record_type exercise);
 * - RESULT: the result screen of a finished session (Rails share_record_type scorecard).
 * XP: the Rails events and their XP (10, socializer): lesson_question_shared / lesson_scorecard_shared for the Lesson,
 * competition_question_shared / competition_scorecard_shared for the challenges and arenas. One reward per student and item:
 * an exercise image once per flow and exercise; a result once per flow and activity (the lesson, the unit of a Puzzle Mix or a
 * Training Arena, the weekly challenge, the campaign). Another session of the same activity earns nothing more. Sharing the
 * same thing again is saved, without XP. No daily cap and no other limit (to discuss with the client later). A repeated request (the same
 * requestId) is answered once: never two rows, never twice the XP.
 */
export const SHARE_TYPES = ['EXERCISE_IMAGE', 'RESULT'] as const;
export type ShareType = (typeof SHARE_TYPES)[number];
export const SHARE_FLOWS = ['lesson', 'puzzle_mix', 'training_arena', 'weekly_challenge', 'periodic_arena', 'special_arena'] as const;
export type ShareFlow = (typeof SHARE_FLOWS)[number];

export interface FlowInfo {
  /** The session table and its items. */
  sessions: 'lesson_sessions' | 'puzzle_mix_sessions' | 'arena_sessions' | 'weekly_challenge_sessions';
  items: string;
  itemColumn: string;
  /** arena_sessions.arena_type of the flow. */
  arenaType?: number;
  /** Rails share_records columns: flow_type (0 lesson, 1 challenge), challenge_type, and the session column it has. */
  flowType: 0 | 1;
  challengeType: number | null;
  railsSessionColumn: 'lesson_session_id' | 'puzzle_mix_session_id' | 'arena_session_id' | null;
  imageKey: string;
  resultKey: string;
}

const COMPETITION = { imageKey: 'competition_question_shared', resultKey: 'competition_scorecard_shared', flowType: 1 as const };
export const FLOWS: Record<ShareFlow, FlowInfo> = {
  lesson: {
    sessions: 'lesson_sessions', items: 'lesson_session_items', itemColumn: 'lesson_session_id', flowType: 0, challengeType: null,
    railsSessionColumn: 'lesson_session_id', imageKey: 'lesson_question_shared', resultKey: 'lesson_scorecard_shared',
  },
  puzzle_mix: { sessions: 'puzzle_mix_sessions', items: 'puzzle_mix_session_items', itemColumn: 'puzzle_mix_session_id', challengeType: 0, railsSessionColumn: 'puzzle_mix_session_id', ...COMPETITION },
  weekly_challenge: { sessions: 'weekly_challenge_sessions', items: 'weekly_challenge_session_items', itemColumn: 'weekly_challenge_session_id', challengeType: 1, railsSessionColumn: null, ...COMPETITION },
  training_arena: { sessions: 'arena_sessions', items: 'arena_session_items', itemColumn: 'arena_session_id', arenaType: 0, challengeType: 2, railsSessionColumn: 'arena_session_id', ...COMPETITION },
  periodic_arena: { sessions: 'arena_sessions', items: 'arena_session_items', itemColumn: 'arena_session_id', arenaType: 1, challengeType: 3, railsSessionColumn: 'arena_session_id', ...COMPETITION },
  special_arena: { sessions: 'arena_sessions', items: 'arena_session_items', itemColumn: 'arena_session_id', arenaType: 2, challengeType: 4, railsSessionColumn: 'arena_session_id', ...COMPETITION },
};

/** Rails share_records.share_record_type: 0 exercise, 1 scorecard. */
export const RAILS_SHARE_TYPE: Record<ShareType, number> = { EXERCISE_IMAGE: 0, RESULT: 1 };

/**
 * What the XP is given for: the same key never earns twice. `activityId`: ActivitySession.activityId. (Rows from before change
 * 037 hold the older keys `image:<flow>:<session>:<exercise>` and `result:<flow>:<session>`; SharingService.earnedBefore
 * counts them too.)
 */
export function rewardKeyOf(type: ShareType, flow: ShareFlow, activityId: bigint | number, exerciseId?: bigint | number | null): string {
  return type === 'EXERCISE_IMAGE' ? `image:${flow}:exercise:${exerciseId}` : `result:${flow}:activity:${activityId}`;
}

/** The XP event of a share. */
export const eventKeyOf = (type: ShareType, flow: ShareFlow) => (type === 'EXERCISE_IMAGE' ? FLOWS[flow].imageKey : FLOWS[flow].resultKey);
