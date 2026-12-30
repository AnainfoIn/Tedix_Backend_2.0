import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { baseError, throwIfErrors } from '../../common/validation-error';
import { ConsentStatus, consentStatusOf, shipBlockedByConsent } from '../../app-api/parent-consent/parent-consent.rules';
import { rankByVotes } from '../../app-api/tip-competitions/tip-competitions.rules';
import { REWARD_XP_KEYS, XpService } from '../../app-api/xp/xp.service';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { placeText } from '../../notifications/notification-types';
import { NewNotification, NotificationsService } from '../../notifications/notifications.service';
import { deliveredMessage, shippedMessage, wonEmail, wonOf } from '../../notifications/prize-messages';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import {
  COMPETITION, CompetitionState, PRIZE, REWARD, claimStepBlockedReason, closeBlockedReason, editBlockedReason, finalizeBlockedReason, isVotingCompetition, parsePrize,
  reorder, rewardLockedReason, stageOf,
} from './tip-rewards.rules';
import { competitionXpPending } from '../../app-api/prizes/prize-claims.service';

const SUBMISSION_CLASS = 'BxBlockEducationalGamification::TipSubmission';
const REWARD_CLASS = 'BxBlockEducationalGamification::TipCompetitionRewardAllocation';
const GIFT_CLASS = 'BxBlockEducationalGamification::RewardGift';

type Tx = Prisma.TransactionClient;
interface CompetitionRow extends CompetitionState {
  id: bigint;
  title: string;
  startDate: Date;
}
interface RewardRow {
  id: bigint;
  tipSubmissionId: bigint;
  accountId: bigint;
  prizeType: number;
  rewardGiftId: bigint | null;
  rewardGiftName: string | null;
  xpAmount: number | null;
  rank: number | null;
  status: number;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  country: string | null;
  postalCode: string | null;
  trackingNumber: string | null;
  claimedAt: Date | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
}

const REWARD_COLUMNS = `id, tip_submission_id AS "tipSubmissionId", account_id AS "accountId", prize_type AS "prizeType",
  reward_gift_id AS "rewardGiftId", reward_gift_name AS "rewardGiftName", xp_amount AS "xpAmount", rank, status,
  full_name AS "fullName", email, phone, address_line1 AS "addressLine1", address_line2 AS "addressLine2", city, country,
  postal_code AS "postalCode", tracking_number AS "trackingNumber", claimed_at AS "claimedAt", shipped_at AS "shippedAt",
  delivered_at AS "deliveredAt"`;

/**
 * The TIP competition reward flow in one place: review submissions, assign / change / remove / reorder
 * rewards, finalize (credits XP), then ship and deliver claimed gifts. Each write locks the competition
 * row first, so double clicks and two admins at once cannot assign twice, finalize twice or break ranks.
 * Voting competitions (db change 022): the same flow once voting ends, the entries ranked by votes (equal votes: the
 * earlier entry first; the suggested order of the prizes); a gift, of any competition, is shipped only after a parent's consent.
 */
