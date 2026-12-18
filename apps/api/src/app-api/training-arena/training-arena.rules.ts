import { APP_TIME_ZONE } from '../../common/time-zone';
import { RAILS_ATTEMPT_STATUS } from '../common/competition-run';
/**
 * Training Arena rules (one run in progress per unit; several units can each have one):
 * - a run asks 15 questions of ONE unit: the Challenge exercises of every lesson and micro lesson of the
 *   unit, shuffled (a random 15 when there are more); when there are fewer, Templates make up the rest with
 *   other values (common/question-plan).
 * - all 15 are asked; the run completes when the 15th question is finished. It earns the Shadow with at
 *   least 10 correct answers (a correct answer after retries counts; each question counts once). The 10 is
 *   never lowered. A unit where 15 cannot be made is not an error: start and GET training-arena/units give its
 *   `availability` (CHALLENGE_EXERCISES_NOT_AVAILABLE, NOT_ENOUGH_EXERCISES).
 * - the Shadow of a unit is earned once per user (Rails training runs included).
 * - 5 minutes of active time per run, counted by the server (paused time never counts, no live window); used
 *   up: the run ends as timeout (ended_reason time_limit) and can't be resumed. XP as Rails: 20 for joining
 *   (2 a day at most), 10 per first-try correct answer, 5 after a wrong answer.
 * Rails tables (arena_sessions with arena_type training, arena_attempts) are written in the Rails format,
 * so the monthly rewards (training_champion, best_shadow_finder...), Shadows and reports read them as before.
 */
export const TRAINING_QUESTION_COUNT = 15;
export const TRAINING_TARGET_CORRECT = 10;
/** Active time of a run (server clock; paused time never counts; no live window). Then it ends as timeout. */
export const TRAINING_TIME_LIMIT_SECONDS = 300;
/** Rails CampaignsController TRAINING_ENTRY_XP_DAILY_LIMIT: joining XP twice a day at most (Rails day: Asia/Kolkata). */
export const TRAINING_ENTRY_XP_DAILY_LIMIT = 2;
export const RAILS_TIME_ZONE = APP_TIME_ZONE;

/** arena_sessions.arena_type, as the Rails enum: Training Arena only ever uses training. */
export const ARENA_TYPE_TRAINING = 0;
/** arena_sessions.status, as the Rails enum. 2.0 writes timeout when the 5 minutes are used up. */
export const ARENA_STATUS = { started: 0, completed: 1, timeout: 2, exited: 3 } as const;
export const ARENA_STATUS_NAME = ['started', 'completed', 'timeout', 'exited'] as const;
/** arena_attempts.status, as the Rails enum. */
export const ARENA_ATTEMPT_STATUS = RAILS_ATTEMPT_STATUS;
/** Rails ArenaSession COMPETITION_TYPES['training']: competition_type in the XP events' metadata. */
export const COMPETITION_TYPE = 'training';

export const TRAINING_FLOW_VERSION = 2;
