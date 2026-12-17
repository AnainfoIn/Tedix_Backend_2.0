import { STRETCH_CAP_SECONDS } from '../common/session-clock';

/**
 * Periodic Arena and Special Arena: competitions an admin runs as campaigns (campaigns.arena_type periodic / special),
 * the same flow for both, only the entry differs:
 * - a campaign is live from from_date to to_date once published; before from_date the app shows a countdown to its start
 *   (listed, not playable); an admin can close it early (it ends at once). Students see the campaigns of their
 *   country, grade, city and school (each only when the campaign names some; none named = everyone).
 * - the questions: the campaign's 20, the same for every student, in the same order (campaigns.question_plan, frozen by the
 *   admin from the lessons picked: Challenge exercises, and Template questions to make up 20); a Template's values are
 *   drawn per session (different questions when it has several slots).
 * - a student has up to 3 attempts per campaign while it is live, one after the other, each its own arena_sessions row
 *   (attempt_number). The first one costs the entry (below), the 2nd and 3rd nothing. Starting uses the attempt: left, timed
 *   out or ended with the campaign, it keeps the score it had. The BEST attempt counts (highest score, then lowest time,
 *   then the earlier one): for the league, the leaderboard and the prizes.
 * - the 2nd and 3rd attempt ask the same exercises; a Template draws values the student did not have yet, while it can.
 * - two clocks, both on the server and never paused: 5 minutes from the start of the session, and the campaign's end
 *   (to_date). The session ends at whichever comes first (time_limit / campaign_ended), or when an admin closes the
 *   campaign (campaign_closed). Ended sessions keep their answers, XP and time.
 * - completed when all its questions are finished (correct, Solution or Skip, whatever the score).
 * - the score of an attempt: 10 per first-try correct answer, 5 after a wrong answer (arena_sessions.score_xp, the sum of
 *   arena_attempts.xp_earned), never boosted. Its time (score_seconds): from the start to the last finished question,
 *   pauses included. The leaderboard ranks the best attempts: score, then time, lowest first.
 * - the league (Challenger, Elite, Legend): the student's best score as a share of the campaign's maximum. It never depends
 *   on other students and never falls.
 * - XP credited to the account: the joining XP (main_stage_competition_joined / special_arena_competition_joined) once per
 *   campaign; the answers' XP as they are given, but only what goes past the student's best earlier attempt, so that a
 *   campaign credits its best score, whatever the number of attempts.
 * Entry:
 * - Periodic Arena: 3 free entries per account for life (accounts.freemium_arena_attempts_count, as Rails); after them a
 *   subscription. A subscribed student never uses a free entry.
 * - Special Arena: a subscription; no free entry.
 * - a subscription is either the Paid subscription (accounts.payment_premium) or the Learning subscription (1000 XP or more
 *   AND 5 unlocked Shadows or more, together); both count the same.
 * Rails tables are written in the Rails format (arena_sessions with arena_type periodic / special and campaign_id,
 * arena_attempts). Closing a campaign, its leaderboard, winners and prizes are the API's own (campaign-results.service.ts).
 */
export const CAMPAIGN_TIME_LIMIT_SECONDS = 300;
export const MAX_ATTEMPTS = 3;
/** XP of a question answered right the first time: what the most a campaign can give is counted from. */
export const POINTS_PER_QUESTION = 10;
export const PERIODIC_FREE_ENTRIES = 3;
export const LEARNING_SUBSCRIPTION_XP = 1000;
export const LEARNING_SUBSCRIPTION_SHADOWS = 5;
export const CAMPAIGN_FLOW_VERSION = 2;

/** campaigns.status, as the Rails enum. */
export const CAMPAIGN_STATUS = { draft: 0, published: 1, closed: 2 } as const;
/** arena_sessions.status, as the Rails enum. */
export const ARENA_STATUS = { started: 0, completed: 1, timeout: 2, exited: 3 } as const;
export const ARENA_STATUS_NAME = ['started', 'completed', 'timeout', 'exited'] as const;

