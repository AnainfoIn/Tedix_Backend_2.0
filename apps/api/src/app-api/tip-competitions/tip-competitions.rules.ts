/**
 * Rules of the student side of TIP competitions (Rails TipCompetition / TipSubmission), kept free of the
 * database so they can be tested on their own.
 *
 * A competition is content (text, image or video) the admin publishes for a live window. While it is live a
 * student sends ONE submission: an image or a video with a description. After the window (or when an admin
 * ends it early) the admin reviews the submissions, rewards some (a gift or XP), orders them, and finalizes:
 * only then do students see the results, XP is credited and gifts can be claimed.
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