@Injectable()
export class TipRewardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly xp: XpService,
    private readonly notifications: NotificationsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ------------------------------------------------------------------ read

  async overview(competitionId: bigint) {
    // One past its end is closed now (Rails' auto-close job does it every few minutes): rewards can be assigned at once.
    if (stageOf(await this.competition(this.prisma, competitionId)) === 'ended') await this.prisma.$transaction((tx) => this.lockCompetition(tx, competitionId));
    const competition = await this.competition(this.prisma, competitionId);
    const v = await hasDbChange(this.prisma, 'tipVoting');
    const submissions = await this.prisma.$queryRawUnsafe<
      Array<{ id: bigint; accountId: bigint; email: string | null; userName: string | null; description: string | null; submittedAt: Date | null; createdAt: Date; uploads: number; votes: number }>
    >(
      `SELECT s.id, s.account_id AS "accountId", a.email, p.user_name AS "userName", s.description, s.submitted_at AS "submittedAt", s.created_at AS "createdAt",
              ${v ? 's.upload_count' : '1'}::int AS uploads,
              ${v ? '(SELECT COUNT(*)::int FROM tip_votes tv WHERE tv.tip_submission_id = s.id)' : '0'} AS votes
         FROM tip_submissions s
         LEFT JOIN accounts a ON a.id = s.account_id
         LEFT JOIN bx_block_profile_profiles p ON p.account_id = s.account_id
        WHERE s.tip_competition_id = $1
        ORDER BY s.submitted_at ASC NULLS LAST, s.id ASC`,
      competitionId,
    );
    const rewards = await this.rewards(this.prisma, competitionId);
    const media = await this.storage
      .filesForMany(SUBMISSION_CLASS, submissions.map((s) => s.id), ['image', 'video'])
      .catch(() => new Map<string, Record<string, unknown>>());
    const giftImages = await this.storage
      .filesForMany(REWARD_CLASS, rewards.map((r) => r.id), ['reward_gift_image'])
      .catch(() => new Map<string, Record<string, unknown>>());
    const rewardBySubmission = new Map(rewards.map((r) => [r.tipSubmissionId.toString(), r]));
    const stage = stageOf(competition);
    const editReason = editBlockedReason(competition);
    const voting = isVotingCompetition(competition);
    // The ranking by votes: the order the entries are shown in (and prizes suggested) once submissions are over. Votes
    // are shown to the admin from voting on (students see them only in the results).
    const places = new Map(
      rankByVotes(submissions.map((s) => ({ id: s.id, votes: s.votes, submittedAt: s.submittedAt ?? s.createdAt }))).map((r) => [r.id.toString(), r.place]),
    );
    const consents = await this.consents(rewards.filter((r) => r.prizeType === PRIZE.gift).map((r) => r.accountId));

    const rewardOut = (r: RewardRow) => ({
      id: Number(r.id),
      submissionId: Number(r.tipSubmissionId),
      rank: r.rank,
      prizeType: r.prizeType === PRIZE.gift ? 'gift' : 'xp',
      rewardGiftId: r.rewardGiftId == null ? null : Number(r.rewardGiftId),
      rewardGiftName: r.rewardGiftName,
      rewardGiftImage: giftImages.get(r.id.toString())?.reward_gift_image ?? null,
      xpAmount: r.xpAmount,
      status: statusName(r.status),
      lockedReason: editReason ?? rewardLockedReason(r.status),
      claim: r.prizeType === PRIZE.gift
        ? {
          fullName: r.fullName, email: r.email, phone: r.phone, addressLine1: r.addressLine1, addressLine2: r.addressLine2,
          city: r.city, country: r.country, postalCode: r.postalCode, trackingNumber: r.trackingNumber,
          claimedAt: r.claimedAt, shippedAt: r.shippedAt, deliveredAt: r.deliveredAt,
          parentConsent: v ? consents.get(r.accountId.toString()) ?? 'not_requested' : null,
          shipBlockedReason: claimStepBlockedReason('ship', r, stage === 'finalized') ?? (v ? shipBlockedByConsent(consents.get(r.accountId.toString()) ?? 'not_requested') : null),
          deliverBlockedReason: claimStepBlockedReason('deliver', r, stage === 'finalized'),
        }
        : null,
    });

    const ordered = voting && !['scheduled_or_open', 'draft'].includes(stage)
      ? [...submissions].sort((a, b) => places.get(a.id.toString())! - places.get(b.id.toString())!)
      : submissions;
    const subOut = ordered.map((s) => {
      const files = media.get(s.id.toString()) ?? {};
      const reward = rewardBySubmission.get(s.id.toString());
      return {
        id: Number(s.id),
        accountId: Number(s.accountId),
        email: s.email,
        userName: s.userName,
        description: s.description,
        submittedAt: s.submittedAt,
        image: files.image ?? null,
        video: files.video ?? null,
        rewardId: reward ? Number(reward.id) : null,
        uploads: s.uploads,
        votes: voting ? s.votes : null,
        place: voting ? places.get(s.id.toString()) ?? null : null,
      };
    });
    const voters = voting && v
      ? Number((await this.prisma.$queryRawUnsafe<Array<{ n: number }>>('SELECT COUNT(DISTINCT account_id)::int AS n FROM tip_votes WHERE tip_competition_id = $1', competitionId))[0]?.n ?? 0)
      : 0;
    const xpTotal = rewards.filter((r) => r.prizeType === PRIZE.xp && r.status === REWARD.pending).reduce((sum, r) => sum + (r.xpAmount ?? 0), 0);
    return {
      data: {
        competition: {
          id: Number(competition.id),
          title: competition.title,
          status: Number(competition.status),
          startDate: competition.startDate,
          endDate: competition.endDate,
          rewardsFinalized: !!competition.rewardsFinalized,
          mode: voting ? 'voting' : 'review',
          votingStartDate: competition.votingStartDate ?? null,
          votingEndDate: competition.votingEndDate ?? null,
          votingAvailable: v,
          stage,
          editBlockedReason: editReason,
          finalizeBlockedReason: finalizeBlockedReason(competition),
          closeBlockedReason: closeBlockedReason(competition),
        },
        submissions: subOut,
        rewards: rewards.map(rewardOut),
        summary: {
          submissions: submissions.length,
          rewarded: rewards.length,
          unrewarded: submissions.length - rewards.length,
          gifts: rewards.filter((r) => r.prizeType === PRIZE.gift).length,
          xpRewards: rewards.filter((r) => r.prizeType === PRIZE.xp).length,
          xpToCredit: xpTotal,
          votes: submissions.reduce((sum, s) => sum + s.votes, 0),
          voters,
          giftsWaitingForParent: v ? rewards.filter((r) => r.prizeType === PRIZE.gift && consents.get(r.accountId.toString()) !== 'accepted').length : 0,
        },
      },
    };
  }

  // ------------------------------------------------------------------ write

  /** Assigns a reward to a submission, at the bottom of the ranked list (Rails acts_as_list). */
  async assign(competitionId: bigint, body: Record<string, unknown>) {
    const { prize, errors } = parsePrize(body);
    const submissionId = Number(body.submissionId);
    if (!Number.isInteger(submissionId) || submissionId <= 0) errors.submissionId = ['Choose a submission'];
    throwIfErrors(errors);
    const created = await this.prisma.$transaction(async (tx) => {
      const competition = await this.lockCompetition(tx, competitionId);
      const reason = editBlockedReason(competition);
      if (reason) baseError(reason);
      const [submission] = await tx.$queryRawUnsafe<Array<{ id: bigint; accountId: bigint }>>(
        'SELECT id, account_id AS "accountId" FROM tip_submissions WHERE id = $1 AND tip_competition_id = $2',
        BigInt(submissionId),
        competitionId,
      );
      if (!submission) baseError('This submission does not belong to the competition.');
      const [existing] = await tx.$queryRawUnsafe<unknown[]>('SELECT 1 FROM tip_competition_reward_allocations WHERE tip_submission_id = $1', submission.id);
      if (existing) throw new ConflictException({ statusCode: 409, message: 'This submission already has a reward.' });
      const giftName = await this.giftName(tx, prize!);
      const [{ next }] = await tx.$queryRawUnsafe<Array<{ next: number }>>(
        'SELECT COALESCE(MAX(rank), 0)::int + 1 AS next FROM tip_competition_reward_allocations WHERE tip_competition_id = $1',
        competitionId,
      );
      const [row] = await tx.$queryRawUnsafe<Array<{ id: bigint }>>(
        `INSERT INTO tip_competition_reward_allocations
           (tip_competition_id, tip_submission_id, account_id, prize_type, reward_gift_id, reward_gift_name, xp_amount, rank, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${REWARD.pending}, now(), now()) RETURNING id`,
        competitionId, submission.id, submission.accountId, prize!.prizeType, prize!.rewardGiftId, giftName, prize!.xpAmount, next,
      );
      return row;
    });
    await this.snapshotGiftImage(created.id, prize!.rewardGiftId);
    return this.overview(competitionId);
  }

  /** Changes the prize of a Pending reward. */
  async change(competitionId: bigint, rewardId: bigint, body: Record<string, unknown>) {
    const { prize, errors } = parsePrize(body);
    throwIfErrors(errors);
    const before = await this.prisma.$transaction(async (tx) => {
      const reward = await this.editableReward(tx, competitionId, rewardId);
      const giftName = await this.giftName(tx, prize!);
      await tx.$executeRawUnsafe(
        `UPDATE tip_competition_reward_allocations
            SET prize_type = $1, reward_gift_id = $2, reward_gift_name = $3, xp_amount = $4, updated_at = now()
          WHERE id = $5`,
        prize!.prizeType, prize!.rewardGiftId, giftName, prize!.xpAmount, reward.id,
      );
      return reward;
    });
    if (prize!.rewardGiftId !== before.rewardGiftId) await this.snapshotGiftImage(before.id, prize!.rewardGiftId);
    return this.overview(competitionId);
  }

  /** Removes a Pending reward; the submission goes back to review and the ranks close the gap. */
  async remove(competitionId: bigint, rewardId: bigint) {
    const removed = await this.prisma.$transaction(async (tx) => {
      const reward = await this.editableReward(tx, competitionId, rewardId);
      await tx.$executeRawUnsafe('DELETE FROM tip_competition_reward_allocations WHERE id = $1', reward.id);
      await this.renumber(tx, competitionId, null);
      return reward;
    });
    await this.storage.purge(REWARD_CLASS, removed.id, 'reward_gift_image').catch(() => undefined);
    return this.overview(competitionId);
  }

  /** Moves a reward to a rank (Up / Down send rank ± 1) and renumbers the list 1, 2, 3... */
  async move(competitionId: bigint, rewardId: bigint, rank: unknown) {
    const target = Number(rank);
    if (!Number.isInteger(target) || target < 1) throwIfErrors({ rank: ['Rank must be a whole number from 1'] });
    await this.prisma.$transaction(async (tx) => {
      const competition = await this.lockCompetition(tx, competitionId);
      const reason = editBlockedReason(competition);
      if (reason) baseError(reason);
      const ids = (await this.rewards(tx, competitionId)).map((r) => r.id.toString());
      if (!ids.includes(rewardId.toString())) throw new NotFoundException('Reward not found in this competition');
      await this.renumber(tx, competitionId, reorder(ids, rewardId.toString(), target));
    });
    return this.overview(competitionId);
  }

  /**
   * Rails finalize_rewards: credits each Pending XP reward to the student's total XP (with an XP history row, never
   * multiplied), gifts stay Pending for the student's claim, and the competition's rewards are locked. Once db change
   * 026 is applied, XP rewards also stay Pending: the student claims them in the app (Competition Prizes), which credits
   * them then (`waitingForClaim`). `expectedRewards` is the number of
   * rewards the admin saw, so nothing is finalized on a list someone else has changed meanwhile.
   */
  async finalize(competitionId: bigint, expectedRewards: unknown) {
    const result = await this.prisma.$transaction(async (tx) => {
      const competition = await this.lockCompetition(tx, competitionId);
      const reason = finalizeBlockedReason(competition);
      if (reason) throw new ConflictException({ statusCode: 409, message: reason });
      const rewards = await this.rewards(tx, competitionId);
      if (expectedRewards !== undefined && Number(expectedRewards) !== rewards.length) {
        throw new ConflictException({ statusCode: 409, message: 'The rewards changed since this page was loaded. Review the updated list, then finalize again.' });
      }
      let credited = 0;
      let xp = 0;
      const xpPending = await competitionXpPending(this.prisma);
      const waitingForClaim = xpPending ? rewards.filter((r) => r.prizeType === PRIZE.xp && r.status === REWARD.pending && r.xpAmount).length : 0;
      for (const r of rewards) {
        if (xpPending) break;
        if (r.prizeType !== PRIZE.xp || r.status !== REWARD.pending || !r.xpAmount) continue;
        // As every XP credit: through XpService (history row, balance, Learning premium at 1000 XP).
        await this.xp.awardReward(tx, BigInt(r.accountId), REWARD_XP_KEYS.tipPrize, {
          amount: Number(r.xpAmount),
          source: { type: 'TipCompetitionRewardAllocation', id: BigInt(r.id) },
          metadata: { tip_competition_id: Number(competitionId) },
        });
        await tx.$executeRawUnsafe(`UPDATE tip_competition_reward_allocations SET status = ${REWARD.credited}, updated_at = now() WHERE id = $1`, r.id);
        credited += 1;
        xp += r.xpAmount;
      }
      await tx.$executeRawUnsafe('UPDATE tip_competitions SET rewards_finalized = true, updated_at = now() WHERE id = $1', competitionId);
      await this.tellResults(tx, competition, rewards);
      return { credited, xp, gifts: rewards.filter((r) => r.prizeType === PRIZE.gift).length, waitingForClaim };
    });
    const overview = await this.overview(competitionId);
    return { ...overview, result };
  }

  /** Everybody who sent an entry, once: the place (by votes, else the rank of the prize) and what was won. */
  private async tellResults(tx: Tx, competition: CompetitionRow, rewards: RewardRow[]) {
    if (!(await this.notifications.ready())) return;
    const voting = isVotingCompetition(competition);
    const entries = await tx.$queryRawUnsafe<Array<{ id: bigint; accountId: bigint; submittedAt: Date; votes: number }>>(
      `SELECT s.id, s.account_id AS "accountId", COALESCE(s.submitted_at, s.created_at) AS "submittedAt", ${voting ? '(SELECT COUNT(*)::int FROM tip_votes tv WHERE tv.tip_submission_id = s.id)' : '0'} AS votes
         FROM tip_submissions s WHERE s.tip_competition_id = $1 ORDER BY s.id`,
      competition.id,
    );
    const places = voting ? new Map(rankByVotes(entries).map((r) => [r.id.toString(), r.place])) : null;
    const seen = new Set<string>();
    const items: NewNotification[] = [];
    for (const e of entries) {
      if (seen.has(e.accountId.toString())) continue;
      seen.add(e.accountId.toString());
      const mine = rewards.filter((r) => r.accountId === e.accountId);
      const won = mine.length ? wonOf(mine.map((r) => ({ key: `tip-${Number(r.id)}` as const, gift: r.prizeType === PRIZE.gift ? (r.rewardGiftName ?? '') : null, xp: r.xpAmount }))) : undefined;
      const place = places?.get(e.id.toString()) ?? mine[0]?.rank ?? null;
      items.push({
        accountId: e.accountId, kind: 'tip_results', key: `tip_results:${competition.id}:${e.accountId}`, data: { tipId: Number(competition.id), tip: competition.title, place, ...won },
        email: wonEmail(won, place ? placeText(place, competition.title) : `You won a prize in ${competition.title}`, this.env.app.webUrl),
      });
    }
    await this.notifications.add(tx, items);
  }

  /**
   * End now: a live competition ends at once (closed; its end becomes now, so students see when it really ended).
   * Holding the competition row, it is decided either before or after a student's submission, never in between:
   * a submission saved first counts, one still uploading is refused. A competition already past its end is just closed.
   */
  async close(competitionId: bigint) {
    await this.prisma.$transaction(async (tx) => {
      const competition = await this.competition(tx, competitionId, true);
      const reason = closeBlockedReason(competition);
      if (reason) baseError(reason);
      const stage = stageOf(competition);
      if (stage === 'waiting' || stage === 'voting') {
        // Voting competitions after their submissions: End now ends the voting (not started yet: there is none).
        await tx.$executeRawUnsafe(
          `UPDATE tip_competitions SET status = ${COMPETITION.closed}, voting_start_date = LEAST(voting_start_date, (now() AT TIME ZONE 'UTC')),
             voting_end_date = LEAST(voting_end_date, (now() AT TIME ZONE 'UTC')), updated_at = now() WHERE id = $1`,
          competitionId,
        );
        return;
      }
      await tx.$executeRawUnsafe(
        `UPDATE tip_competitions SET status = ${COMPETITION.closed}, end_date = LEAST(end_date, (now() AT TIME ZONE 'UTC')), updated_at = now() WHERE id = $1`,
        competitionId,
      );
    });
    return this.overview(competitionId);
  }

  /** Claimed gift → Shipped (with an optional tracking number) or Shipped → Delivered. */
  async claimStep(competitionId: bigint, rewardId: bigint, step: 'ship' | 'deliver', body: Record<string, unknown>) {
    const tracking = typeof body.trackingNumber === 'string' ? body.trackingNumber.trim() : '';
    if (tracking.length > 100) throwIfErrors({ trackingNumber: ['At most 100 characters'] });
    await this.prisma.$transaction(async (tx) => {
      const competition = await this.lockCompetition(tx, competitionId);
      const reward = (await this.rewards(tx, competitionId)).find((r) => r.id === rewardId);
      if (!reward) throw new NotFoundException('Reward not found in this competition');
      const reason = claimStepBlockedReason(step, reward, !!competition.rewardsFinalized && Number(competition.status) === 2);
      if (reason) baseError(reason);
      // A physical prize is sent only after a parent agreed (since db change 022: before it, no parent can be asked).
      if (step === 'ship' && (await hasDbChange(this.prisma, 'tipVoting'))) {
        const consent = shipBlockedByConsent((await this.consents([reward.accountId], tx)).get(reward.accountId.toString()) ?? 'not_requested');
        if (consent) baseError(consent);
      }
      if (step === 'ship') {
        await tx.$executeRawUnsafe(
          `UPDATE tip_competition_reward_allocations SET status = ${REWARD.shipped}, tracking_number = $1, shipped_at = now(), updated_at = now() WHERE id = $2`,
          tracking || reward.trackingNumber || null,
          reward.id,
        );
        await this.notifications.add(tx, [shippedMessage({ key: `tip-${Number(reward.id)}`, accountId: reward.accountId, gift: reward.rewardGiftName, tracking: tracking || reward.trackingNumber || null, email: reward.email }, this.env.app.webUrl)]);
      } else {
        await tx.$executeRawUnsafe(`UPDATE tip_competition_reward_allocations SET status = ${REWARD.delivered}, delivered_at = now(), updated_at = now() WHERE id = $1`, reward.id);
        await this.notifications.add(tx, [deliveredMessage({ key: `tip-${Number(reward.id)}`, accountId: reward.accountId, gift: reward.rewardGiftName })]);
      }
    });
    return this.overview(competitionId);
  }

  // ------------------------------------------------------------------ helpers

  /** The parent consent of each student (not_requested before db change 022). */
  private async consents(accountIds: bigint[], db: Tx | PrismaService = this.prisma): Promise<Map<string, ConsentStatus>> {
    const out = new Map<string, ConsentStatus>();
    if (!accountIds.length || !(await hasDbChange(this.prisma, 'tipVoting'))) return out;
    const rows = await db.$queryRawUnsafe<Array<{ accountId: bigint; status: string; tokenExpiresAt: Date | null }>>(
      'SELECT account_id AS "accountId", status, token_expires_at AS "tokenExpiresAt" FROM parent_consents WHERE account_id = ANY($1::bigint[])',
      [...new Set(accountIds.map(String))],
    );
    for (const r of rows) out.set(r.accountId.toString(), consentStatusOf(r));
    return out;
  }

  private async competition(db: Tx | PrismaService, id: bigint, lock = false): Promise<CompetitionRow> {
    const v = await hasDbChange(this.prisma, 'tipVoting');
    const [row] = await db.$queryRawUnsafe<CompetitionRow[]>(
      `SELECT id, title, status, start_date AS "startDate", end_date AS "endDate", rewards_finalized AS "rewardsFinalized",
              ${v ? 'voting_start_date AS "votingStartDate", voting_end_date AS "votingEndDate"' : 'NULL::timestamp AS "votingStartDate", NULL::timestamp AS "votingEndDate"'}
         FROM tip_competitions WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
      id,
    );
    if (!row) throw new NotFoundException('TIP competition not found');
    return row;
  }

  /** The competition, locked; one past its end that is still published is closed first (as Rails' auto-close job). */
  private async lockCompetition(tx: Tx, id: bigint) {
    const competition = await this.competition(tx, id, true);
    if (stageOf(competition) === 'ended') {
      await tx.$executeRawUnsafe(`UPDATE tip_competitions SET status = ${COMPETITION.closed}, updated_at = now() WHERE id = $1`, id);
      competition.status = COMPETITION.closed;
    }
    return competition;
  }

  private rewards(db: Tx | PrismaService, competitionId: bigint) {
    return db.$queryRawUnsafe<RewardRow[]>(
      `SELECT ${REWARD_COLUMNS} FROM tip_competition_reward_allocations WHERE tip_competition_id = $1 ORDER BY rank ASC NULLS LAST, id ASC`,
      competitionId,
    );
  }

  /** The reward, after checking the competition allows changes and the reward is still Pending. */
  private async editableReward(tx: Tx, competitionId: bigint, rewardId: bigint): Promise<RewardRow> {
    const competition = await this.lockCompetition(tx, competitionId);
    const reason = editBlockedReason(competition);
    if (reason) baseError(reason);
    const reward = (await this.rewards(tx, competitionId)).find((r) => r.id === rewardId);
    if (!reward) throw new NotFoundException('Reward not found in this competition');
    const locked = rewardLockedReason(reward.status);
    if (locked) baseError(locked);
    return reward;
  }

  private async giftName(tx: Tx, prize: { prizeType: number; rewardGiftId: bigint | null }) {
    if (prize.prizeType !== PRIZE.gift) return null;
    const [gift] = await tx.$queryRawUnsafe<Array<{ name: string }>>('SELECT name FROM reward_gifts WHERE id = $1', prize.rewardGiftId);
    if (!gift) throwIfErrors({ rewardGiftId: ['This reward gift no longer exists'] });
    return gift.name;
  }

  /**
   * Rails keeps a copy of the gift's image on the reward, so later gift edits do not change past rewards.
   * Here the reward gets its own attachment to the gift's stored file: a stored file is only deleted when
   * no attachment uses it any more (StorageService.detach, and Rails), so the reward keeps its image.
   * The reward's previous image is released the same way (a file only it used is deleted).
   */
  private async snapshotGiftImage(rewardId: bigint, giftId: bigint | null) {
    await this.storage.purge(REWARD_CLASS, rewardId, 'reward_gift_image').catch(() => undefined);
    if (giftId == null) return;
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at)
       SELECT 'reward_gift_image', $1, $2, blob_id, now() FROM active_storage_attachments
        WHERE record_type = $3 AND record_id = $4 AND name = 'image' ORDER BY id DESC LIMIT 1`,
      REWARD_CLASS,
      rewardId,
      GIFT_CLASS,
      giftId,
    );
  }

  /** Writes ranks 1, 2, 3... in the given order (or the current order when none is given). */
  private async renumber(tx: Tx, competitionId: bigint, order: string[] | null) {
    const ids = order ?? (await this.rewards(tx, competitionId)).map((r) => r.id.toString());
    for (const [index, id] of ids.entries()) {
      await tx.$executeRawUnsafe('UPDATE tip_competition_reward_allocations SET rank = $1, updated_at = now() WHERE id = $2 AND rank IS DISTINCT FROM $1', index + 1, BigInt(id));
    }
  }
}

function statusName(status: number) {
  return (['pending', 'claimed', 'shipped', 'delivered', 'credited'] as const)[Number(status)] ?? 'pending';
}
