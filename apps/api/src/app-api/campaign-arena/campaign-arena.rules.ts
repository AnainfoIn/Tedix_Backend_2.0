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
 * - 5 minutes of ACTIVE time per attempt, counted by the server (common/challenge-clock.ts): paused time never counts, and
 *   an attempt opened again without a pause call gets 60 s of the time away at most. The student can resume the attempt as
 *   long as the campaign is live; its end (to_date) is real time and ends the attempt whatever time is left. The attempt
 *   ends at whichever comes first (time_limit / campaign_ended), or at once when an admin closes the campaign
 *   (campaign_closed). Ended sessions keep their answers, XP and time.
 * - completed when all its questions are finished (correct, Solution or Skip, whatever the score).
 * - the score of an attempt: 10 per first-try correct answer, 5 after a wrong answer (arena_sessions.score_xp, the sum of
 *   arena_attempts.xp_earned), never boosted. Its time (score_seconds): the active time used up to the last finished
 *   question (paused time not counted). The leaderboard ranks the best attempts: score, then time, lowest first.
 * - the league (Challenger, Elite, Legend): the student's best score as a share of the campaign's maximum. It never depends
 *   on other students and never falls.
 * - XP credited to the account: the joining XP (main_stage_competition_joined / special_arena_competition_joined) once per
 *   campaign; the answers' XP as they are given, but only what goes past the student's best earlier attempt, so that a
 *   campaign credits its best score, whatever the number of attempts.
 * Entry (both arenas, checked for every new attempt):
 * - the profile: first name, last name, city and school are required (PROFILE_REQUIRED, with what is missing).
 * - Premium is the Paid Premium (accounts.payment_premium) or the Learning Premium (1000 XP or more: total_xp, or Rails'
 *   accounts.learning_premium); both count the same.
 * - Periodic Arena: 3 free competitions per account for life (accounts.freemium_arena_attempts_count: one per competition,
 *   taken with attempt 1, whatever the attempts after it); after them Premium. A Premium student never uses a free entry.
 * - Special Arena: Premium AND 5 unlocked Shadows or more; no free entry.
 * - the leaderboard is shown once the competition has ended or was closed; while it is live the student sees only their own
 *   score and league (LEADERBOARD_NOT_READY).
 * Rails tables are written in the Rails format (arena_sessions with arena_type periodic / special and campaign_id,
 * arena_attempts). Closing a campaign, its leaderboard, winners and prizes are the API's own (campaign-results.service.ts).
 */
