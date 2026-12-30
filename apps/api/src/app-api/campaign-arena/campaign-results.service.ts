import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { placeText } from '../../notifications/notification-types';
import { NewNotification, NotificationsService } from '../../notifications/notifications.service';
import { wonEmail, wonOf } from '../../notifications/prize-messages';
import { PrismaService } from '../../prisma/prisma.service';
import { competitionXpPending } from '../prizes/prize-claims.service';
import { REWARD_XP_KEYS, XpService } from '../xp/xp.service';
import { CAMPAIGN_FLOW_VERSION, CAMPAIGN_STATUS, CAMPAIGN_TIME_LIMIT_SECONDS, LEAGUES, leagueOf } from './campaign-arena.rules';
import { ARENA_CLOCK_COLUMNS, ArenaClockRow, arenaCredit, endArenaSession } from './campaign-arena.sessions';
import { CAMPAIGN_QUESTION_COUNT, readStoredPlan } from './campaign-plan';
import { Candidate, chooseWinners, PRIZE_TYPE, Winner } from './campaign-results.rules';

type Tx = Prisma.TransactionClient;
type Row = Record<string, any>;

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const CHECK_INTERVAL_MS = 60_000;
/** campaigns.results_version of the campaigns whose results are built here (db/changes/018; NULL: ended before it). */
const RESULTS_VERSION = 2;
const ALLOCATION_CLASS = 'BxBlockEducationalGamification::CampaignRewardAllocation';
const GIFT_CLASS = 'BxBlockEducationalGamification::RewardGift';
const ACCOUNT_DELETED = 2;

/** Campaigns that are over (their end passed, or closed) and whose results are still to be built. `c` = campaigns. */
export const RESULTS_DUE = Prisma.sql`c.results_version = ${RESULTS_VERSION} AND c.leaderboard_finalized IS NOT TRUE AND c.arena_type IN ('periodic', 'special')
  AND (c.status = ${CAMPAIGN_STATUS.closed} OR (c.status = ${CAMPAIGN_STATUS.published} AND c.to_date <= ${NOW}))`;

/**
 * The lock between starting an attempt (shared) and building the results (exclusive): an attempt is either created before,
 * and ended by the closing, or refused after.
 */
export const closingLock = (campaignId: bigint | number) => Prisma.sql`hashtext(${`campaign-results:${campaignId}`})`;

/**
 * Score, time and finished questions of a campaign session `s`. 2.0 sessions keep them in score_xp / score_seconds; a
 * session played in the old Rails app is counted from its answers.
 */
const answersOf = (what: string) => Prisma.sql`(SELECT ${Prisma.raw(what)} FROM arena_attempts t WHERE t.arena_session_id = s.id)`;
const byFlow = (saved: string, counted: Prisma.Sql) => Prisma.sql`CASE WHEN s.flow_version = ${CAMPAIGN_FLOW_VERSION} THEN ${Prisma.raw(saved)} ELSE ${counted} END`;
export const SESSION_SCORE = Prisma.sql`LATERAL (
  SELECT ${byFlow('s.score_xp', answersOf('COALESCE(SUM(t.xp_earned), 0)::int'))} AS score,
         ${byFlow('s.score_seconds', answersOf(`COALESCE(LEAST(${CAMPAIGN_TIME_LIMIT_SECONDS}, GREATEST(0, ROUND(EXTRACT(EPOCH FROM (MAX(t.created_at) - s.started_at))))), 0)::int`))} AS seconds,
         ${byFlow('COALESCE(s.total_questions, 0)', answersOf('COUNT(*)::int'))} AS finished) x`;

/**
 * A campaign's ranking: each student once, with their best attempt (rules: bestOf) that has a finished question; then score,
 * time (lowest first), who finished first.
 */
export const rankedAttempts = (campaignId: bigint | number) => Prisma.sql`
  SELECT b.*, (ROW_NUMBER() OVER (ORDER BY b.score DESC, b.seconds ASC, b.completed_at ASC NULLS LAST, b.account_id))::int AS rank,
         (SELECT COUNT(*)::int FROM arena_sessions n WHERE n.campaign_id = ${campaignId} AND n.account_id = b.account_id) AS attempts_used
    FROM (
      SELECT DISTINCT ON (s.account_id) s.account_id, s.id AS session_id, s.attempt_number, s.status, s.completed_at, x.score, x.seconds, x.finished
        FROM arena_sessions s, ${SESSION_SCORE}
       WHERE s.campaign_id = ${campaignId} AND x.finished > 0
       ORDER BY s.account_id, x.score DESC, x.seconds ASC, s.attempt_number, s.id) b`;

