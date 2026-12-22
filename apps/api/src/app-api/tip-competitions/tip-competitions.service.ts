import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService, UploadedFile } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { ParentConsentService } from '../parent-consent/parent-consent.service';
import { PrizeClaimService } from '../prizes/prize-claims.service';
import { formatPrizeId, validXp } from '../prizes/prizes.rules';
import { claimSchema, listQuery, pageQuery, replaceSchema, submitSchema, votesSchema } from './tip-competitions.schemas';
import {
  checkVoteSet,
  CONTENT_TYPES,
  CompetitionTimes,
  MAX_UPLOADS,
  mediaOf,
  modeOf,
  othersVisible,
  phaseEndsAt,
  phaseOf,
  PRIZE_GIFT,
  rankByVotes,
  remainingSeconds,
  replaceBlockedReason,
  REWARD_STATUS,
  submitBlockedReason,
  TIP_STATUS,
  TipPhase,
  TipState,
  tipStateOf,
  votesRequired,
} from './tip-competitions.rules';

type Db = Prisma.TransactionClient | PrismaService;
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
  /** Entries the user voted for (0 before change 022). */
  myVotes: number;
}
interface SubmissionRow {
  id: bigint;
  accountId: bigint;
  description: string | null;
  submittedAt: Date | null;
  createdAt: Date;
  uploadCount: number;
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
  openedAt: Date | null;
}

/** Shown to students: published or closed, and started (drafts and scheduled ones stay hidden). */
const VISIBLE = Prisma.sql`c.status IN (${TIP_STATUS.published}, ${TIP_STATUS.closed}) AND c.start_date <= ${NOW}`;
/** Open for entries (both kinds). */
const LIVE = Prisma.sql`c.status = ${TIP_STATUS.published} AND c.end_date > ${NOW}`;

/**
 * Student side of TIP competitions: list, detail, the entry (image or video + description; voting competitions:
 * replaceable, 3 uploads in all), other students' entries, the votes (voting competitions), the results, the prize
 * (opened, a gift claimed with an address, shipped after a parent's consent). See tip-competitions.rules.ts.
 * Old competitions (no voting window) work exactly as before; so does all of it before db change 022.
 */
