import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService, UploadedFile } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { claimSchema, listQuery, pageQuery, submitSchema } from './tip-competitions.schemas';
import {
  CONTENT_TYPES,
  CompetitionTimes,
  mediaOf,
  othersVisible,
  PRIZE_GIFT,
  remainingSeconds,
  REWARD_STATUS,
  submitBlockedReason,
  TIP_STATUS,
  TipState,
  tipStateOf,
} from './tip-competitions.rules';

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const COMPETITION_CLASS = 'BxBlockEducationalGamification::TipCompetition';
const SUBMISSION_CLASS = 'BxBlockEducationalGamification::TipSubmission';
const REWARD_CLASS = 'BxBlockEducationalGamification::TipCompetitionRewardAllocation';
const RESULTS_LIMIT = 50;

interface CompetitionRow extends CompetitionTimes {
  id: bigint;
  title: string;
  description: string | null;
  contentType: number;
  contentText: string | null;
  participants: number;
  submitted: boolean;
}
interface SubmissionRow {
  id: bigint;
  accountId: bigint;
  description: string | null;
  submittedAt: Date | null;
  createdAt: Date;
}
interface RewardRow {
  id: bigint;
  accountId: bigint;
  tipSubmissionId: bigint;
  prizeType: number;
  rewardGiftName: string | null;
  xpAmount: number | null;
  rank: number | null;
  status: number;
  trackingNumber: string | null;
}

const COMPETITION_COLUMNS = (accountId: bigint) => Prisma.sql`
  c.id, c.title, c.description, c.content_type AS "contentType", c.content_text AS "contentText", c.status,
  c.start_date AS "startDate", c.end_date AS "endDate", c.rewards_finalized AS "rewardsFinalized",
  (SELECT COUNT(*)::int FROM tip_submissions s WHERE s.tip_competition_id = c.id) AS participants,
  EXISTS (SELECT 1 FROM tip_submissions s WHERE s.tip_competition_id = c.id AND s.account_id = ${accountId}) AS submitted`;

/** Shown to students: published or closed, and started (drafts and scheduled ones stay hidden). */
const VISIBLE = Prisma.sql`c.status IN (${TIP_STATUS.published}, ${TIP_STATUS.closed}) AND c.start_date <= ${NOW}`;
const LIVE = Prisma.sql`c.status = ${TIP_STATUS.published} AND c.end_date > ${NOW}`;

/**
 * Student side of TIP competitions: list, detail, the one submission (image or video + description),
 * other students' entries, the final results and the gift claim. See tip-competitions.rules.ts.
 */