/**
 * The results of Periodic and Special Arena campaigns, built by the API itself (no Rails job): every minute, and when a
 * student opens a campaign that has just ended, each campaign that is over gets, in ONE transaction:
 * 1. its attempts still open ended (scores kept), and the status Closed;
 * 2. the official leaderboard (campaign_leaderboards): best attempt, rank, score, time, league, attempts used;
 * 3. its winners (campaign-results.rules.ts) as campaign_reward_allocations: XP prizes credited at once, gifts pending until
 *    the student sends an address;
 * 4. leaderboard_finalized = true.
 * A failure saves nothing and is tried again a minute later. Two servers or a repeated run cannot build one twice: the
 * campaign's lock, then leaderboard_finalized. Campaigns Rails closed first are accepted as they are.
 */
@Injectable()
export class CampaignResultsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('CampaignResults');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly xp: XpService,
    private readonly notifications: NotificationsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Tests call run() themselves. */
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.run(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Builds the results of every campaign that is due. One campaign failing does not stop the others. Returns how many were built. */
  async run(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let built = 0;
    try {
      if (!(await hasDbChange(this.prisma, 'arenaAttempts'))) return 0;
      const due = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT c.id FROM campaigns c WHERE ${RESULTS_DUE} ORDER BY c.to_date, c.id LIMIT 50`;
      for (const { id } of due) if (await this.tryBuild(id)) built++;
    } catch (e) {
      this.logger.error(`Campaign results check failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
    return built;
  }

  /** A student opened campaigns that are over: their results are built now, without making the student wait. */
  kick(campaignIds: Array<bigint | number>): void {
    if (process.env.NODE_ENV === 'test') return;
    for (const id of campaignIds) void this.tryBuild(BigInt(id));
  }

  private async tryBuild(id: bigint): Promise<boolean> {
    try {
      return await this.build(id);
    } catch (e) {
      this.logger.error(`Results of campaign ${id} not built, tried again later: ${(e as Error).message}`);
      return false;
    }
  }

  /** false: nothing to do (not over, built already, or being built now). */
  async build(campaignId: bigint): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${closingLock(campaignId)}) AS ok`;
        if (!lock.ok) return false;
        const [campaign] = await tx.$queryRaw<Row[]>`
          SELECT c.id, c.name, c.arena_type, c.question_plan FROM campaigns c WHERE c.id = ${campaignId} AND ${RESULTS_DUE} FOR UPDATE`;
        if (!campaign) return false;

        await this.endOpenAttempts(tx, campaignId);
        await tx.$executeRaw`UPDATE campaigns SET status = ${CAMPAIGN_STATUS.closed}, updated_at = ${NOW} WHERE id = ${campaignId}`;
        const candidates = await this.saveLeaderboard(tx, campaign);
        const prizes = await this.givePrizes(tx, campaignId, candidates);
        await tx.$executeRaw`UPDATE campaigns SET leaderboard_finalized = true, updated_at = ${NOW} WHERE id = ${campaignId}`;
        await this.tellResults(tx, campaign);
        this.logger.log(`Results of campaign ${campaignId} built: ${candidates.length} students, ${prizes} prizes`);
        return true;
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  }

  /** Everybody in the ranking, once: the place, the league and what was won. */
  private async tellResults(tx: Tx, campaign: Row) {
    if (!(await this.notifications.ready())) return;
    const arenaType: 'periodic' | 'special' = campaign.arena_type;
    const rows = await tx.$queryRaw<Row[]>`SELECT account_id, ranking, league FROM campaign_leaderboards WHERE campaign_id = ${campaign.id} ORDER BY account_id`;
    const prizes = await tx.$queryRaw<Row[]>`SELECT id, account_id, prize_type, reward_gift_name, xp_amount FROM campaign_reward_allocations WHERE campaign_id = ${campaign.id} ORDER BY id`;
    const byAccount = new Map<string, Row[]>();
    for (const p of prizes) byAccount.set(String(p.account_id), [...(byAccount.get(String(p.account_id)) ?? []), p]);
    await this.notifications.add(tx, rows.map((r): NewNotification => {
      const mine = byAccount.get(String(r.account_id));
      const won = mine && wonOf(mine.map((p) => ({ key: `${arenaType}-${Number(p.id)}` as const, gift: Number(p.prize_type) === PRIZE_TYPE.xp ? null : (p.reward_gift_name ?? ''), xp: p.xp_amount })));
      return {
        accountId: BigInt(r.account_id), kind: 'arena_results', key: `arena_results:${campaign.id}:${r.account_id}`,
        data: { arenaId: Number(campaign.id), arena: campaign.name, arenaType, place: Number(r.ranking), league: r.league, ...won },
        email: wonEmail(won, placeText(Number(r.ranking), campaign.name), this.env.app.webUrl),
      };
    }));
  }

  /** Attempts still open (the app closed, the campaign ended first) end now, by the challenge clock. */
  private async endOpenAttempts(tx: Tx, campaignId: bigint) {
    const open = await tx.$queryRaw<(ArenaClockRow & { id: bigint })[]>`
      SELECT s.id, ${ARENA_CLOCK_COLUMNS}
      FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id
      WHERE s.campaign_id = ${campaignId} AND s.status = 0 ORDER BY s.id FOR UPDATE OF s`;
    for (const s of open) {
      // Nobody is calling: the time since the last call is time away (60 s at most), never past the 5 minutes or the end.
      const credit = arenaCredit(s, true, 'away');
      await endArenaSession(tx, s.id, credit.end ?? 'campaign_closed', credit.seconds);
    }
  }

  private async saveLeaderboard(tx: Tx, campaign: Row): Promise<Candidate[]> {
    const campaignId = BigInt(campaign.id);
    const questions = readStoredPlan(campaign.question_plan)?.slots.length ?? CAMPAIGN_QUESTION_COUNT;
    // The league of each row by the same limits as leagueOf (LEAGUES), in SQL: a campaign can have thousands of students.
    const max = questions * 10;
    const league = Prisma.join(LEAGUES.map((l) => Prisma.sql`WHEN r.score * 100 >= ${l.minPercent * max}::int THEN ${l.name.toLowerCase()}`), ' ');
    await tx.$executeRaw`DELETE FROM campaign_leaderboards WHERE campaign_id = ${campaignId}`;
    await tx.$executeRaw`
      INSERT INTO campaign_leaderboards (campaign_id, account_id, arena_type, xp, ranking, arena_session_id, time_seconds, league, attempts_used, created_at, updated_at)
      SELECT ${campaignId}, r.account_id, ${campaign.arena_type}, r.score, r.rank, r.session_id, r.seconds, CASE ${league} ELSE ${leagueOf(0, questions).name.toLowerCase()} END, r.attempts_used, ${NOW}, ${NOW}
        FROM (${rankedAttempts(campaignId)}) r ORDER BY r.rank`;
    const rows = await tx.$queryRaw<Row[]>`
      WITH answers AS (
        SELECT t.arena_session_id AS sid, t.id, (t.status = 0 AND t.is_retry IS NOT TRUE) AS clean,
               ROW_NUMBER() OVER (PARTITION BY t.arena_session_id ORDER BY t.id)
                 - ROW_NUMBER() OVER (PARTITION BY t.arena_session_id, (t.status = 0 AND t.is_retry IS NOT TRUE) ORDER BY t.id) AS run
          FROM arena_attempts t JOIN campaign_leaderboards l ON l.arena_session_id = t.arena_session_id WHERE l.campaign_id = ${campaignId}),
      streaks AS (SELECT sid, MAX(n)::int AS streak FROM (SELECT sid, COUNT(*) AS n FROM answers WHERE clean GROUP BY sid, run) y GROUP BY sid),
      totals AS (SELECT sid, COUNT(*)::int AS finished, (COUNT(*) FILTER (WHERE clean))::int AS first_try FROM answers GROUP BY sid)
      SELECT l.account_id, l.ranking, l.xp, l.time_seconds, (s.status = 1) AS completed, COALESCE(o.finished, 0) AS finished, COALESCE(o.first_try, 0) AS first_try,
             COALESCE(k.streak, 0) AS streak
        FROM campaign_leaderboards l JOIN arena_sessions s ON s.id = l.arena_session_id
        LEFT JOIN totals o ON o.sid = s.id LEFT JOIN streaks k ON k.sid = s.id
       WHERE l.campaign_id = ${campaignId} ORDER BY l.ranking`;
    return rows.map((r) => ({
      accountId: BigInt(r.account_id), rank: r.ranking, score: r.xp, timeSeconds: r.time_seconds, completed: !!r.completed, finished: r.finished, firstTry: r.first_try, streak: r.streak,
    }));
  }

  /** Saves the winners' prizes; XP prizes are credited at once with an XP history row (never multiplied). Returns how many. */
  private async givePrizes(tx: Tx, campaignId: bigint, candidates: Candidate[]): Promise<number> {
    const rewards = await tx.$queryRaw<Row[]>`
      SELECT r.id, r.reward_type, r.prize_type, r.reward_gift_id, r.xp_amount, r.winner_count, g.name AS gift_name
        FROM campaign_rewards r LEFT JOIN reward_gifts g ON g.id = r.reward_gift_id WHERE r.campaign_id = ${campaignId} ORDER BY r.reward_type, r.id`;
    const usable = rewards.filter((r) => (Number(r.prize_type) === PRIZE_TYPE.xp ? Number(r.xp_amount) > 0 : r.reward_gift_id != null && !!r.gift_name));
    for (const r of rewards) if (!usable.includes(r)) this.logger.warn(`Campaign ${campaignId}: reward ${r.id} has no ${Number(r.prize_type) === PRIZE_TYPE.xp ? 'XP amount' : 'gift'}, nobody gets it`);
    if (!usable.length || !candidates.length) return 0;

    const excluded = await tx.$queryRaw<{ account_id: bigint }[]>`
      SELECT account_id FROM campaign_reward_allocations WHERE campaign_id = ${campaignId}
      UNION SELECT l.account_id FROM campaign_leaderboards l LEFT JOIN accounts a ON a.id = l.account_id
             WHERE l.campaign_id = ${campaignId} AND (a.id IS NULL OR a.status = ${ACCOUNT_DELETED})`;
    const winners = chooseWinners(usable.map((r) => ({ id: BigInt(r.id), rewardType: Number(r.reward_type), winnerCount: Number(r.winner_count) })), candidates, excluded.map((e) => BigInt(e.account_id)));
    // With db change 026, XP prizes wait for the student's claim (Competition Prizes); before it, credited now.
    const xpPending = await competitionXpPending(this.prisma);
    const rewardOf = new Map(usable.map((r) => [String(r.id), r]));
    // Accounts are locked in one order, so two campaigns closing at once cannot wait for each other.
    for (const w of [...winners].sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0))) await this.givePrize(tx, campaignId, w, rewardOf.get(String(w.rewardId))!, xpPending);
    return winners.length;
  }

  /**
   * One prize. XP: pending when `xpPending` (no XP and no history row until the student claims it: Competition Prizes),
   * else credited now as before (status credited, an XP history row). A gift: pending, with a copy of its picture.
   */
  private async givePrize(tx: Tx, campaignId: bigint, w: Winner, r: Row, xpPending: boolean) {
    const xp = Number(r.prize_type) === PRIZE_TYPE.xp;
    const [allocation] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO campaign_reward_allocations (campaign_id, campaign_reward_id, account_id, reward_type, prize_type, reward_gift_id, reward_gift_name, xp_amount, rank, metric_value, status, created_at, updated_at)
      VALUES (${campaignId}, ${r.id}, ${w.accountId}, ${r.reward_type}, ${r.prize_type}, ${xp ? null : r.reward_gift_id}, ${xp ? null : r.gift_name}, ${xp ? r.xp_amount : null},
              ${w.rank}, ${w.metricValue}, ${xp && !xpPending ? 4 : 0}, ${NOW}, ${NOW})
      RETURNING id`;
    if (xp && xpPending) return;
    if (xp) {
      await this.xp.awardReward(tx, w.accountId, REWARD_XP_KEYS.campaignPrize, {
        amount: Number(r.xp_amount),
        source: { type: 'CampaignRewardAllocation', id: allocation.id },
        metadata: { campaign_id: Number(campaignId), reward_type: Number(r.reward_type), rank: w.rank },
      });
      return;
    }
    // The gift's picture as it is now (Rails set_snapshot_image): the same stored file, attached to the prize.
    await tx.$executeRaw`
      INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at)
      SELECT 'reward_gift_image', ${ALLOCATION_CLASS}, ${allocation.id}, blob_id, ${NOW} FROM active_storage_attachments
       WHERE record_type = ${GIFT_CLASS} AND record_id = ${r.reward_gift_id} AND name = 'image' ORDER BY id DESC LIMIT 1`;
  }
}

export { ALLOCATION_CLASS };
