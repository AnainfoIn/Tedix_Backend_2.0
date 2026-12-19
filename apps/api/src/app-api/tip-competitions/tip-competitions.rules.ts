/**
 * Rules of the student side of TIP competitions (Rails TipCompetition / TipSubmission), kept free of the
 * database so they can be tested on their own.
 *
 * A competition is content (text, image or video) the admin publishes for a live window. While it is live a
 * student sends ONE submission: an image or a video with a description. After the window (or when an admin
 * ends it early) the admin reviews the submissions, rewards some (a gift or XP), orders them, and finalizes:
 * only then do students see the results, XP is credited and gifts can be claimed.
 *
 * Competitions with a voting window (db change 022; every new one) add, between the submissions and the admin's
 * review, a vote of all registered users:
 * - submission: one entry per student, uploaded at most 3 times in all (the first and 2 replacements), never once it
 *   has a vote (voting starts after submissions end, so in practice: until submissions end);
 * - waiting: submissions are over, voting has not started;
 * - voting: every registered user picks 3 entries (fewer when there are fewer other entries), never their own, and can
 *   change the 3 until voting ends;
 * - counting: voting is over; the admin assigns the prizes (the existing reward allocations), helped by the ranking;
 * - results: finalized. The ranking is by votes; equal votes: the earlier entry (first upload) is ranked higher.
 * Old competitions (no voting window) keep the review flow above unchanged. The phase of a voting competition comes
 * from its dates (Rails' auto-close may set it Closed when submissions end; voting still goes on).
 */

/** tip_competitions.status */
export const TIP_STATUS = { draft: 0, published: 1, closed: 2 } as const;
/** tip_competitions.content_type */
export const CONTENT_TYPES = ['text', 'video', 'image'] as const;
/** tip_competition_reward_allocations.prize_type / status (Rails: physical = gift; approved = claimed). */
export const PRIZE_GIFT = 0;
export const PRIZE_XP = 1;
export const REWARD_STATUS = ['pending', 'claimed', 'shipped', 'delivered', 'credited'] as const;

export interface CompetitionTimes {
  status: number;
  startDate: Date;
  endDate: Date;
  rewardsFinalized: boolean | null;
  /** The voting window (db change 022). Both empty: an old competition, reviewed by an admin. */
  votingStartDate?: Date | null;
  votingEndDate?: Date | null;
}

/**
 * What a student sees:
 * - `hidden`: a draft, or published but not started yet (not shown, 404);
 * - `live`: published, started, before its end: submissions are open;
 * - `in_review`: the window ended or an admin ended it early; the admin is choosing the winners;
 * - `results`: rewards finalized: the ranking is final and public.
 */
export type TipState = 'hidden' | 'live' | 'in_review' | 'results';

export function tipStateOf(c: CompetitionTimes, now = new Date()): TipState {
  const status = Number(c.status);
  if (status === TIP_STATUS.closed) {
    // Closed but never started (an admin closed a scheduled one): nobody saw it.
    if (c.startDate > now) return 'hidden';
    return c.rewardsFinalized ? 'results' : 'in_review';
  }
  if (status !== TIP_STATUS.published || c.startDate > now) return 'hidden';
  return now < c.endDate ? 'live' : 'in_review';
}

/** Seconds left to submit (0 once not live). */
export function remainingSeconds(c: CompetitionTimes, now = new Date()): number {
  if (tipStateOf(c, now) !== 'live') return 0;
  return Math.max(0, Math.floor((c.endDate.getTime() - now.getTime()) / 1000));
}

/** Why a submission is refused now; null when it is accepted. */
export function submitBlockedReason(c: CompetitionTimes, now = new Date()): 'not_started' | 'ended' | 'closed' | null {
  const status = Number(c.status);
  if (status === TIP_STATUS.closed) return 'closed';
  if (status !== TIP_STATUS.published) return 'not_started';
  if (c.startDate > now) return 'not_started';
  if (now >= c.endDate) return 'ended';
  return null;
}

/** Other students' entries are shown once the student has sent theirs, or once submissions are over (no copying). */
export function othersVisible(state: TipState, submitted: boolean): boolean {
  return submitted || state === 'in_review' || state === 'results';
}

// ------------------------------------------------------------------ submission files

export const IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png'] as const;
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const DESCRIPTION_MAX = 1000;