@Injectable()
export class TipCompetitionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async list(accountId: bigint, query: z.output<typeof listQuery>) {
    const filter =
      query.filter === 'live'
        ? Prisma.sql`AND ${LIVE}`
        : query.filter === 'past'
          ? Prisma.sql`AND NOT (${LIVE})`
          : query.filter === 'mine'
            ? Prisma.sql`AND EXISTS (SELECT 1 FROM tip_submissions s WHERE s.tip_competition_id = c.id AND s.account_id = ${accountId})`
            : Prisma.empty;
    const where = Prisma.sql`WHERE ${VISIBLE} ${filter}`;
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total FROM tip_competitions c ${where}`;
    const rows = await this.prisma.$queryRaw<CompetitionRow[]>`
      SELECT ${COMPETITION_COLUMNS(accountId)} FROM tip_competitions c ${where}
      ORDER BY (${LIVE}) DESC, CASE WHEN ${LIVE} THEN c.end_date END ASC, c.end_date DESC, c.id DESC
      LIMIT ${query.perPage} OFFSET ${(query.page - 1) * query.perPage}`;
    const now = new Date();
    return { competitions: rows.map((r) => this.summary(r, now)), page: query.page, perPage: query.perPage, total };
  }

  async detail(accountId: bigint, competitionId: bigint) {
    const c = await this.visible(this.prisma, accountId, competitionId);
    const now = new Date();
    const state = tipStateOf(c, now);
    const [file] = Number(c.contentType) === 0 ? [null] : [(await this.storage.filesFor(COMPETITION_CLASS, c.id, ['content_file']).catch(() => ({ content_file: null }))).content_file];
    const mine = await this.mySubmission(accountId, c.id);
    return {
      ...this.summary(c, now),
      content: {
        text: Number(c.contentType) === 0 ? c.contentText : null,
        file: file ? { type: Number(c.contentType) === 1 ? ('video' as const) : ('image' as const), url: file.url, contentType: file.contentType } : null,
      },
      mySubmission: mine,
      myResult: state === 'results' && mine ? await this.myResult(accountId, c.id) : null,
      othersVisible: othersVisible(state, !!mine),
    };
  }

  /**
   * The student's one submission. The file is checked (type, size, first bytes) and uploaded first; then, in one
   * transaction that holds the competition row (so an admin's "End now" is decided either before or after it, never
   * in between) the window and the one-per-student rule are checked again and the submission is saved WITH its file.
   * A refused submission removes the uploaded file.
   */
  async submit(accountId: bigint, competitionId: bigint, body: z.output<typeof submitSchema>, file: UploadedFile | undefined) {
    const { kind, error } = mediaOf(file);
    if (error) throw new AppError(422, 'VALIDATION_FAILED', error, { file: [error] });
    // Fail fast before the upload (checked again in the transaction).
    const before = await this.visible(this.prisma, accountId, competitionId, true);
    this.assertOpen(before);
    if (before.submitted) throw alreadySubmitted();
    if (!this.storage.configured) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'File storage is not configured on the server, so entries cannot be uploaded yet.');

    const blobId = await this.storage.uploadBlob(file!);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const [c] = await tx.$queryRaw<CompetitionRow[]>`
          SELECT ${COMPETITION_COLUMNS(accountId)} FROM tip_competitions c WHERE c.id = ${competitionId} FOR SHARE`;
        if (!c) throw new AppError(404, 'NOT_FOUND', 'TIP competition not found.');
        this.assertOpen(c);
        if (c.submitted) throw alreadySubmitted();
        let id: bigint;
        try {
          [{ id }] = await tx.$queryRaw<{ id: bigint }[]>`
            INSERT INTO tip_submissions (tip_competition_id, account_id, description, submitted_at, created_at, updated_at)
            VALUES (${competitionId}, ${accountId}, ${body.description}, ${NOW}, ${NOW}, ${NOW}) RETURNING id`;
        } catch (e) {
          // The unique index (competition, account): a second device sent one a moment ago.
          if (String((e as Error).message).includes('23505') || (e as { meta?: { code?: string } }).meta?.code === '23505') throw alreadySubmitted();
          throw e;
        }
        await this.storage.attachBlob(tx, SUBMISSION_CLASS, id, kind!, blobId);
        return id;
      });
    } catch (e) {
      await this.storage.discardBlob(blobId).catch(() => undefined);
      throw e;
    }
  }

  /** Other students' entries, newest first (after submitting, or once submissions are over: no copying). */
  async others(accountId: bigint, competitionId: bigint, query: z.output<typeof pageQuery>) {
    const c = await this.visible(this.prisma, accountId, competitionId);
    if (!othersVisible(tipStateOf(c), c.submitted)) {
      throw new AppError(403, 'TIP_ENTRIES_HIDDEN', 'Send your entry first: the other entries are shown after you submit, or when submissions end.');
    }
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT COUNT(*)::int AS total FROM tip_submissions WHERE tip_competition_id = ${competitionId} AND account_id <> ${accountId}`;
    const rows = await this.prisma.$queryRaw<SubmissionRow[]>`
      SELECT id, account_id AS "accountId", description, submitted_at AS "submittedAt", created_at AS "createdAt"
      FROM tip_submissions WHERE tip_competition_id = ${competitionId} AND account_id <> ${accountId}
      ORDER BY COALESCE(submitted_at, created_at) DESC, id DESC
      LIMIT ${query.perPage} OFFSET ${(query.page - 1) * query.perPage}`;
    const [authors, files] = await Promise.all([this.authors(rows.map((r) => r.accountId)), this.mediaOf(rows.map((r) => r.id))]);
    return {
      submissions: rows.map((r) => ({
        id: Number(r.id),
        ...(authors.get(r.accountId.toString()) ?? { userName: null, favoriteColor: null }),
        description: r.description ?? '',
        media: files.get(r.id.toString()) ?? null,
        submittedAt: (r.submittedAt ?? r.createdAt).toISOString(),
      })),
      page: query.page,
      perPage: query.perPage,
      total,
    };
  }

  /** The final ranking (rewarded entries by rank) once an admin finalized; before that, nothing is ranked publicly. */
  async results(accountId: bigint, competitionId: bigint) {
    const c = await this.visible(this.prisma, accountId, competitionId);
    const state = tipStateOf(c);
    const base = { competitionId: Number(c.id), state: state as Exclude<TipState, 'hidden'>, participants: c.participants };
    if (state !== 'results') return { ...base, final: false, winners: [], me: null };
    const rewards = await this.prisma.$queryRaw<RewardRow[]>`
      SELECT id, account_id AS "accountId", tip_submission_id AS "tipSubmissionId", prize_type AS "prizeType", reward_gift_name AS "rewardGiftName",
             xp_amount AS "xpAmount", rank, status, tracking_number AS "trackingNumber"
      FROM tip_competition_reward_allocations WHERE tip_competition_id = ${competitionId}
      ORDER BY rank ASC NULLS LAST, id ASC LIMIT ${RESULTS_LIMIT}`;
    const subs = rewards.length
      ? await this.prisma.$queryRaw<SubmissionRow[]>`
          SELECT id, account_id AS "accountId", description, submitted_at AS "submittedAt", created_at AS "createdAt"
          FROM tip_submissions WHERE id IN (${Prisma.join(rewards.map((r) => r.tipSubmissionId))})`
      : [];
    const subById = new Map(subs.map((s) => [s.id.toString(), s]));
    const [authors, files, giftImages] = await Promise.all([
      this.authors(rewards.map((r) => r.accountId)),
      this.mediaOf(rewards.map((r) => r.tipSubmissionId)),
      this.giftImages(rewards.map((r) => r.id)),
    ]);
    return {
      ...base,
      final: true,
      winners: rewards.map((r, i) => ({
        rank: r.rank ?? i + 1,
        ...(authors.get(r.accountId.toString()) ?? { userName: null, favoriteColor: null }),
        isMe: r.accountId === accountId,
        prize: prizeOf(r, giftImages.get(r.id.toString()) ?? null),
        submission: { description: subById.get(r.tipSubmissionId.toString())?.description ?? '', media: files.get(r.tipSubmissionId.toString()) ?? null },
      })),
      me: c.submitted ? await this.myResult(accountId, c.id) : null,
    };
  }

  /** The address for a gift: only once results are final, only a gift still waiting (Rails claim! sets it approved). */
  async claim(accountId: bigint, competitionId: bigint, body: z.output<typeof claimSchema>) {
    await this.prisma.$transaction(async (tx) => {
      const c = await this.visible(tx, accountId, competitionId);
      const [reward] = await tx.$queryRaw<RewardRow[]>`
        SELECT id, account_id AS "accountId", tip_submission_id AS "tipSubmissionId", prize_type AS "prizeType", reward_gift_name AS "rewardGiftName",
               xp_amount AS "xpAmount", rank, status, tracking_number AS "trackingNumber"
        FROM tip_competition_reward_allocations WHERE tip_competition_id = ${competitionId} AND account_id = ${accountId} FOR UPDATE`;
      if (!reward) throw new AppError(404, 'NOT_FOUND', 'You have no reward in this competition.');
      if (tipStateOf(c) !== 'results') throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'The results are not final yet: the reward can be claimed once they are published.');
      if (Number(reward.prizeType) !== PRIZE_GIFT) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'XP rewards are added to your total automatically: there is nothing to claim.');
      if (Number(reward.status) !== 0) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This gift was already claimed.');
      await tx.$executeRaw`
        UPDATE tip_competition_reward_allocations
           SET status = 1, full_name = ${body.fullName}, email = ${body.email}, phone = ${body.phone}, address_line1 = ${body.addressLine1},
               address_line2 = ${body.addressLine2 ?? null}, city = ${body.city}, country = ${body.country}, postal_code = ${body.postalCode},
               claimed_at = ${NOW}, approved_at = ${NOW}, updated_at = ${NOW}
         WHERE id = ${reward.id}`;
    });
    return this.myResult(accountId, competitionId);
  }

  // ------------------------------------------------------------------ helpers

  private summary(c: CompetitionRow, now: Date) {
    const state = tipStateOf(c, now) as Exclude<TipState, 'hidden'>;
    return {
      id: Number(c.id),
      title: c.title,
      description: c.description,
      contentType: CONTENT_TYPES[Number(c.contentType)] ?? 'text',
      state,
      startsAt: c.startDate.toISOString(),
      endsAt: c.endDate.toISOString(),
      remainingSeconds: remainingSeconds(c, now),
      participants: c.participants,
      submitted: c.submitted,
      canSubmit: state === 'live' && !c.submitted,
    };
  }

  /** A competition the student may see (404 otherwise: drafts, scheduled ones, unknown ids). */
  private async visible(db: Prisma.TransactionClient | PrismaService, accountId: bigint, competitionId: bigint, forSubmit = false): Promise<CompetitionRow> {
    const [c] = await db.$queryRaw<CompetitionRow[]>`SELECT ${COMPETITION_COLUMNS(accountId)} FROM tip_competitions c WHERE c.id = ${competitionId}`;
    if (!c || tipStateOf(c) === 'hidden') {
      // A published one not started yet: say so when submitting (the app may hold an old link).
      if (forSubmit && c && Number(c.status) === TIP_STATUS.published) throw notOpen('not_started');
      throw new AppError(404, 'NOT_FOUND', 'TIP competition not found.');
    }
    return c;
  }

  private assertOpen(c: CompetitionRow) {
    const reason = submitBlockedReason(c);
    if (reason) throw notOpen(reason);
  }

  private async mySubmission(accountId: bigint, competitionId: bigint) {
    const [s] = await this.prisma.$queryRaw<SubmissionRow[]>`
      SELECT id, account_id AS "accountId", description, submitted_at AS "submittedAt", created_at AS "createdAt"
      FROM tip_submissions WHERE tip_competition_id = ${competitionId} AND account_id = ${accountId}`;
    if (!s) return null;
    const files = await this.mediaOf([s.id]);
    return { id: Number(s.id), description: s.description ?? '', media: files.get(s.id.toString()) ?? null, submittedAt: (s.submittedAt ?? s.createdAt).toISOString() };
  }

  private async myResult(accountId: bigint, competitionId: bigint) {
    const [r] = await this.prisma.$queryRaw<RewardRow[]>`
      SELECT id, account_id AS "accountId", tip_submission_id AS "tipSubmissionId", prize_type AS "prizeType", reward_gift_name AS "rewardGiftName",
             xp_amount AS "xpAmount", rank, status, tracking_number AS "trackingNumber"
      FROM tip_competition_reward_allocations WHERE tip_competition_id = ${competitionId} AND account_id = ${accountId}`;
    if (!r) return { rewarded: false, rank: null, prize: null, rewardStatus: null, canClaim: false, trackingNumber: null };
    const images = await this.giftImages([r.id]);
    const status = REWARD_STATUS[Number(r.status)] ?? 'pending';
    return {
      rewarded: true,
      rank: r.rank,
      prize: prizeOf(r, images.get(r.id.toString()) ?? null),
      rewardStatus: status,
      canClaim: Number(r.prizeType) === PRIZE_GIFT && status === 'pending',
      trackingNumber: r.trackingNumber,
    };
  }

  private async authors(accountIds: bigint[]) {
    const out = new Map<string, { userName: string | null; favoriteColor: string | null }>();
    if (!accountIds.length) return out;
    const rows = await this.prisma.$queryRaw<{ id: bigint; user_name: string | null; favorite_color: string | null }[]>`
      SELECT a.id, p.user_name, p.favorite_color FROM accounts a
      LEFT JOIN LATERAL (SELECT user_name, favorite_color FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id IN (${Prisma.join([...new Set(accountIds.map(String))].map((x) => BigInt(x)))})`;
    for (const r of rows) out.set(r.id.toString(), { userName: r.user_name, favoriteColor: r.favorite_color?.trim() || null });
    return out;
  }

  private async mediaOf(submissionIds: bigint[]) {
    const out = new Map<string, { type: 'image' | 'video'; url: string | null; contentType: string | null }>();
    if (!submissionIds.length) return out;
    const files = await this.storage.filesForMany(SUBMISSION_CLASS, submissionIds, ['image', 'video']).catch(() => new Map());
    for (const [id, f] of files) {
      const file = f.image ?? f.video;
      if (file) out.set(id, { type: f.image ? 'image' : 'video', url: file.url, contentType: file.contentType });
    }
    return out;
  }

  private async giftImages(rewardIds: bigint[]) {
    const out = new Map<string, string | null>();
    if (!rewardIds.length) return out;
    const files = await this.storage.filesForMany(REWARD_CLASS, rewardIds, ['reward_gift_image']).catch(() => new Map());
    for (const [id, f] of files) out.set(id, f.reward_gift_image?.url ?? null);
    return out;
  }
}

function prizeOf(r: RewardRow, giftImageUrl: string | null) {
  return Number(r.prizeType) === PRIZE_GIFT
    ? { type: 'gift' as const, giftName: r.rewardGiftName, giftImageUrl, xp: null }
    : { type: 'xp' as const, giftName: null, giftImageUrl: null, xp: r.xpAmount };
}

const alreadySubmitted = () => new AppError(409, 'ALREADY_SUBMITTED', 'You have already sent your entry for this competition.');
const notOpen = (reason: 'not_started' | 'ended' | 'closed') =>
  new AppError(
    409,
    'TIP_COMPETITION_NOT_OPEN',
    reason === 'not_started' ? 'This competition has not started yet.' : reason === 'closed' ? 'This competition was ended: entries are no longer accepted.' : 'Submissions for this competition have ended.',
    { reason: [reason] },
  );