export type ArenaKind = 'periodic' | 'special';
export interface ArenaInfo {
  kind: ArenaKind;
  /** arena_sessions.arena_type (Rails enum) and campaigns.arena_type. */
  arenaType: number;
  label: string;
  /** Rails ArenaSession COMPETITION_TYPES: competition_type in the XP events' metadata. */
  competitionType: string;
  /** Rails ArenaSession ENTRY_EVENT_KEYS: the joining XP. */
  entryKey: string;
  /** Free entries per account for life (Periodic only). */
  freeEntries: number;
}
export const ARENAS: Record<ArenaKind, ArenaInfo> = {
  periodic: { kind: 'periodic', arenaType: 1, label: 'Periodic Arena', competitionType: 'main_stage', entryKey: 'main_stage_competition_joined', freeEntries: PERIODIC_FREE_ENTRIES },
  special: { kind: 'special', arenaType: 2, label: 'Special Arena', competitionType: 'special_arena', entryKey: 'special_arena_competition_joined', freeEntries: 0 },
};

/**
 * Why a session ended (arena_sessions.ended_reason) and the Rails status written with it: completed (1); exited (3): the
 * student left; time_limit (2): the 5 minutes; campaign_ended (2): the campaign's end; campaign_closed (2): an admin
 * closed it (timeout, as the Rails FinalizeStaleSessionsWorker writes for campaigns ended or closed).
 */
export const ENDED = {
  completed: ARENA_STATUS.completed,
  exited: ARENA_STATUS.exited,
  time_limit: ARENA_STATUS.timeout,
  campaign_ended: ARENA_STATUS.timeout,
  campaign_closed: ARENA_STATUS.timeout,
} as const;
export type EndedReason = keyof typeof ENDED;

/** The clocks of a session as the database reports them (seconds, negative once past). */
export interface DeadlineState {
  closed: boolean;
  /** Seconds left of the 5 minutes (started_at + 300 - now). */
  timeLeft: number;
  /** Seconds left of the campaign (to_date - now). */
  windowLeft: number;
  gapSeconds: number;
  paused: boolean;
}

/** Whether the session has to end now, and why: the clock that ran out first, or the campaign closed. null: it goes on. */
export function endOf(s: DeadlineState): EndedReason | null {
  const first = Math.min(s.timeLeft, s.windowLeft);
  if (first <= 0) return s.timeLeft <= s.windowLeft ? 'time_limit' : 'campaign_ended';
  return s.closed ? 'campaign_closed' : null;
}

/** Seconds to credit to the question on screen for the stretch since the time mark (none while paused; never past the end). */
export function stretchOf(s: DeadlineState): number {
  if (s.paused) return 0;
  const toEnd = s.gapSeconds + Math.min(s.timeLeft, s.windowLeft);
  return Math.max(0, Math.min(Math.round(s.gapSeconds), Math.round(toEnd), STRETCH_CAP_SECONDS));
}

export const remainingOf = (s: DeadlineState) => Math.max(0, Math.min(s.timeLeft, s.windowLeft));

// ---------------------------------------------------------------- score, league, XP

/** campaign_leaderboards.league (lower case there), best first: the share of the maximum score each one starts at. */
export const LEAGUES = [
  { name: 'LEGEND', minPercent: 80 },
  { name: 'ELITE', minPercent: 50 },
  { name: 'CHALLENGER', minPercent: 0 },
] as const;
export type LeagueName = (typeof LEAGUES)[number]['name'];

export interface LeagueState {
  name: LeagueName;
  /** The next league up and the points missing to reach it; null in Legend. */
  next: LeagueName | null;
  pointsToNext: number | null;
}

/** The league of a score in a campaign of `questions` questions (pure: nothing about other students). */
export function leagueOf(score: number, questions: number): LeagueState {
  const max = Math.max(1, questions) * POINTS_PER_QUESTION;
  const at = LEAGUES.findIndex((l) => score * 100 >= l.minPercent * max);
  const index = at < 0 ? LEAGUES.length - 1 : at;
  const next = index > 0 ? LEAGUES[index - 1] : null;
  return { name: LEAGUES[index].name, next: next?.name ?? null, pointsToNext: next ? Math.ceil((next.minPercent * max) / 100) - score : null };
}