@Injectable()
export class TipCompetitionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly consent: ParentConsentService,
    private readonly claims: PrizeClaimService,
  ) {}

  /** Change 022 (voting window, uploads, votes, opened prizes). Without it every competition is an old one. */
  private voting() {
    return hasDbChange(this.prisma, 'tipVoting');
  }

  private async columns(accountId: bigint) {
    const v = await this.voting();
    return Prisma.sql`
      c.id, c.title, c.description, c.content_type AS "contentType", c.content_text AS "contentText", c.status,
      c.start_date AS "startDate", c.end_date AS "endDate", c.rewards_finalized AS "rewardsFinalized",
      ${v ? Prisma.sql`c.voting_start_date AS "votingStartDate", c.voting_end_date AS "votingEndDate",` : Prisma.sql`NULL::timestamp AS "votingStartDate", NULL::timestamp AS "votingEndDate",`}
      (SELECT COUNT(*)::int FROM tip_submissions s WHERE s.tip_competition_id = c.id) AS participants,
      EXISTS (SELECT 1 FROM tip_submissions s WHERE s.tip_competition_id = c.id AND s.account_id = ${accountId}) AS submitted,
      ${v ? Prisma.sql`(SELECT COUNT(*)::int FROM tip_votes tv WHERE tv.tip_competition_id = c.id AND tv.account_id = ${accountId})` : Prisma.sql`0`} AS "myVotes"`;
  }

  async list(accountId: bigint, query: z.output<typeof listQuery>) {
    const v = await this.voting();
    // Before 022 nothing is voting (and no constant goes into ORDER BY: Postgres refuses one).
    const votingNow = v
      ? Prisma.sql`c.voting_start_date IS NOT NULL AND c.voting_start_date <= ${NOW} AND c.voting_end_date > ${NOW} AND c.rewards_finalized IS NOT TRUE`
      : Prisma.sql`false`;
    const filter =
      query.filter === 'live'
        ? Prisma.sql`AND ${LIVE}`
        : query.filter === 'voting'
          ? Prisma.sql`AND ${votingNow}`
          : query.filter === 'past'
            ? Prisma.sql`AND NOT (${LIVE})`
            : query.filter === 'mine'
              ? Prisma.sql`AND EXISTS (SELECT 1 FROM tip_submissions s WHERE s.tip_competition_id = c.id AND s.account_id = ${accountId})`
              : Prisma.empty;
    const where = Prisma.sql`WHERE ${VISIBLE} ${filter}`;
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total FROM tip_competitions c ${where}`;
    const rows = await this.prisma.$queryRaw<CompetitionRow[]>`
      SELECT ${await this.columns(accountId)} FROM tip_competitions c ${where}
      ORDER BY (${LIVE}) DESC, ${v ? Prisma.sql`(${votingNow}) DESC,` : Prisma.empty} CASE WHEN ${LIVE} THEN c.end_date END ASC, c.end_date DESC, c.id DESC
      LIMIT ${query.perPage} OFFSET ${(query.page - 1) * query.perPage}`;
    const now = new Date();
    return { competitions: rows.map((r) => this.summary(r, now)), page: query.page, perPage: query.perPage, total };
  }

  async detail(accountId: bigint, competitionId: bigint) {
    const c = await this.visible(this.prisma, accountId, competitionId);
    const now = new Date();
    const state = tipStateOf(c, now);
    const phase = phaseOf(c, now);
    const [file] = Number(c.contentType) === 0 ? [null] : [(await this.storage.filesFor(COMPETITION_CLASS, c.id, ['content_file']).catch(() => ({ content_file: null }))).content_file];
    const mine = await this.mySubmission(c, accountId, now);
    return {
      ...this.summary(c, now),
      content: {
        text: Number(c.contentType) === 0 ? c.contentText : null,
        file: file ? { type: Number(c.contentType) === 1 ? ('video' as const) : ('image' as const), url: file.url, contentType: file.contentType } : null,
      },
      mySubmission: mine,
      myVotes: modeOf(c) === 'voting' ? await this.myVotes(c, accountId, phase) : null,
      myResult: state === 'results' && mine ? await this.myResult(accountId, c) : null,
      othersVisible: othersVisible(state, !!mine),
    };
  }

  /**
   * The student's one submission. The file is checked (type, size, first bytes) and uploaded first; then, in one
   * transaction that holds the competition row (so an admin's "End now" is decided either before or after it, never
   * in between) the window and the one-per-student rule are checked again and the submission is saved WITH its file.
   * A refused submission removes the uploaded file. Voting competitions need a complete profile (as the arenas).
   */
  async submit(accountId: bigint, competitionId: bigint, body: z.output<typeof submitSchema>, file: UploadedFile | undefined) {
    const { kind, error } = mediaOf(file);
    if (error) throw new AppError(422, 'VALIDATION_FAILED', error, { file: [error] });
    // Fail fast before the upload (checked again in the transaction).
    const before = await this.visible(this.prisma, accountId, competitionId, true);
    this.assertOpen(before);
    if (before.submitted) throw alreadySubmitted();
    if (modeOf(before) === 'voting') await this.assertProfile(accountId);
    if (!this.storage.configured) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'File storage is not configured on the server, so entries cannot be uploaded yet.');

    const blobId = await this.storage.uploadBlob(file!);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const [c] = await tx.$queryRaw<CompetitionRow[]>`
          SELECT ${await this.columns(accountId)} FROM tip_competitions c WHERE c.id = ${competitionId} FOR SHARE`;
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

  /**
   * Replaces the entry of a voting competition: a new file (and, when sent, a new description), while submissions are
   * open, at most 3 uploads in all, never once it has a vote. The new file is uploaded first; the entry row is locked
   * (two devices replacing at once: one after the other, each counted) and the old file goes once the new one is saved.
   */
  async replace(accountId: bigint, competitionId: bigint, body: z.output<typeof replaceSchema>, file: UploadedFile | undefined) {
    const { kind, error } = mediaOf(file);
    if (error) throw new AppError(422, 'VALIDATION_FAILED', error, { file: [error] });
    const before = await this.visible(this.prisma, accountId, competitionId, true);
    if (!(await this.voting()) || modeOf(before) !== 'voting') throw locked('old_competition');
    if (!before.submitted) throw new AppError(404, 'NOT_FOUND', 'You have not sent an entry in this competition yet: send it first.');
    if (!this.storage.configured) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'File storage is not configured on the server, so entries cannot be uploaded yet.');

    const blobId = await this.storage.uploadBlob(file!);
    let oldBlobs: bigint[] = [];
    try {
      await this.prisma.$transaction(async (tx) => {
        const [c] = await tx.$queryRaw<CompetitionRow[]>`
          SELECT ${await this.columns(accountId)} FROM tip_competitions c WHERE c.id = ${competitionId} FOR SHARE`;
        const [s] = await tx.$queryRaw<(SubmissionRow & { votes: number })[]>`
          SELECT s.id, s.upload_count AS "uploadCount", (SELECT COUNT(*)::int FROM tip_votes v WHERE v.tip_submission_id = s.id) AS votes
          FROM tip_submissions s WHERE s.tip_competition_id = ${competitionId} AND s.account_id = ${accountId} FOR UPDATE`;
        if (!c || !s) throw new AppError(404, 'NOT_FOUND', 'TIP competition not found.');
        const reason = replaceBlockedReason(c, s);
        if (reason) throw locked(reason);
        oldBlobs = (await tx.$queryRaw<{ blob_id: bigint }[]>`
          DELETE FROM active_storage_attachments WHERE record_type = ${SUBMISSION_CLASS} AND record_id = ${s.id} AND name IN ('image', 'video')
          RETURNING blob_id`).map((r) => r.blob_id);
        await this.storage.attachBlob(tx, SUBMISSION_CLASS, s.id, kind!, blobId);
        await tx.$executeRaw`
          UPDATE tip_submissions SET upload_count = upload_count + 1, replaced_at = ${NOW},
            description = COALESCE(${body.description ?? null}, description), updated_at = ${NOW}
          WHERE id = ${s.id}`;
      });
    } catch (e) {
      await this.storage.discardBlob(blobId).catch(() => undefined);
      throw e;
    }
    for (const old of oldBlobs) await this.storage.discardBlob(old).catch(() => undefined);
  }

  /**
   * Other students' entries. Old competitions: newest first, once the user has sent theirs or submissions are over.
   * Voting competitions: every entry but the user's own, in an order of its own for each user (stable, so the first
   * entries are not always the same ones), with `votedByMe`; visible as old ones, and to everyone from voting on.
   * Vote counts only in the results. The author's details are included (the app does not show them while voting).
   */
  async others(accountId: bigint, competitionId: bigint, query: z.output<typeof pageQuery>) {
    const c = await this.visible(this.prisma, accountId, competitionId);
    const now = new Date();
    const voting = modeOf(c) === 'voting';
    const phase = phaseOf(c, now);
    const open = othersVisible(tipStateOf(c, now), c.submitted) || (voting && ['voting', 'counting', 'results'].includes(phase));
    if (!open) {
      throw new AppError(403, 'TIP_ENTRIES_HIDDEN', 'Send your entry first: the other entries are shown after you submit, or when submissions end.');
    }
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT COUNT(*)::int AS total FROM tip_submissions WHERE tip_competition_id = ${competitionId} AND account_id <> ${accountId}`;
    const order = voting
      ? Prisma.sql`ORDER BY md5(${String(accountId)} || ':' || id::text), id`
      : Prisma.sql`ORDER BY COALESCE(submitted_at, created_at) DESC, id DESC`;
    const rows = await this.prisma.$queryRaw<SubmissionRow[]>`
      SELECT id, account_id AS "accountId", description, submitted_at AS "submittedAt", created_at AS "createdAt"
      FROM tip_submissions WHERE tip_competition_id = ${competitionId} AND account_id <> ${accountId}
      ${order}
      LIMIT ${query.perPage} OFFSET ${(query.page - 1) * query.perPage}`;
    const [authors, files] = await Promise.all([this.authors(rows.map((r) => r.accountId)), this.mediaOf(rows.map((r) => r.id))]);
    const voted = voting ? await this.votedIds(this.prisma, competitionId, accountId) : new Set<string>();
    return {
      submissions: rows.map((r) => ({
        id: Number(r.id),
        ...(authors.get(r.accountId.toString()) ?? { userName: null, favoriteColor: null }),
        description: r.description ?? '',
        media: files.get(r.id.toString()) ?? null,
        submittedAt: (r.submittedAt ?? r.createdAt).toISOString(),
        votedByMe: voted.has(r.id.toString()),
      })),
      page: query.page,
      perPage: query.perPage,
      total,
    };
  }

  /**
   * The user's votes in a voting competition: exactly 3 entries (or every other entry when there are fewer), never
   * their own, only while voting is open. They replace the user's earlier ones, so they can be changed until voting
   * ends. The same set sent twice is answered the same way. Every registered user can vote (no entry needed).
   */
  async vote(accountId: bigint, competitionId: bigint, body: z.output<typeof votesSchema>) {
    if (!(await this.voting())) throw new AppError(409, 'VOTING_NOT_OPEN', 'Voting is not open for this competition.');
    await this.prisma.$transaction(async (tx) => {
      const [c] = await tx.$queryRaw<CompetitionRow[]>`
        SELECT ${await this.columns(accountId)} FROM tip_competitions c WHERE c.id = ${competitionId} FOR SHARE`;
      if (!c || tipStateOf(c) === 'hidden') throw new AppError(404, 'NOT_FOUND', 'TIP competition not found.');
      if (modeOf(c) !== 'voting' || phaseOf(c) !== 'voting') throw new AppError(409, 'VOTING_NOT_OPEN', votingClosedMessage(c));
      // One vote change at a time per user and competition (two taps or two devices).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tip-votes:${competitionId}:${accountId}`}))`;
      const eligible = new Set(
        (await tx.$queryRaw<{ id: bigint }[]>`
          SELECT id FROM tip_submissions WHERE tip_competition_id = ${competitionId} AND account_id <> ${accountId}`).map((r) => Number(r.id)),
      );
      const { ids, error } = checkVoteSet(body.submissionIds, eligible, votesRequired(eligible.size));
      if (error) throw new AppError(422, 'VALIDATION_FAILED', error, { submissionIds: [error] });
      await tx.$executeRaw`DELETE FROM tip_votes WHERE tip_competition_id = ${competitionId} AND account_id = ${accountId}`;
      await tx.$executeRaw`
        INSERT INTO tip_votes (tip_competition_id, tip_submission_id, account_id, created_at)
        SELECT ${competitionId}, x, ${accountId}, ${NOW} FROM unnest(${ids.map((i) => BigInt(i))}::bigint[]) AS x`;
    });
    const c = await this.visible(this.prisma, accountId, competitionId);
    return this.myVotes(c, accountId, phaseOf(c));
  }

  /**
   * The results, once an admin finalized the rewards (before that, nothing is ranked publicly). Old competitions: the
   * rewarded entries by the admin's rank. Voting competitions: every entry ranked by votes (equal votes: the earlier
   * entry first), each with its votes and its prize if it got one; the admin's prizes are shown as given.
   */
  async results(accountId: bigint, competitionId: bigint) {
    const c = await this.visible(this.prisma, accountId, competitionId);
    const state = tipStateOf(c);
    const base = { competitionId: Number(c.id), state: state as Exclude<TipState, 'hidden'>, mode: modeOf(c), phase: phaseOf(c), participants: c.participants };
    if (state !== 'results') return { ...base, final: false, winners: [], ranking: [], me: null };
    const rewards = await this.rewardsOf(this.prisma, competitionId);
    const ranking = modeOf(c) === 'voting' ? await this.ranking(competitionId) : [];
    const subIds = [...new Set([...rewards.map((r) => r.tipSubmissionId), ...ranking.slice(0, RESULTS_LIMIT).map((r) => r.id)].map(String))].map((x) => BigInt(x));
    const subs = subIds.length
      ? await this.prisma.$queryRaw<SubmissionRow[]>`
          SELECT id, account_id AS "accountId", description, submitted_at AS "submittedAt", created_at AS "createdAt"
          FROM tip_submissions WHERE id IN (${Prisma.join(subIds)})`
      : [];
    const subById = new Map(subs.map((s) => [s.id.toString(), s]));
    const [authors, files, giftImages] = await Promise.all([
      this.authors(subs.map((s) => s.accountId)),
      this.mediaOf(subIds),
      this.giftImages(rewards.map((r) => r.id)),
    ]);
    const rewardBySub = new Map(rewards.map((r) => [r.tipSubmissionId.toString(), r]));
    const placeBySub = new Map(ranking.map((r) => [r.id.toString(), r]));
    const entry = (subId: bigint) => ({ description: subById.get(subId.toString())?.description ?? '', media: files.get(subId.toString()) ?? null });
    const authorOf = (subId: bigint) => authors.get(subById.get(subId.toString())?.accountId.toString() ?? '') ?? { userName: null, favoriteColor: null };
    return {
      ...base,
      final: true,
      winners: rewards.slice(0, RESULTS_LIMIT).map((r, i) => ({
        rank: r.rank ?? i + 1,
        ...authorOf(r.tipSubmissionId),
        isMe: r.accountId === accountId,
        prize: prizeOf(r, giftImages.get(r.id.toString()) ?? null),
        votes: placeBySub.get(r.tipSubmissionId.toString())?.votes ?? null,
        place: placeBySub.get(r.tipSubmissionId.toString())?.place ?? null,
        submission: entry(r.tipSubmissionId),
      })),
      ranking: ranking.slice(0, RESULTS_LIMIT).map((r) => {
        const reward = rewardBySub.get(r.id.toString());
        return {
          place: r.place,
          votes: r.votes,
          ...authorOf(r.id),
          isMe: r.accountId === accountId,
          prize: reward ? prizeOf(reward, giftImages.get(reward.id.toString()) ?? null) : null,
          submission: entry(r.id),
        };
      }),
      me: c.submitted ? await this.myResult(accountId, c) : null,
    };
  }

  /** The address for a gift: only once results are final, only a gift still waiting (Rails claim! sets it approved). */
  async claim(accountId: bigint, competitionId: bigint, body: z.output<typeof claimSchema>) {
    const c = await this.prisma.$transaction(async (tx) => {
      const comp = await this.visible(tx, accountId, competitionId);
      const [reward] = await tx.$queryRaw<RewardRow[]>`
        SELECT id, account_id AS "accountId", tip_submission_id AS "tipSubmissionId", prize_type AS "prizeType", reward_gift_name AS "rewardGiftName",
               xp_amount AS "xpAmount", rank, status, tracking_number AS "trackingNumber", NULL::timestamp AS "openedAt"
        FROM tip_competition_reward_allocations WHERE tip_competition_id = ${competitionId} AND account_id = ${accountId} FOR UPDATE`;
      if (!reward) throw new AppError(404, 'NOT_FOUND', 'You have no reward in this competition.');
      if (tipStateOf(comp) !== 'results') throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'The results are not final yet: the reward can be claimed once they are published.');
      if (Number(reward.prizeType) !== PRIZE_GIFT) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'XP rewards are claimed in Competition Prizes (POST /me/competition-prizes/{prizeId}/claim), not here.');
      if (Number(reward.status) !== 0) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This gift was already claimed.');
      // The same claim as Competition Prizes (PrizeClaimService).
      await this.claims.saveAddress(tx, 'tip', reward.id, body);
      return comp;
    });
    return this.myResult(accountId, c);
  }

  /** Opens the prize (the app's prize chest): once results are final; the first time is kept. Needs change 022. */
  async open(accountId: bigint, competitionId: bigint) {
    const c = await this.visible(this.prisma, accountId, competitionId);
    if (!(await this.voting())) throw new AppError(503, 'NEEDS_DB_CHANGE', 'Opening prizes needs database change 022.');
    if (tipStateOf(c) !== 'results') throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'The results are not final yet.');
    const n = await this.prisma.$executeRaw`
      UPDATE tip_competition_reward_allocations SET opened_at = COALESCE(opened_at, ${NOW}), updated_at = ${NOW}
      WHERE tip_competition_id = ${competitionId} AND account_id = ${accountId}`;
    if (!n) throw new AppError(404, 'NOT_FOUND', 'You have no reward in this competition.');
    return this.myResult(accountId, c);
  }

  // ------------------------------------------------------------------ helpers

  private summary(c: CompetitionRow, now: Date) {
    const state = tipStateOf(c, now) as Exclude<TipState, 'hidden'>;
    const mode = modeOf(c);
    const phase = phaseOf(c, now);
    const ends = phaseEndsAt(c, phase);
    return {
      id: Number(c.id),
      title: c.title,
      description: c.description,
      contentType: CONTENT_TYPES[Number(c.contentType)] ?? 'text',
      state,
      mode,
      phase,
      startsAt: c.startDate.toISOString(),
      endsAt: c.endDate.toISOString(),
      votingStartsAt: c.votingStartDate?.toISOString() ?? null,
      votingEndsAt: c.votingEndDate?.toISOString() ?? null,
      remainingSeconds: remainingSeconds(c, now),
      phaseEndsAt: ends?.toISOString() ?? null,
      phaseRemainingSeconds: ends ? Math.max(0, Math.floor((ends.getTime() - now.getTime()) / 1000)) : 0,
      participants: c.participants,
      submitted: c.submitted,
      canSubmit: state === 'live' && !c.submitted,
      canVote: mode === 'voting' && phase === 'voting',
      myVotesCount: Number(c.myVotes ?? 0),
    };
  }

  /** A competition the student may see (404 otherwise: drafts, scheduled ones, unknown ids). */
  private async visible(db: Db, accountId: bigint, competitionId: bigint, forSubmit = false): Promise<CompetitionRow> {
    const [c] = await db.$queryRaw<CompetitionRow[]>`SELECT ${await this.columns(accountId)} FROM tip_competitions c WHERE c.id = ${competitionId}`;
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

  /** First name, last name, city and school, as the arenas (PROFILE_REQUIRED with what is missing). */
  private async assertProfile(accountId: bigint) {
    const [p] = await this.prisma.$queryRaw<{ first: boolean; last: boolean; city: boolean; school: boolean }[]>`
      SELECT COALESCE(NULLIF(btrim(p.first_name), ''), NULLIF(btrim(a.first_name), '')) IS NOT NULL AS first,
             COALESCE(NULLIF(btrim(p.last_name), ''), NULLIF(btrim(a.last_name), '')) IS NOT NULL AS last,
             (p.city_id IS NOT NULL OR NULLIF(btrim(p.city), '') IS NOT NULL) AS city,
             (p.school_id IS NOT NULL OR NULLIF(btrim(p.school), '') IS NOT NULL) AS school
      FROM accounts a
      LEFT JOIN LATERAL (SELECT first_name, last_name, city_id, city, school_id, school FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${accountId}`;
    const missing = p ? (['firstName', 'lastName', 'city', 'school'] as const).filter((f, i) => ![p.first, p.last, p.city, p.school][i]) : [];
    if (missing.length) {
      throw new AppError(403, 'PROFILE_REQUIRED', `Complete your profile to send an entry: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing.`, {
        missing: [...missing],
      });
    }
  }

  private async mySubmission(c: CompetitionRow, accountId: bigint, now: Date) {
    const v = await this.voting();
    const [s] = await this.prisma.$queryRaw<(SubmissionRow & { votes: number })[]>`
      SELECT s.id, s.account_id AS "accountId", s.description, s.submitted_at AS "submittedAt", s.created_at AS "createdAt",
             ${v ? Prisma.sql`s.upload_count` : Prisma.sql`1`}::int AS "uploadCount",
             ${v ? Prisma.sql`(SELECT COUNT(*)::int FROM tip_votes tv WHERE tv.tip_submission_id = s.id)` : Prisma.sql`0`} AS votes
      FROM tip_submissions s WHERE s.tip_competition_id = ${c.id} AND s.account_id = ${accountId}`;
    if (!s) return null;
    const files = await this.mediaOf([s.id]);
    const voting = modeOf(c) === 'voting';
    const blocked = replaceBlockedReason(c, s, now);
    return {
      id: Number(s.id),
      description: s.description ?? '',
      media: files.get(s.id.toString()) ?? null,
      submittedAt: (s.submittedAt ?? s.createdAt).toISOString(),
      uploads: voting ? s.uploadCount : 1,
      uploadsLeft: voting ? Math.max(0, MAX_UPLOADS - s.uploadCount) : 0,
      canReplace: !blocked,
      replaceBlockedReason: blocked,
    };
  }

  private async votedIds(db: Db, competitionId: bigint, accountId: bigint) {
    const rows = await db.$queryRaw<{ id: bigint }[]>`
      SELECT tip_submission_id AS id FROM tip_votes WHERE tip_competition_id = ${competitionId} AND account_id = ${accountId}`;
    return new Set(rows.map((r) => r.id.toString()));
  }

  /** The user's votes in a voting competition, and how many they must pick. */
  private async myVotes(c: CompetitionRow, accountId: bigint, phase: TipPhase) {
    const ids = (await this.voting()) ? [...(await this.votedIds(this.prisma, c.id, accountId))].map(Number) : [];
    const [{ others }] = await this.prisma.$queryRaw<{ others: number }[]>`
      SELECT COUNT(*)::int AS others FROM tip_submissions WHERE tip_competition_id = ${c.id} AND account_id <> ${accountId}`;
    return {
      submissionIds: ids.sort((a, b) => a - b),
      required: votesRequired(others),
      canVote: phase === 'voting' && others > 0,
      votingStartsAt: c.votingStartDate?.toISOString() ?? null,
      votingEndsAt: c.votingEndDate?.toISOString() ?? null,
    };
  }

  /** Every entry of a voting competition ranked by votes (equal votes: the earlier entry first). */
  private async ranking(competitionId: bigint) {
    const rows = await this.prisma.$queryRaw<{ id: bigint; accountId: bigint; votes: number; submittedAt: Date }[]>`
      SELECT s.id, s.account_id AS "accountId", COALESCE(s.submitted_at, s.created_at) AS "submittedAt",
             (SELECT COUNT(*)::int FROM tip_votes v WHERE v.tip_submission_id = s.id) AS votes
      FROM tip_submissions s WHERE s.tip_competition_id = ${competitionId}`;
    return rankByVotes(rows);
  }

  private async rewardsOf(db: Db, competitionId: bigint): Promise<RewardRow[]> {
    const v = await this.voting();
    return db.$queryRaw<RewardRow[]>`
      SELECT id, account_id AS "accountId", tip_submission_id AS "tipSubmissionId", prize_type AS "prizeType", reward_gift_name AS "rewardGiftName",
             xp_amount AS "xpAmount", rank, status, tracking_number AS "trackingNumber", ${v ? Prisma.sql`opened_at` : Prisma.sql`NULL::timestamp`} AS "openedAt"
      FROM tip_competition_reward_allocations WHERE tip_competition_id = ${competitionId}
      ORDER BY rank ASC NULLS LAST, id ASC`;
  }

  private async myResult(accountId: bigint, c: CompetitionRow) {
    const voting = modeOf(c) === 'voting';
    let place: { place: number; votes: number } | null = null;
    if (voting && c.submitted) {
      const mine = (await this.ranking(c.id)).find((r) => r.accountId === accountId);
      place = mine ? { place: mine.place, votes: mine.votes } : null;
    }
    const r = (await this.rewardsOf(this.prisma, c.id)).find((x) => x.accountId === accountId);
    const votes = { place: place?.place ?? null, votes: place?.votes ?? null };
    if (!r) return { rewarded: false, rank: null, prizeId: null, ...votes, prize: null, rewardStatus: null, canClaim: false, trackingNumber: null, opened: false, parentConsent: null };
    const images = await this.giftImages([r.id]);
    const status = REWARD_STATUS[Number(r.status)] ?? 'pending';
    const gift = Number(r.prizeType) === PRIZE_GIFT;
    return {
      rewarded: true,
      rank: r.rank,
      prizeId: formatPrizeId('tip', r.id),
      ...votes,
      prize: prizeOf(r, images.get(r.id.toString()) ?? null),
      rewardStatus: status,
      // Gift: the address. XP (pending only with COMPETITION_XP_CLAIM): Competition Prizes credits it (db change 026).
      canClaim: status === 'pending' && (gift || ((await this.claims.competitionClaimReady()) && validXp(r.xpAmount))),
      trackingNumber: r.trackingNumber,
      opened: !!r.openedAt,
      parentConsent: gift ? await this.consent.statusOf(this.prisma, accountId) : null,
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

function votingClosedMessage(c: CompetitionTimes) {
  if (modeOf(c) !== 'voting') return 'This competition has no vote: an admin chooses its winners.';
  const phase = phaseOf(c);
  if (phase === 'submission' || phase === 'waiting') return 'Voting has not started yet.';
  return 'Voting has ended for this competition.';
}

const alreadySubmitted = () => new AppError(409, 'ALREADY_SUBMITTED', 'You have already sent your entry for this competition.');
const notOpen = (reason: 'not_started' | 'ended' | 'closed') =>
  new AppError(
    409,
    'TIP_COMPETITION_NOT_OPEN',
    reason === 'not_started' ? 'This competition has not started yet.' : reason === 'closed' ? 'This competition was ended: entries are no longer accepted.' : 'Submissions for this competition have ended.',
    { reason: [reason] },
  );
const locked = (reason: 'old_competition' | 'not_open' | 'no_uploads_left' | 'has_votes') =>
  new AppError(
    409,
    'SUBMISSION_LOCKED',
    reason === 'old_competition'
      ? 'Entries of this competition cannot be replaced.'
      : reason === 'not_open'
        ? 'Submissions have ended: the entry can no longer be replaced.'
        : reason === 'has_votes'
          ? 'Your entry already has votes: it can no longer be replaced.'
          : `You have used all ${MAX_UPLOADS} uploads for this entry.`,
    { reason: [reason] },
  );