/** Active seconds per attempt (paused time never counts). */
export const CAMPAIGN_TIME_LIMIT_SECONDS = 300;
export const MAX_ATTEMPTS = 3;
/** XP of a question answered right the first time: what the most a campaign can give is counted from. */
export const POINTS_PER_QUESTION = 10;
export const PERIODIC_FREE_ENTRIES = 3;
/** Learning Premium: this much XP (the same as Paid Premium for the arenas). */
export const LEARNING_SUBSCRIPTION_XP = 1000;
/** Special Arena: unlocked Shadows needed, with Premium. */
export const SPECIAL_ARENA_SHADOWS = 5;
/** @deprecated the Learning Premium no longer needs Shadows; Special Arena does: SPECIAL_ARENA_SHADOWS. */
export const LEARNING_SUBSCRIPTION_SHADOWS = SPECIAL_ARENA_SHADOWS;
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
  /** Unlocked Shadows needed besides Premium (Special only). */
  shadowsNeeded: number;
}
export const ARENAS: Record<ArenaKind, ArenaInfo> = {
  periodic: { kind: 'periodic', arenaType: 1, label: 'Periodic Arena', competitionType: 'main_stage', entryKey: 'main_stage_competition_joined', freeEntries: PERIODIC_FREE_ENTRIES, shadowsNeeded: 0 },
  special: { kind: 'special', arenaType: 2, label: 'Special Arena', competitionType: 'special_arena', entryKey: 'special_arena_competition_joined', freeEntries: 0, shadowsNeeded: SPECIAL_ARENA_SHADOWS },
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

/** The profile fields both arenas need. */
export const PROFILE_FIELDS = ['firstName', 'lastName', 'city', 'school'] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export interface AccountAccess {
  paymentPremium: boolean;
  /** Rails' accounts.learning_premium (set at 1000 XP); total_xp counts too. */
  learningPremium?: boolean;
  totalXp: number;
  shadows: number;
  freeEntriesUsed: number;
  /** Profile fields still empty (PROFILE_FIELDS). */
  profileMissing?: ProfileField[];
}

export type AccessReason = 'SUBSCRIBED' | 'FREE_ENTRY' | 'FREE_ENTRIES_USED' | 'SUBSCRIPTION_REQUIRED' | 'SHADOWS_REQUIRED' | 'PROFILE_REQUIRED';

export interface AccessState {
  /** The student can enter a new competition (start a new attempt) of this arena now. */
  canEnter: boolean;
  /** PROFILE_REQUIRED: the profile is incomplete (first); SUBSCRIBED: Premium (and for Special the Shadows); FREE_ENTRY: a
   * free entry will be used; FREE_ENTRIES_USED (Periodic) and SUBSCRIPTION_REQUIRED (Special): Premium is needed;
   * SHADOWS_REQUIRED (Special): Premium, but not 5 Shadows yet. */
  reason: AccessReason;
  subscription: {
    /** Premium: Paid or Learning (both count the same). */
    active: boolean;
    paid: boolean;
    learning: boolean;
    /** Learning Premium (XP) and, for Special Arena, the Shadows needed besides Premium (0 for Periodic). */
    learningProgress: { xp: number; xpNeeded: number; shadows: number; shadowsNeeded: number };
  };
  freeEntries: { limit: number; used: number; left: number };
  /** Entering now uses one free entry (Periodic, no Premium). */
  usesFreeEntry: boolean;
  profile: { complete: boolean; missing: ProfileField[] };
}

/** The entry rules of an arena for a student (pure). */
export function accessOf(arena: ArenaInfo, a: AccountAccess): AccessState {
  const learning = a.totalXp >= LEARNING_SUBSCRIPTION_XP || !!a.learningPremium;
  const active = a.paymentPremium || learning;
  const limit = arena.freeEntries;
  const used = Math.max(0, a.freeEntriesUsed);
  const left = Math.max(0, limit - used);
  const subscription = {
    active,
    paid: a.paymentPremium,
    learning,
    learningProgress: { xp: a.totalXp, xpNeeded: LEARNING_SUBSCRIPTION_XP, shadows: a.shadows, shadowsNeeded: arena.shadowsNeeded },
  };
  const freeEntries = { limit, used: limit ? Math.min(used, limit) : 0, left };
  const missing = [...(a.profileMissing ?? [])];
  const profile = { complete: !missing.length, missing };
  const base = { subscription, freeEntries, profile };
  if (missing.length) return { canEnter: false, reason: 'PROFILE_REQUIRED', ...base, usesFreeEntry: false };
  if (active && a.shadows >= arena.shadowsNeeded) return { canEnter: true, reason: 'SUBSCRIBED', ...base, usesFreeEntry: false };
  if (active) return { canEnter: false, reason: 'SHADOWS_REQUIRED', ...base, usesFreeEntry: false };
  if (left > 0) return { canEnter: true, reason: 'FREE_ENTRY', ...base, usesFreeEntry: true };
  return { canEnter: false, reason: limit ? 'FREE_ENTRIES_USED' : 'SUBSCRIPTION_REQUIRED', ...base, usesFreeEntry: false };
}

/** Labels of the profile fields, for the message. */
const PROFILE_LABEL: Record<ProfileField, string> = { firstName: 'first name', lastName: 'last name', city: 'city', school: 'school' };
export const profileMessage = (arena: ArenaInfo, missing: ProfileField[]) =>
  `Complete your profile to enter ${arena.label}: ${missing.map((f) => PROFILE_LABEL[f]).join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing.`;

export const ACCESS_MESSAGE: Record<'FREE_ENTRIES_USED' | 'SUBSCRIPTION_REQUIRED' | 'SHADOWS_REQUIRED', string> = {
  FREE_ENTRIES_USED: `Your ${PERIODIC_FREE_ENTRIES} free Periodic Arena competitions are used: Premium is needed to enter (Paid Premium, or Learning Premium with ${LEARNING_SUBSCRIPTION_XP} XP).`,
  SUBSCRIPTION_REQUIRED: `Special Arena needs Premium (Paid Premium, or Learning Premium with ${LEARNING_SUBSCRIPTION_XP} XP) and ${SPECIAL_ARENA_SHADOWS} unlocked Shadows.`,
  SHADOWS_REQUIRED: `Special Arena needs ${SPECIAL_ARENA_SHADOWS} unlocked Shadows besides Premium.`,
};