/** How much of an answer's XP reaches the account: the part of the running score past the best earlier attempt. */
export const creditOf = (scoreBefore: number, earlierBest: number) => (xp: number) => Math.max(0, scoreBefore + xp - Math.max(scoreBefore, earlierBest));

/** XP of the answers credited by one attempt in all (before boosts). */
export const creditedOf = (score: number, earlierBest: number) => Math.max(0, score - earlierBest);

export interface AttemptScore {
  attemptNumber: number;
  score: number;
  timeSeconds: number;
  /** Questions finished: an attempt without any counts only when there is no other. */
  finished: number;
}

/** The attempt that counts: the highest score, then the lowest time, then the earlier one. */
export function bestOf<T extends AttemptScore>(attempts: T[]): T | null {
  return [...attempts].sort((a, b) => Number(b.finished > 0) - Number(a.finished > 0) || b.score - a.score || a.timeSeconds - b.timeSeconds || a.attemptNumber - b.attemptNumber)[0] ?? null;
}

// ---------------------------------------------------------------- entry

export interface AccountAccess {
  paymentPremium: boolean;
  totalXp: number;
  shadows: number;
  freeEntriesUsed: number;
}

export type AccessReason = 'SUBSCRIBED' | 'FREE_ENTRY' | 'FREE_ENTRIES_USED' | 'SUBSCRIPTION_REQUIRED';

export interface AccessState {
  /** The student can enter a new campaign of this arena now. */
  canEnter: boolean;
  /** SUBSCRIBED: a subscription is active; FREE_ENTRY: a free entry will be used; FREE_ENTRIES_USED (Periodic) and
   * SUBSCRIPTION_REQUIRED (Special): a subscription is needed. */
  reason: AccessReason;
  subscription: {
    active: boolean;
    paid: boolean;
    learning: boolean;
    /** What the Learning subscription needs and where the student is. */
    learningProgress: { xp: number; xpNeeded: number; shadows: number; shadowsNeeded: number };
  };
  freeEntries: { limit: number; used: number; left: number };
  /** Entering now uses one free entry (Periodic, no subscription). */
  usesFreeEntry: boolean;
}

/** The entry rules of an arena for a student (pure). */
export function accessOf(arena: ArenaInfo, a: AccountAccess): AccessState {
  const learning = a.totalXp >= LEARNING_SUBSCRIPTION_XP && a.shadows >= LEARNING_SUBSCRIPTION_SHADOWS;
  const active = a.paymentPremium || learning;
  const limit = arena.freeEntries;
  const used = Math.max(0, a.freeEntriesUsed);
  const left = Math.max(0, limit - used);
  const subscription = {
    active,
    paid: a.paymentPremium,
    learning,
    learningProgress: { xp: a.totalXp, xpNeeded: LEARNING_SUBSCRIPTION_XP, shadows: a.shadows, shadowsNeeded: LEARNING_SUBSCRIPTION_SHADOWS },
  };
  const freeEntries = { limit, used: limit ? Math.min(used, limit) : 0, left };
  if (active) return { canEnter: true, reason: 'SUBSCRIBED', subscription, freeEntries, usesFreeEntry: false };
  if (left > 0) return { canEnter: true, reason: 'FREE_ENTRY', subscription, freeEntries, usesFreeEntry: true };
  return { canEnter: false, reason: limit ? 'FREE_ENTRIES_USED' : 'SUBSCRIPTION_REQUIRED', subscription, freeEntries, usesFreeEntry: false };
}

export const ACCESS_MESSAGE: Record<'FREE_ENTRIES_USED' | 'SUBSCRIPTION_REQUIRED', string> = {
  FREE_ENTRIES_USED: `Your ${PERIODIC_FREE_ENTRIES} free Periodic Arena entries are used: a Paid subscription or the Learning subscription (${LEARNING_SUBSCRIPTION_XP} XP and ${LEARNING_SUBSCRIPTION_SHADOWS} Shadows) is needed to enter.`,
  SUBSCRIPTION_REQUIRED: `Special Arena needs a Paid subscription or the Learning subscription (${LEARNING_SUBSCRIPTION_XP} XP and ${LEARNING_SUBSCRIPTION_SHADOWS} Shadows).`,
};