export interface SubmittedFile {
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * The media kind of an uploaded file, checked by its declared type, its size AND its first bytes (a renamed file
 * is refused): JPEG, PNG; MP4 / MOV (ISO media, `ftyp` at byte 4), WebM (EBML header).
 */
export function mediaOf(file: SubmittedFile | undefined): { kind?: 'image' | 'video'; error?: string } {
  if (!file || !file.size) return { error: 'Add an image or a video' };
  const type = String(file.mimetype ?? '').toLowerCase();
  const head = file.buffer.subarray(0, 12);
  if ((IMAGE_TYPES as readonly string[]).includes(type)) {
    const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    const png = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!(jpeg || png)) return { error: 'The image is not a valid JPEG or PNG file' };
    if (file.size > MAX_IMAGE_BYTES) return { error: 'The image must be at most 5 MB' };
    return { kind: 'image' };
  }
  if ((VIDEO_TYPES as readonly string[]).includes(type)) {
    const isoMedia = head.subarray(4, 8).toString('latin1') === 'ftyp';
    const webm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (!(isoMedia || webm)) return { error: 'The video is not a valid MP4, MOV or WebM file' };
    if (file.size > MAX_VIDEO_BYTES) return { error: 'The video must be at most 50 MB' };
    return { kind: 'video' };
  }
  return { error: 'Upload an image (JPEG, PNG) or a video (MP4, MOV, WebM)' };
}

// ------------------------------------------------------------------ voting (db change 022)

/** Uploads of one entry in all: the first one and 2 replacements. */
export const MAX_UPLOADS = 3;
/** Entries each voter picks (fewer when the competition has fewer other entries). */
export const VOTES_PER_VOTER = 3;

export type TipMode = 'review' | 'voting';
/**
 * The phase shown to the app: voting competitions `submission`, `waiting`, `voting`, `counting`, `results`; old ones
 * `submission`, `review`, `results` (their state live / in_review / results).
 */
export type TipPhase = 'submission' | 'waiting' | 'voting' | 'counting' | 'review' | 'results';

export const modeOf = (c: CompetitionTimes): TipMode => (c.votingStartDate && c.votingEndDate ? 'voting' : 'review');

/** The phase of a competition the student can see (call tipStateOf first: hidden ones have none). */
export function phaseOf(c: CompetitionTimes, now = new Date()): TipPhase {
  const state = tipStateOf(c, now);
  if (modeOf(c) === 'review') return state === 'live' ? 'submission' : state === 'results' ? 'results' : 'review';
  if (c.rewardsFinalized) return 'results';
  if (state === 'live') return 'submission';
  if (now < c.votingStartDate!) return 'waiting';
  if (now < c.votingEndDate!) return 'voting';
  return 'counting';
}

/** When the current phase ends (the countdown of the app); null when nothing is timed (counting, review, results). */
export function phaseEndsAt(c: CompetitionTimes, phase: TipPhase): Date | null {
  if (phase === 'submission') return c.endDate;
  if (phase === 'waiting') return c.votingStartDate ?? null;
  if (phase === 'voting') return c.votingEndDate ?? null;
  return null;
}

/** Why an entry cannot be replaced now; null when it can. */
export function replaceBlockedReason(
  c: CompetitionTimes,
  entry: { uploadCount: number; votes: number },
  now = new Date(),
): 'old_competition' | 'not_open' | 'no_uploads_left' | 'has_votes' | null {
  if (modeOf(c) !== 'voting') return 'old_competition';
  if (submitBlockedReason(c, now)) return 'not_open';
  if (entry.votes > 0) return 'has_votes';
  if (entry.uploadCount >= MAX_UPLOADS) return 'no_uploads_left';
  return null;
}

/** How many entries a voter picks: 3, or every other entry when there are fewer. */
export const votesRequired = (otherEntries: number) => Math.min(VOTES_PER_VOTER, Math.max(0, otherEntries));

/**
 * The checked vote set, or why it is refused. `ids`: as sent; `eligible`: the competition's entries the voter may pick
 * (not their own); `required`: votesRequired().
 */
export function checkVoteSet(ids: number[], eligible: Set<number>, required: number): { ids: number[]; error?: string } {
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length) return { ids: unique, error: 'Pick each entry only once' };
  if (!required) return { ids: unique, error: 'There are no other entries to vote for in this competition' };
  if (unique.length !== required) {
    return { ids: unique, error: required === VOTES_PER_VOTER ? 'Pick exactly 3 entries' : `Pick all ${required} other ${required === 1 ? 'entry' : 'entries'}` };
  }
  const bad = unique.filter((id) => !eligible.has(id));
  if (bad.length) return { ids: unique, error: 'You can vote only for other students\' entries of this competition' };
  return { ids: unique };
}

export interface RankEntry {
  id: bigint;
  votes: number;
  submittedAt: Date;
}

/** The ranking by votes: more votes first; equal votes, the earlier entry (first upload); then the id. Places 1..n. */
export function rankByVotes<T extends RankEntry>(entries: T[]): Array<T & { place: number }> {
  return [...entries]
    .sort((a, b) => b.votes - a.votes || a.submittedAt.getTime() - b.submittedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e, i) => ({ ...e, place: i + 1 }));
}
