import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
import { z } from 'zod';
import { hasDbChange } from '../../common/db-changes';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import {
  actionFingerprint,
  applyAction,
  awardCorrect,
  CLOSED_STATES,
  currentOf,
  ExerciseAction,
  replayOf,
  RunItemRow,
  RunTables,
  saveItem,
  saveNotTaken,
  writeRailsAttempt,
} from '../common/competition-run';
import { exerciseState, progressOf, sessionFields } from '../common/exercise-session';
import { formatTime, planSlots, rngOf } from '../common/question-plan';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ContentVersionsService } from '../lesson/content-versions.service';
import { ExerciseContent, loadExercisesByIds } from '../lesson/exercise-content';
import { correctAnswerOf } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, toPublic, withImages } from '../lesson/public-view';
import { SponsorsService } from '../sponsors/sponsors.service';
import { BASE_XP, XpService } from '../xp/xp.service';
import type { claimSchema, resultsQuery } from './campaign-arena.schemas';
import { CAMPAIGN_QUESTION_COUNT, campaignPlanOf, readStoredPlan, StoredPlan, storedPlanOf } from './campaign-plan';
import {
  ACCESS_MESSAGE,
  PROFILE_FIELDS,
  ProfileField,
  profileMessage,
  AccessState,
  accessOf,
  ArenaInfo,
  ArenaKind,
  ARENA_STATUS,
  ARENA_STATUS_NAME,
  ARENAS,
  CAMPAIGN_FLOW_VERSION,
  CAMPAIGN_STATUS,
  CAMPAIGN_TIME_LIMIT_SECONDS,
  bestOf,
  creditedOf,
  creditOf,
  LeagueName,
  leagueOf,
  MAX_ATTEMPTS,
} from './campaign-arena.rules';
import { CreditMode } from '../common/challenge-clock';
import { ARENA_CLOCK_COLUMNS, arenaCredit, arenaRemaining, endArenaSession, tierAfterAttempt } from './campaign-arena.sessions';
import { PRIZE_STATUS, PRIZE_TYPE, REWARD_TYPE_NAME } from './campaign-results.rules';
import { PrizeClaimService } from '../prizes/prize-claims.service';
import { formatPrizeId, validXp } from '../prizes/prizes.rules';
import { ALLOCATION_CLASS, CampaignResultsService, closingLock, rankedAttempts, SESSION_SCORE } from './campaign-results.service';
import { afterLearningCompleted, CompletionGoals } from '../streak/streak.service';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Row = Record<string, any>;

export type ArenaAction = ExerciseAction;

const TABLES: RunTables = { sessions: 'arena_sessions', items: 'arena_session_items', attempts: 'arena_attempts', sessionColumn: 'arena_session_id', attemptColumn: 'arena_attempt_id' };
const CLOSED = CLOSED_STATES;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const LIMIT = Prisma.raw(`interval '${CAMPAIGN_TIME_LIMIT_SECONDS} seconds'`);
/** Leaderboard rows shown (the student's own row is always added). */
const LEADERBOARD_SIZE = 50;
/** Closed campaigns in the list; GET /{arena}/results has them all. */
const CLOSED_IN_LIST = 5;

interface SessionRow {
  id: bigint;
  account_id: bigint;
  campaign_id: bigint;
  arena_type: number;
  status: number;
  started_at: Date | null;
  completed_at: Date | null;
  flow_version: number | null;
  language_id: bigint | null;
  ended_reason: string | null;
  paused_at: Date | null;
  gap_seconds: number;
  /** Active seconds used of the 5 minutes, and seconds left of the campaign (common/challenge-clock.ts). */
  used_seconds: number;
  clock_paused: boolean;
  window_left: number;
  campaign_status: number;
  campaign_name: string;
  to_date: Date;
  entry_xp: number;
  attempt_number: number;
  attempts_used: number;
  score: number;
  /** The student's best score in the other attempts of the campaign. */
  other_best: number;
  /** The best score of the attempts before this one: what its answers must go past to be credited. */
  earlier_best: number;
  questions: number;
  finalized: boolean;
  official_league: string | null;
}
interface ItemRow extends RunItemRow {
  lesson_id: bigint;
}
interface Audience {
  country: bigint | null;
  grade: bigint | null;
  city: bigint | null;
  school: bigint | null;
  language: bigint | null;
}

const entryXpOf = (arena: ArenaInfo) => Prisma.sql`(SELECT COALESCE(SUM(${BASE_XP}), 0)::int FROM bx_block_educational_gamification_accounts_event_points ap
     JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
    WHERE ap.account_id = s.account_id AND e.key = ${arena.entryKey}
      AND ap.metadata->>'source_type' = 'ArenaSession' AND ap.metadata->>'source_id' = s.id::text)`;
/**
 * Why a session ended. Rails' FinalizeStaleSessionsWorker (auto-close of an ended or closed campaign) can end a session
 * before the API sees it, as `timeout` without a reason: the reason is then the clock that ran out first, or the closing.
 */
const ENDED_REASON = Prisma.sql`CASE WHEN s.status = ${ARENA_STATUS.started} THEN NULL
    WHEN s.ended_reason IS NOT NULL THEN s.ended_reason
    WHEN s.status = ${ARENA_STATUS.completed} THEN 'completed'
    WHEN s.status = ${ARENA_STATUS.exited} THEN 'exited'
    WHEN s.flow_version IS DISTINCT FROM ${CAMPAIGN_FLOW_VERSION} AND s.started_at + ${LIMIT} <= LEAST(c.to_date, COALESCE(s.completed_at, c.to_date)) THEN 'time_limit'
    WHEN c.to_date <= COALESCE(s.completed_at, c.to_date) THEN 'campaign_ended'
    ELSE 'campaign_closed' END`;
const sessionColumns = (arena: ArenaInfo) => Prisma.sql`s.id, s.account_id, s.campaign_id, s.arena_type, s.status, s.started_at, s.completed_at, s.flow_version,
  s.language_id, ${ENDED_REASON} AS ended_reason, s.paused_at, ${ARENA_CLOCK_COLUMNS},
  c.status AS campaign_status, c.name AS campaign_name, c.to_date, ${entryXpOf(arena)} AS entry_xp, s.attempt_number, s.score_xp AS score,
  (SELECT COUNT(*)::int FROM arena_sessions n WHERE n.account_id = s.account_id AND n.campaign_id = s.campaign_id) AS attempts_used,
  ${bestOther(Prisma.sql`o.id <> m.id`)} AS other_best, ${bestOther(Prisma.sql`o.id < m.id`)} AS earlier_best,
  COALESCE(jsonb_array_length(c.question_plan->'slots'), ${CAMPAIGN_QUESTION_COUNT}::int) AS questions, (c.leaderboard_finalized IS TRUE) AS finalized,
  (SELECT l.league FROM campaign_leaderboards l WHERE l.campaign_id = s.campaign_id AND l.account_id = s.account_id LIMIT 1) AS official_league`;
/** The best score among the student's other attempts `o` of the session's campaign (`m` = the session itself). */
function bestOther(which: Prisma.Sql) {
  return Prisma.sql`(SELECT COALESCE(MAX(x.score), 0)::int FROM arena_sessions m JOIN arena_sessions o ON o.account_id = m.account_id AND o.campaign_id = m.campaign_id AND ${which},
     LATERAL (SELECT CASE WHEN o.flow_version = ${CAMPAIGN_FLOW_VERSION} THEN o.score_xp ELSE (SELECT COALESCE(SUM(t.xp_earned), 0) FROM arena_attempts t WHERE t.arena_session_id = o.id) END AS score) x
    WHERE m.id = s.id)`;
}
const ITEM_COLUMNS = Prisma.sql`id, position, lesson_id, micro_lesson_id, exercise_id, content_version_id, seed, generated, state, attempts, retry_count,
  hint_used, step_progress, final_answer, final_correct, xp_awarded, time_spent_seconds, last_request_id, last_response`;
/**
 * Campaigns a student sees: their country, grade, city and school, each only when the campaign names some. An empty list,
 * NULL (what the 2.0 admin saves for "all cities / schools") and '' entries (Rails forms) all mean "everyone".
 */
const named = (column: string) => Prisma.raw(`COALESCE(cardinality(array_remove(c.${column}, '')), 0) = 0`);
const audienceOf = (a: Audience) => Prisma.sql`
  (${named('country_ids')} OR ${a.country}::text = ANY(c.country_ids))
  AND (${named('grade_ids')} OR ${a.grade}::text = ANY(c.grade_ids))
  AND (${named('city_ids')} OR ${a.city}::text = ANY(c.city_ids))
  AND (${named('school_ids')} OR ${a.school}::text = ANY(c.school_ids))`;

/** The student has a session of campaign `c`. */
const playedBy = (accountId: bigint) => Prisma.sql`EXISTS (SELECT 1 FROM arena_sessions p WHERE p.campaign_id = c.id AND p.account_id = ${accountId})`;
/** What the list, the campaign page and the results read of campaign `c`. */
const CAMPAIGN_COLUMNS = Prisma.sql`c.id, c.name, c.from_date, c.to_date, c.question_plan, c.results_version, (c.leaderboard_finalized IS TRUE) AS finalized,
  (c.status = ${CAMPAIGN_STATUS.closed} OR c.to_date <= ${NOW}) AS over,
  GREATEST(0, CEIL(EXTRACT(EPOCH FROM (c.from_date - ${NOW}))))::int AS starts_in,
  FLOOR(EXTRACT(EPOCH FROM (c.to_date - ${NOW})))::int AS window_left`;

/** The session's clock: the seconds to credit and why it must end (common/challenge-clock.ts via campaign-arena.sessions.ts). */
const creditNow = (s: SessionRow, mode: CreditMode) => arenaCredit(s, s.campaign_status === CAMPAIGN_STATUS.closed, mode);
/** When the session ends at the latest if the student keeps going now (paused: the campaign's end). */
const endsAtOf = (s: SessionRow) => {
  const end = s.to_date.getTime();
  const left = arenaRemaining(s);
  return new Date(s.paused_at || left >= s.window_left ? end : Math.min(end, Date.now() + left * 1000)).toISOString();
};

/** The league the app shows: while the campaign runs, from the best score so far; once official, the one saved then. */
const leagueView = (score: number, questions: number, official: boolean, saved?: string | null) => {
  const l = leagueOf(score, questions);
  return official ? { name: (saved?.toUpperCase() as LeagueName | undefined) ?? l.name, official, next: null, pointsToNext: null } : { name: l.name, official, next: l.next, pointsToNext: l.pointsToNext };
};

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const endedMessage = (arena: ArenaInfo): Record<string, string> => ({
  completed: `This ${arena.label} attempt is completed.`,
  exited: `This ${arena.label} attempt was left: it cannot be continued.`,
  time_limit: `The 5 minutes of this ${arena.label} attempt are over.`,
  campaign_ended: `This ${arena.label} competition has ended.`,
  campaign_closed: `This ${arena.label} competition was closed.`,
});
const sessionClosed = (arena: ArenaInfo, s: SessionRow) =>
  new AppError(409, 'SESSION_CLOSED', endedMessage(arena)[s.ended_reason ?? ''] ?? `This ${arena.label} competition has ended.`, { endedReason: [s.ended_reason ?? 'ended'] });

/**
 * Periodic Arena and Special Arena (campaign-arena.rules.ts): one service, the arena given by each call. The same building
 * blocks as Weekly Challenge and Training Arena (frozen content versions, opaque option keys, grading on the server,
 * retries, requestId idempotency, the shared exercise actions and Rails attempt rows, the XP service), with the campaign's
 * 20 frozen questions, up to 3 attempts with the best one counting, two server clocks that never pause (5 minutes and the
 * campaign's end), the entry rules (free entries, subscriptions), the league and the leaderboard. Closing a campaign, its
 * winners and prizes: campaign-results.service.ts.
 */
@Injectable()
export class CampaignArenaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: ContentVersionsService,
    private readonly xp: XpService,
    private readonly storage: StorageService,
    private readonly sponsors: SponsorsService,
    private readonly results: CampaignResultsService,
    private readonly claims: PrizeClaimService,
    private readonly entitlements: EntitlementsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  private secret(arena: ArenaInfo): string {
    const secret = this.env.app.jwtSecret;
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', `${arena.label} is not configured on the server (APP_JWT_SECRET).`);
    return secret;
  }

  private keys(arena: ArenaInfo, i: Pick<ItemRow, 'seed'>, content: ExerciseContent) {
    return new OptionKeys(content, this.secret(arena), i.seed);
  }

  private async ready(arena: ArenaInfo) {
    if (!(await hasDbChange(this.prisma, 'arenaAttempts'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', `${arena.label} needs database changes 007, 012, 014 and 018 (content_versions, arena_session_items, campaigns.question_plan, arena_sessions.attempt_number).`);
    }
  }

  // ------------------------------------------------------------------ entry

  /**
   * The student's entry state for the arena: the profile (first name, last name, city, school), Premium (EntitlementsService),
   * free entries (Periodic) and Shadows (Special). Every Shadow the student unlocked counts, as Rails (profile
   * `shadows_unlocked`: account.shadows.count). account_shadows.active is not "unlocked": it is the old app's "activated"
   * power, false on every Shadow a claim gives.
   */
  async access(kind: ArenaKind, accountId: bigint, db: Db = this.prisma) {
    const arena = ARENAS[kind];
    const [a] = await db.$queryRaw<Row[]>`
      SELECT COALESCE(a.freemium_arena_attempts_count, 0)::int AS free_used,
        (SELECT COUNT(*)::int FROM account_shadows sh WHERE sh.account_id = a.id) AS shadows,
        COALESCE(NULLIF(btrim(p.first_name), ''), NULLIF(btrim(a.first_name), '')) IS NOT NULL AS has_first_name,
        COALESCE(NULLIF(btrim(p.last_name), ''), NULLIF(btrim(a.last_name), '')) IS NOT NULL AS has_last_name,
        (p.city_id IS NOT NULL OR NULLIF(btrim(p.city), '') IS NOT NULL) AS has_city,
        (p.school_id IS NOT NULL OR NULLIF(btrim(p.school), '') IS NOT NULL) AS has_school
      FROM accounts a
      LEFT JOIN LATERAL (SELECT first_name, last_name, city_id, city, school_id, school FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${accountId}`;
    if (!a) throw new AppError(401, 'SESSION_REVOKED');
    const has: Record<ProfileField, boolean> = { firstName: !!a.has_first_name, lastName: !!a.has_last_name, city: !!a.has_city, school: !!a.has_school };
    return accessOf(arena, {
      entitlement: await this.entitlements.of(accountId, db), shadows: a.shadows, freeEntriesUsed: a.free_used,
      profileMissing: PROFILE_FIELDS.filter((f) => !has[f]),
    });
  }

  // ------------------------------------------------------------------ campaigns

  /**
   * The arena's campaigns for the student, each in the same shape (item):
   * - `sections`: live ones not played yet, live ones played, upcoming ones (published, the start still ahead; drafts are
   *   never shown) and the latest closed ones the student played, with their official result;
   * - `featuredCampaignId`: the one for the main card: the live one ending soonest that can still be played, else the next one;
   * - `campaigns`: the live and upcoming ones in one list, as before the sections.
   * The student's sessions past a clock are ended first.
   */
  async list(kind: ArenaKind, accountId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    const audience = await this.audienceOf(this.prisma, accountId);
    await this.settleOpen(arena, accountId);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT ${CAMPAIGN_COLUMNS} FROM campaigns c
      WHERE c.arena_type = ${kind} AND c.status = ${CAMPAIGN_STATUS.published} AND c.to_date > ${NOW} AND ${audienceOf(audience)}
      ORDER BY c.from_date <= ${NOW} DESC, c.to_date, c.id`;
    const closed = await this.closedOf(arena, accountId, CLOSED_IN_LIST, 0);
    const access = await this.access(kind, accountId);
    const items = await this.itemsOf(arena, accountId, [...rows, ...closed.rows], access);
    const campaigns = items.slice(0, rows.length);
    const live = campaigns.filter((c) => c.state === 'live');
    const upcoming = campaigns.filter((c) => c.state === 'upcoming').sort((a, b) => a.startsInSeconds - b.startsInSeconds || a.id - b.id);
    return {
      serverTime: new Date().toISOString(),
      access,
      featuredCampaignId: (live.find((c) => c.canResume || c.attempts.left > 0) ?? upcoming[0])?.id ?? null,
      sections: {
        liveNotAttempted: live.filter((c) => !c.attempt),
        liveAttempted: live.filter((c) => !!c.attempt),
        upcoming,
        closed: items.slice(rows.length),
      },
      closedTotal: closed.total,
      campaigns,
    };
  }

  /** One campaign in the shape of the list: the student's audience, or one they played. */
  async campaign(kind: ArenaKind, accountId: bigint, campaignId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    await this.settleOpen(arena, accountId);
    const audience = await this.audienceOf(this.prisma, accountId);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT ${CAMPAIGN_COLUMNS} FROM campaigns c
      WHERE c.id = ${campaignId} AND c.arena_type = ${kind} AND c.status <> ${CAMPAIGN_STATUS.draft} AND (${audienceOf(audience)} OR ${playedBy(accountId)})`;
    if (!rows.length) throw notFound(`${arena.label} competition`);
    return (await this.itemsOf(arena, accountId, rows, await this.access(kind, accountId)))[0];
  }

  /** The closed campaigns the student played, the latest first, with their official results. */
  async closedCampaigns(kind: ArenaKind, accountId: bigint, query: z.output<typeof resultsQuery>) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    await this.settleOpen(arena, accountId);
    const closed = await this.closedOf(arena, accountId, query.perPage, (query.page - 1) * query.perPage);
    return { results: await this.itemsOf(arena, accountId, closed.rows, await this.access(kind, accountId)), page: query.page, perPage: query.perPage, total: closed.total };
  }

  private async closedOf(arena: ArenaInfo, accountId: bigint, limit: number, offset: number) {
    const where = Prisma.sql`c.arena_type = ${arena.kind} AND (c.status = ${CAMPAIGN_STATUS.closed} OR (c.status = ${CAMPAIGN_STATUS.published} AND c.to_date <= ${NOW})) AND ${playedBy(accountId)}`;
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total FROM campaigns c WHERE ${where}`;
    const rows = total
      ? await this.prisma.$queryRaw<Row[]>`SELECT ${CAMPAIGN_COLUMNS} FROM campaigns c WHERE ${where} ORDER BY LEAST(c.to_date, c.updated_at) DESC, c.id DESC LIMIT ${limit} OFFSET ${offset}`
      : [];
    return { rows, total };
  }

  /**
   * Campaigns as the app shows them, every field always there: the attempts (3 at most, the latest, the best one ended), the
   * league (provisional until the results are built, then the official one), where the result stands, and the result.
   */
  private async itemsOf(arena: ArenaInfo, accountId: bigint, rows: Row[], access: AccessState) {
    if (!rows.length) return [];
    const ids = rows.map((r) => BigInt(r.id));
    const sessions = await this.prisma.$queryRaw<Row[]>`
      SELECT s.id, s.campaign_id, s.status, s.started_at, s.completed_at, s.flow_version, ${ENDED_REASON} AS ended_reason, x.score, x.seconds, x.finished,
             (ROW_NUMBER() OVER (PARTITION BY s.campaign_id ORDER BY s.id))::int AS attempt_number
        FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id, ${SESSION_SCORE}
       WHERE s.account_id = ${accountId} AND s.campaign_id = ANY(${ids}::bigint[]) ORDER BY s.id`;
    const sponsorsOf = await this.sponsors.ofCampaigns(ids, arena.kind);
    const resultsOf = await this.resultsOf(accountId, rows.filter((r) => r.finalized).map((r) => BigInt(r.id)));
    this.results.kick(rows.filter((r) => r.over && !r.finalized && r.results_version != null).map((r) => r.id));
    return rows.map((r) => {
      const questions = readStoredPlan(r.question_plan)?.slots.length ?? CAMPAIGN_QUESTION_COUNT;
      const attempts = sessions.filter((s) => String(s.campaign_id) === String(r.id)).map((s) => ({
        sessionId: Number(s.id),
        attemptNumber: s.attempt_number as number,
        status: ARENA_STATUS_NAME[s.status] ?? 'exited',
        endedReason: (s.ended_reason ?? null) as string | null,
        completed: s.status === ARENA_STATUS.completed,
        score: s.score as number,
        timeSeconds: s.seconds as number,
        startedAt: (s.started_at as Date | null)?.toISOString() ?? null,
        completedAt: (s.completed_at as Date | null)?.toISOString() ?? null,
        finished: s.finished as number,
        open: s.status === ARENA_STATUS.started,
        resumable: s.status === ARENA_STATUS.started && s.flow_version === CAMPAIGN_FLOW_VERSION,
      }));
      const view = ({ finished: _f, open: _o, resumable: _r, ...a }: (typeof attempts)[number]) => a;
      const latest = attempts[attempts.length - 1] ?? null;
      const ended = attempts.filter((a) => !a.open);
      const best = bestOf(ended);
      const state = r.over ? 'ended' : r.starts_in > 0 ? 'upcoming' : 'live';
      const left = state === 'ended' ? 0 : Math.max(0, MAX_ATTEMPTS - attempts.length);
      const next = left > 0 && !latest?.open ? attempts.length + 1 : null;
      const result = resultsOf.get(String(r.id)) ?? null;
      const final = state === 'ended' && !!r.finalized;
      const league = best ? leagueView(best.score, questions, final, result?.league) : null;
      const played = attempts.length > 0;
      return {
        id: Number(r.id),
        name: r.name as string,
        state: state as 'live' | 'upcoming' | 'ended',
        fromDate: (r.from_date as Date).toISOString(),
        toDate: (r.to_date as Date).toISOString(),
        startsInSeconds: state === 'ended' ? 0 : (r.starts_in as number),
        windowRemainingSeconds: state === 'ended' ? 0 : Math.max(0, r.window_left),
        questionCount: questions,
        timeLimitSeconds: CAMPAIGN_TIME_LIMIT_SECONDS,
        sponsors: sponsorsOf.get(String(r.id)) ?? [],
        attempts: {
          max: MAX_ATTEMPTS,
          used: attempts.length,
          left,
          next,
          nextSeconds: next && state === 'live' ? Math.max(0, Math.min(CAMPAIGN_TIME_LIMIT_SECONDS, r.window_left)) : null,
          list: attempts.map((a) => ({ ...view(a), best: a === best })),
        },
        attempt: latest ? view(latest) : null,
        bestAttempt: best ? { sessionId: best.sessionId, attemptNumber: best.attemptNumber, score: best.score, timeSeconds: best.timeSeconds } : null,
        league,
        resultStatus: !played
          ? 'NONE'
          : final
            ? 'FINAL'
            : state === 'ended'
              ? r.results_version == null ? 'NONE' : 'CALCULATING'
              : !best
                ? 'NONE'
                : left === 0 && !latest?.open ? 'WAITING' : 'PROVISIONAL',
        result:
          final && played
            ? {
                rank: result?.rank ?? null,
                participants: result?.participants ?? 0,
                league: league?.name ?? null,
                score: best?.score ?? 0,
                timeSeconds: best?.timeSeconds ?? 0,
                attemptsUsed: attempts.length,
                bestAttemptNumber: best?.attemptNumber ?? null,
                prize: result?.prize ?? null,
              }
            : null,
        canStart: state === 'live' && next != null && (played || access.canEnter),
        canResume: state === 'live' && !!latest?.resumable,
      };
    });
  }

  /** The student's place and prize in campaigns whose results are built. */
  private async resultsOf(accountId: bigint, ids: bigint[]) {
    const out = new Map<string, { rank: number | null; participants: number; league: string | null; prize: Row | null }>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, (SELECT COUNT(*)::int FROM campaign_leaderboards n WHERE n.campaign_id = c.id) AS participants, l.ranking, l.league
      FROM campaigns c LEFT JOIN campaign_leaderboards l ON l.campaign_id = c.id AND l.account_id = ${accountId} WHERE c.id = ANY(${ids}::bigint[])`;
    const prizes = await this.prisma.$queryRaw<Row[]>`
      SELECT a.id, a.campaign_id, a.reward_type, a.prize_type, a.reward_gift_name, a.xp_amount, a.status, a.tracking_number, c.arena_type
      FROM campaign_reward_allocations a JOIN campaigns c ON c.id = a.campaign_id WHERE a.account_id = ${accountId} AND a.campaign_id = ANY(${ids}::bigint[]) ORDER BY a.id DESC`;
    const gifts = prizes.filter((p) => Number(p.prize_type) === PRIZE_TYPE.physical).map((p) => BigInt(p.id));
    const images = gifts.length ? await this.storage.filesForMany(ALLOCATION_CLASS, gifts, ['reward_gift_image']).catch(() => new Map()) : new Map();
    const xpClaims = await this.claims.competitionClaimReady();
    for (const r of rows) {
      const p = prizes.find((x) => String(x.campaign_id) === String(r.id));
      const gift = !!p && Number(p.prize_type) === PRIZE_TYPE.physical;
      const status = PRIZE_STATUS[Number(p?.status ?? 0)] ?? 'pending';
      out.set(String(r.id), {
        rank: r.ranking == null ? null : Number(r.ranking),
        participants: r.participants,
        league: r.league ?? null,
        prize: p
          ? {
              prizeId: formatPrizeId(p.arena_type === 'special' ? 'special' : 'periodic', p.id),
              rewardType: REWARD_TYPE_NAME[Number(p.reward_type)] ?? null,
              type: gift ? 'PHYSICAL' : 'XP',
              name: gift ? (p.reward_gift_name ?? null) : null,
              imageUrl: gift ? (images.get(String(p.id))?.reward_gift_image?.url ?? null) : null,
              xpAmount: gift ? null : (p.xp_amount ?? null),
              status,
              // Gift: the address. XP (pending once db change 026 is applied): Competition Prizes credits it.
              canClaim: status === 'pending' && (gift || (xpClaims && validXp(p.xp_amount))),
              trackingNumber: p.tracking_number ?? null,
            }
          : null,
      });
    }
    return out;
  }

  /** The delivery address of a gift won in a closed campaign (Rails claim!): the admin then ships it. Answers the campaign. */
  async claimPrize(kind: ArenaKind, accountId: bigint, campaignId: bigint, body: z.output<typeof claimSchema>) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    await this.prisma.$transaction(async (tx) => {
      const [p] = await tx.$queryRaw<Row[]>`
        SELECT a.id, a.prize_type, a.status, c.leaderboard_finalized FROM campaign_reward_allocations a JOIN campaigns c ON c.id = a.campaign_id
        WHERE a.campaign_id = ${campaignId} AND a.account_id = ${accountId} AND c.arena_type = ${kind} ORDER BY a.id DESC LIMIT 1 FOR UPDATE OF a`;
      if (!p) throw new AppError(404, 'NOT_FOUND', `You have no prize in this ${arena.label} competition.`);
      if (Number(p.prize_type) !== PRIZE_TYPE.physical) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'XP prizes are claimed in Competition Prizes (POST /me/competition-prizes/{prizeId}/claim), not here.');
      if (Number(p.status ?? 0) !== 0) throw new AppError(409, 'REWARD_NOT_CLAIMABLE', 'This gift was already claimed.');
      // The same claim as Competition Prizes (PrizeClaimService).
      await this.claims.saveAddress(tx, 'campaign', BigInt(p.id), body);
    });
    return this.campaign(kind, accountId, campaignId);
  }

  // ------------------------------------------------------------------ sessions

  /**
   * Starts or resumes an attempt. An attempt in progress is resumed while both clocks run, whatever was asked. Otherwise the
   * first call enters the campaign: attempt 1, the joining XP, and a free entry for a Periodic Arena student without
   * subscription; `attemptNumber` 2 or 3 starts that attempt (nothing charged), only when it is the next one. Without it, a
   * campaign already played answers ALREADY_ATTEMPTED: a repeated or an old one-attempt call never uses up an attempt.
   * Checked in this order, nothing created or used before all pass: an attempt is left and it is the one asked for
   * (ALREADY_ATTEMPTED), the campaign is live (CAMPAIGN_NOT_AVAILABLE, with the countdown when not started), questions can be
   * made (availability NO_QUESTIONS, session null), the entry for attempt 1 (PAYMENT_REQUIRED, with the access state).
   */
  async start(kind: ArenaKind, accountId: bigint, campaignId: bigint, attemptNumber?: number) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    this.secret(arena);
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        // Two taps, two devices, two campaigns at once: serialised per student (free entries are counted per student).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`campaign-arena:${accountId}`}))`;
        // Not while the campaign's results are being built: the attempt is created before (and ended by it) or refused after.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${closingLock(campaignId)})`;
        const audience = await this.audienceOf(tx, accountId);
        const [campaign] = await tx.$queryRaw<Row[]>`
          SELECT c.id, c.status, c.lesson_ids::text[] AS lesson_ids, c.question_plan, c.from_date,
            (c.from_date <= ${NOW}) AS begun, (c.to_date > ${NOW}) AS before_end,
            GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (c.from_date - ${NOW}))))::int AS starts_in
          FROM campaigns c
          WHERE c.id = ${campaignId} AND c.arena_type = ${kind} AND c.status <> ${CAMPAIGN_STATUS.draft} AND ${audienceOf(audience)}`;
        if (!campaign) throw notFound(`${arena.label} competition`);

        const before = await tx.$queryRaw<{ id: bigint; flow_version: number | null; status: number }[]>`
          SELECT id, flow_version, status FROM arena_sessions WHERE account_id = ${accountId} AND campaign_id = ${campaignId} ORDER BY id`;
        const last = before[before.length - 1];
        let lastReason: string | null = null;
        if (last && last.flow_version === CAMPAIGN_FLOW_VERSION) {
          const open = await this.ownSession(tx, arena, accountId, last.id, true);
          if (open.status === ARENA_STATUS.started) {
            // The time away: none when paused, 60 s at most otherwise. It may use up the 5 minutes (or the campaign ended).
            const credit = creditNow(open, 'away');
            if (!credit.end) {
              await this.creditCurrent(tx, open.id, credit.seconds);
              await tx.$executeRaw`UPDATE arena_sessions SET paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${open.id}`;
              return { sessionId: open.id, resumed: true, available: true };
            }
            await endArenaSession(tx, open.id, credit.end, credit.seconds);
          }
          lastReason = (await this.ownSession(tx, arena, accountId, last.id)).ended_reason;
        }
        const over = campaign.status === CAMPAIGN_STATUS.closed || !campaign.before_end;
        const used = before.length;
        const left = over ? 0 : Math.max(0, MAX_ATTEMPTS - used);
        if (used >= MAX_ATTEMPTS || ((attemptNumber ?? 1) !== used + 1 && !(over && !used))) return { attempted: { id: last?.id ?? null, reason: lastReason, used, left } };

        const reason = campaign.status === CAMPAIGN_STATUS.closed ? 'closed' : !campaign.begun ? 'not_started' : !campaign.before_end ? 'ended' : null;
        if (reason) return { notAvailable: { reason, startsIn: campaign.starts_in as number, startsAt: (campaign.from_date as Date).toISOString() } };

        const plan = await this.planOf(tx, campaign);
        if (!plan) return { sessionId: null, resumed: false, available: false };

        // The profile is checked for every new attempt; the entry (Premium, free entry, Shadows) was taken with attempt 1:
        // the next ones need nothing more.
        const entering = used === 0;
        const access = await this.access(kind, accountId, tx);
        if (!access.profile.complete) return { profile: access.profile.missing };
        if (entering && !access.canEnter) return { payment: access };
        const usesFreeEntry = entering && access.usesFreeEntry;

        const contents = new Map((await loadExercisesByIds(tx, [...new Set(plan.slots.map((s) => BigInt(s.exerciseId)))], audience.language)).map((c) => [c.exerciseId, c]));
        const questions = planSlots(plan.slots.map((s) => contents.get(s.exerciseId) ?? null), rngOf(randomInt(1, 2 ** 31 - 1)), await this.seenTemplates(tx, before.map((b) => b.id)));
        if (!questions.length) return { sessionId: null, resumed: false, available: false };
        const lessonOf = new Map(plan.slots.map((s) => [s.exerciseId, s.lessonId]));

        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO arena_sessions (account_id, campaign_id, arena_type, status, started_at, total_questions, shadow_unlocked, free_arena_pass,
                                      created_at, updated_at, flow_version, language_id, last_activity_at, attempt_number)
          VALUES (${accountId}, ${campaignId}, ${arena.arenaType}, ${ARENA_STATUS.started}, ${NOW}, 0, false, ${usesFreeEntry},
                  ${NOW}, ${NOW}, ${CAMPAIGN_FLOW_VERSION}, ${audience.language}, ${NOW}, ${used + 1})
          RETURNING id`;
        for (const [index, q] of questions.entries()) {
          const versionId = await this.versions.idFor(tx, 'exercise', q.content.exerciseId, audience.language ?? 0n, q.content);
          await tx.$executeRaw`
            INSERT INTO arena_session_items (arena_session_id, position, lesson_id, micro_lesson_id, exercise_id, content_version_id, seed, generated)
            VALUES (${session.id}, ${index + 1}, ${lessonOf.get(q.content.exerciseId) ?? 0}, ${q.content.microLessonId}, ${q.content.exerciseId},
                    ${versionId}, ${q.seed}, ${q.generated ? JSON.stringify(q.generated) : null}::jsonb)`;
        }
        // The entry: a free Periodic entry (Rails increment_freemium_attempt!, never for a subscriber), then the joining XP.
        if (usesFreeEntry) {
          await tx.$executeRaw`UPDATE accounts SET freemium_arena_attempts_count = COALESCE(freemium_arena_attempts_count, 0) + 1, updated_at = ${NOW} WHERE id = ${accountId}`;
        }
        if (entering) {
          await this.xp.award(
            tx,
            accountId,
            arena.entryKey,
            { source_type: 'ArenaSession', source_id: Number(session.id), competition_type: arena.competitionType, campaign_id: Number(campaignId), source: 'app_v2' },
            null,
          );
        }
        return { sessionId: session.id, resumed: false, available: true };
      },
      { timeout: 30_000 },
    );
    if ('attempted' in outcome && outcome.attempted) {
      const { id, reason, used, left } = outcome.attempted;
      const message = left
        ? `The next attempt of this ${arena.label} competition is number ${used + 1}: send attemptNumber ${used + 1} to start it.`
        : used >= MAX_ATTEMPTS
          ? `You have used all ${MAX_ATTEMPTS} attempts of this ${arena.label} competition.`
          : `You have already played this ${arena.label} competition, and it is over.`;
      throw new AppError(409, 'ALREADY_ATTEMPTED', message, {
        ...(id != null ? { sessionId: [String(id)] } : {}),
        ...(reason ? { endedReason: [reason] } : {}),
        attemptsUsed: [String(used)],
        attemptsLeft: [String(left)],
        ...(left ? { nextAttempt: [String(used + 1)] } : {}),
      });
    }
    if ('notAvailable' in outcome && outcome.notAvailable) {
      const n = outcome.notAvailable;
      throw new AppError(409, 'CAMPAIGN_NOT_AVAILABLE', n.reason === 'not_started' ? `This ${arena.label} competition has not started yet.` : `This ${arena.label} competition has ended.`, {
        reason: [n.reason],
        ...(n.reason === 'not_started' ? { startsInSeconds: [String(n.startsIn)], startsAt: [n.startsAt] } : {}),
      });
    }
    if ('profile' in outcome && outcome.profile) {
      throw new AppError(403, 'PROFILE_REQUIRED', profileMessage(arena, outcome.profile), { missing: outcome.profile });
    }
    if ('payment' in outcome && outcome.payment) {
      const p = outcome.payment;
      if (p.reason === 'SHADOWS_REQUIRED') {
        throw new AppError(403, 'SHADOWS_REQUIRED', ACCESS_MESSAGE.SHADOWS_REQUIRED, {
          reason: [p.reason],
          shadows: [String(p.subscription.learningProgress.shadows)],
          shadowsNeeded: [String(p.subscription.learningProgress.shadowsNeeded)],
        });
      }
      throw new AppError(402, 'PAYMENT_REQUIRED', ACCESS_MESSAGE[p.reason as keyof typeof ACCESS_MESSAGE], {
        reason: [p.reason],
        freeEntriesUsed: [String(p.freeEntries.used)],
        freeEntriesLimit: [String(p.freeEntries.limit)],
      });
    }
    const available = 'available' in outcome && !!outcome.available;
    const availability = { campaignId: Number(campaignId), availability: available ? 'AVAILABLE' : 'NO_QUESTIONS', available };
    if (!('sessionId' in outcome) || outcome.sessionId == null) return { availability, session: null, exercises: [] };
    return { availability, ...(await this.view(kind, accountId, outcome.sessionId, outcome.resumed)) };
  }

  /** The Template questions the student already had in earlier attempts, by exercise. */
  private async seenTemplates(tx: Tx, sessionIds: bigint[]): Promise<Map<number, ExerciseContent[]>> {
    const seen = new Map<number, ExerciseContent[]>();
    if (!sessionIds.length) return seen;
    const rows = await tx.$queryRaw<{ exercise_id: bigint; generated: ExerciseContent }[]>`
      SELECT exercise_id, generated FROM arena_session_items WHERE arena_session_id = ANY(${sessionIds}::bigint[]) AND generated IS NOT NULL ORDER BY id`;
    for (const r of rows) seen.set(Number(r.exercise_id), [...(seen.get(Number(r.exercise_id)) ?? []), r.generated]);
    return seen;
  }

  /**
   * The campaign's frozen questions; a campaign without one (published by Rails, or before change 014 reached the admin)
   * gets it now, from its lessons, the same for every student after. null when its lessons cannot make the 20.
   */
  private async planOf(tx: Tx, campaign: Row): Promise<StoredPlan | null> {
    const stored = readStoredPlan(campaign.question_plan);
    if (stored) return stored;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`campaign-plan:${campaign.id}`}))`;
    const [again] = await tx.$queryRaw<Row[]>`SELECT question_plan FROM campaigns WHERE id = ${campaign.id}`;
    const now = readStoredPlan(again?.question_plan);
    if (now) return now;
    const lessonIds = ((campaign.lesson_ids ?? []) as string[]).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
    const seed = Number(campaign.id);
    const plan = await campaignPlanOf(tx, lessonIds, seed);
    if (!plan.ok) return null;
    const stored2 = storedPlanOf(plan, seed);
    await tx.$executeRaw`UPDATE campaigns SET question_plan = ${JSON.stringify(stored2)}::jsonb, question_plan_at = ${NOW} WHERE id = ${campaign.id} AND question_plan IS NULL`;
    return stored2;
  }

  /** The student's latest session of this arena (any status); null when there is none. */
  async current(kind: ArenaKind, accountId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    const [row] = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM arena_sessions WHERE account_id = ${accountId} AND arena_type = ${arena.arenaType} AND campaign_id IS NOT NULL
        AND flow_version = ${CAMPAIGN_FLOW_VERSION} ORDER BY id DESC LIMIT 1`;
    return row ? this.view(kind, accountId, row.id) : null;
  }

  /** The session with its questions (public content only) and each one's state; ended first when past a clock. */
  async view(kind: ArenaKind, accountId: bigint, sessionId: bigint, resumed = false) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    const session = await this.prisma.$transaction((tx) => this.ownSession(tx, arena, accountId, sessionId, true).then((s) => this.settle(tx, s)));
    const items = await this.items(this.prisma, sessionId);
    const contents = await this.contents(items);
    const images = await this.imageLinks([...contents.values()]);
    return {
      session: { ...this.summary(session, items), resumed },
      exercises: items.map((i) => this.itemView(arena, i, contents.get(String(i.id))!, images)),
    };
  }

  /**
   * Pause: the stretch on screen is credited and the session marked paused: its active time stops (the campaign's end does
   * not). When that stretch uses up the 5 minutes, the session ends instead.
   */
  async pause(kind: ArenaKind, accountId: bigint, sessionId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    return this.prisma.$transaction(async (tx) => {
      const session = await this.settle(tx, await this.ownSession(tx, arena, accountId, sessionId, true));
      if (session.status === ARENA_STATUS.started && !session.paused_at) {
        const credit = creditNow(session, 'call');
        if (credit.end) await endArenaSession(tx, sessionId, credit.end, credit.seconds);
        else {
          await this.creditCurrent(tx, sessionId, credit.seconds);
          await tx.$executeRaw`UPDATE arena_sessions SET paused_at = ${NOW}, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
        }
      }
      const now = await this.ownSession(tx, arena, accountId, sessionId);
      return this.summary(now, await this.items(tx, sessionId));
    });
  }

  /** Leave the attempt for good: answers, score and XP stay; it counts as used. */
  async exit(kind: ArenaKind, accountId: bigint, sessionId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, arena, accountId, sessionId, true);
      if (session.status !== ARENA_STATUS.started) throw sessionClosed(arena, session);
      const credit = creditNow(session, 'call');
      await endArenaSession(tx, sessionId, credit.end ?? 'exited', credit.seconds);
      const done = await this.ownSession(tx, arena, accountId, sessionId);
      return this.summary(done, await this.items(tx, sessionId));
    });
  }

  // ------------------------------------------------------------------ exercises

  /**
   * One action on the current question. The clocks first: when the stretch since the last call uses up the 5 minutes of active
   * time the action is not taken (`time_up`), past the
   * campaign's end or with the campaign closed neither (`campaign_ended`), and the session ends. Otherwise as the other
   * competitions (common/competition-run). The last finished question completes the session.
   */
  async act(kind: ArenaKind, accountId: bigint, sessionId: bigint, exerciseId: number, action: ArenaAction, body: { requestId: string; answer?: unknown }) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    const fingerprint = actionFingerprint(action, body.answer);
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, arena, accountId, sessionId, true);
      const rows = await tx.$queryRaw<ItemRow[]>`
        SELECT ${ITEM_COLUMNS} FROM arena_session_items WHERE arena_session_id = ${sessionId} AND exercise_id = ${exerciseId} ORDER BY position FOR UPDATE`;
      if (!rows.length) throw notFound(`Exercise in this ${arena.label} competition`);
      const replay = replayOf(rows, body.requestId, fingerprint);
      if (replay) return replay;
      if (session.status !== ARENA_STATUS.started) throw sessionClosed(arena, session);

      const credit = creditNow(session, 'call');
      const end = credit.end;
      if (end) {
        await endArenaSession(tx, sessionId, end, credit.seconds);
        const ended = await this.ownSession(tx, arena, accountId, sessionId);
        const all = await this.items(tx, sessionId);
        const target = all.find((i) => !CLOSED.has(i.state) && rows.some((r) => r.id === i.id)) ?? all.find((i) => i.id === rows[rows.length - 1].id)!;
        const content = target.generated ?? (await this.versions.get<ExerciseContent>(tx, [target.content_version_id])).get(String(target.content_version_id))!;
        const response: Row = {
          result: end === 'time_limit' ? 'time_up' : 'campaign_ended',
          exercise: this.state(target, this.keys(arena, target, content)),
          xpAwarded: 0,
          xpCredited: 0,
          goals: null,
          session: this.summary(ended, all),
        };
        await saveNotTaken(tx, TABLES, target, target.time_spent_seconds, body.requestId, fingerprint, response);
        return response;
      }
      if (session.paused_at) throw new AppError(409, 'SESSION_PAUSED', `This ${arena.label} competition is paused: open it again (start) to continue. Paused time does not count.`);
      const all = await this.items(tx, sessionId);
      const item = currentOf(all, rows);

      const content = item.generated ?? (await this.versions.get<ExerciseContent>(tx, [item.content_version_id])).get(String(item.content_version_id))!;
      const keys = this.keys(arena, item, content);
      const next: ItemRow = { ...item, time_spent_seconds: item.time_spent_seconds + credit.seconds };
      const { result, extra } = await applyAction(item, next, action, body.answer, content, keys, (c) => this.imageLinks(c));

      let award = { baseXp: 0, creditedXp: 0, accountsEventPointId: null as bigint | null };
      let attemptId: bigint | null = null;
      if (CLOSED.has(next.state)) {
        attemptId = await writeRailsAttempt(tx, TABLES, session.id, item.lesson_id, true, item, content, next);
        award = await awardCorrect(tx, this.xp, TABLES, accountId, attemptId, next, (isRetry) => ({
          source_type: 'ArenaSession',
          source_id: Number(sessionId),
          competition_type: arena.competitionType,
          campaign_id: Number(session.campaign_id),
          attempt_id: Number(attemptId),
          is_retry: isRetry,
          source: 'app_v2',
          lesson_id: Number(item.lesson_id),
          exercise_id: Number(item.exercise_id),
          position: item.position,
          attempt_number: session.attempt_number,
          // Only what goes past the best earlier attempt of the campaign reaches the account.
        }), creditOf(session.score, session.earlier_best));
        next.xp_awarded = award.baseXp;
      }

      const merged = all.map((i) => (i.id === item.id ? next : i));
      if (CLOSED.has(next.state)) {
        // The attempt's score (never boosted) and its ranking time: the active time used up to this answer (paused time not counted).
        const activeSeconds = Math.min(CAMPAIGN_TIME_LIMIT_SECONDS, merged.reduce((sum, i) => sum + i.time_spent_seconds, 0));
        await tx.$executeRaw`UPDATE arena_sessions SET score_xp = score_xp + ${award.baseXp}, score_seconds = ${activeSeconds} WHERE id = ${sessionId}`;
      }

      let goals: CompletionGoals | null = null;
      if (CLOSED.has(next.state) && merged.every((i) => CLOSED.has(i.state))) {
        const n = await tx.$executeRaw`
          UPDATE arena_sessions SET status = ${ARENA_STATUS.completed}, completed_at = ${NOW}, ended_reason = 'completed', paused_at = NULL, updated_at = ${NOW}
          WHERE id = ${sessionId} AND status = ${ARENA_STATUS.started}`;
        await tierAfterAttempt(tx, sessionId);
        if (n) goals = await afterLearningCompleted(tx, this.xp, accountId, 'arena');
      }
      await tx.$executeRaw`UPDATE arena_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      const after = await this.ownSession(tx, arena, accountId, sessionId);

      const response: Row = {
        result,
        exercise: this.state(next, keys),
        xpAwarded: award.baseXp,
        xpCredited: award.creditedXp,
        goals,
        ...extra,
        session: this.summary(after, merged),
      };
      await saveItem(tx, TABLES, item, next, award, attemptId, action, body.requestId, fingerprint, response);
      return response;
    });
  }

  // ------------------------------------------------------------------ leaderboard

  /**
   * The campaign's leaderboard: each student once, with their best attempt; score (joining XP not counted), then time, lowest
   * first. Shown only once the campaign has ended or was closed (LEADERBOARD_NOT_READY before: while it is live the student
   * sees only their own score and league, in the campaign); right after the end it is built from the attempts, then the
   * official one once the results are built. The top 50 and the student's own row.
   */
  async leaderboard(kind: ArenaKind, accountId: bigint, campaignId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    const audience = await this.audienceOf(this.prisma, accountId);
    const [c] = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.name, c.status, c.leaderboard_finalized, c.question_plan, c.results_version, c.to_date, (c.to_date <= ${NOW}) AS ended FROM campaigns c
      WHERE c.id = ${campaignId} AND c.arena_type = ${kind} AND c.status <> ${CAMPAIGN_STATUS.draft}
        AND (${audienceOf(audience)} OR EXISTS (SELECT 1 FROM arena_sessions s WHERE s.campaign_id = c.id AND s.account_id = ${accountId}))`;
    if (!c) throw notFound(`${arena.label} competition`);
    if (c.status !== CAMPAIGN_STATUS.closed && !c.ended && !c.leaderboard_finalized) {
      throw new AppError(409, 'LEADERBOARD_NOT_READY', `The leaderboard of this ${arena.label} competition is shown once it has ended.`, {
        ...(c.to_date ? { endsAt: [(c.to_date as Date).toISOString()] } : {}),
      });
    }
    const finalized = !!c.leaderboard_finalized;
    const questions = readStoredPlan(c.question_plan)?.slots.length ?? CAMPAIGN_QUESTION_COUNT;
    if (!finalized && c.results_version != null && (c.ended || c.status === CAMPAIGN_STATUS.closed)) this.results.kick([c.id]);
    // A leaderboard built by Rails (before change 018) has no time: the time its answers took.
    const ranked = finalized
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT l.account_id, l.xp::int AS score, l.ranking::int AS rank, l.league,
            COALESCE(l.time_seconds, (SELECT COALESCE(SUM(t.time_taken_in_seconds), 0)::int FROM arena_attempts t JOIN arena_sessions s ON s.id = t.arena_session_id
              WHERE s.campaign_id = l.campaign_id AND s.account_id = l.account_id)) AS seconds
          FROM campaign_leaderboards l WHERE l.campaign_id = ${campaignId} ORDER BY l.ranking, l.account_id`
      : await this.prisma.$queryRaw<Row[]>`SELECT r.account_id, r.score, r.seconds, r.rank, NULL AS league FROM (${rankedAttempts(campaignId)}) r ORDER BY r.rank`;
    const top = ranked.slice(0, LEADERBOARD_SIZE);
    const mine = ranked.find((r) => BigInt(r.account_id) === accountId) ?? null;
    const people = [...new Set([...top, ...(mine ? [mine] : [])].map((r) => BigInt(r.account_id)))];
    const names = people.length
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT a.id, COALESCE(p.user_name, a.user_name) AS user_name, COALESCE(p.first_name, a.first_name) AS first_name,
            COALESCE(p.last_name, a.last_name) AS last_name, p.display_name
          FROM accounts a LEFT JOIN LATERAL (SELECT user_name, first_name, last_name, display_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
          WHERE a.id = ANY(${people}::bigint[])`
      : [];
    const nameOf = new Map(names.map((n) => [String(n.id), n]));
    const entry = (r: Row) => {
      const n = nameOf.get(String(r.account_id));
      return {
        rank: Number(r.rank),
        accountId: Number(r.account_id),
        userName: n?.user_name ?? null,
        displayName: n?.display_name || [n?.first_name, n?.last_name].filter(Boolean).join(' ') || n?.user_name || null,
        xp: Number(r.score),
        timeSeconds: Number(r.seconds),
        time: formatTime(Number(r.seconds)),
        league: (r.league as string | null)?.toUpperCase() ?? leagueOf(Number(r.score), questions).name,
        me: BigInt(r.account_id) === accountId,
      };
    };
    return {
      campaignId: Number(c.id),
      name: c.name,
      state: c.status === CAMPAIGN_STATUS.closed || c.ended ? 'ended' : 'live',
      finalized,
      participants: ranked.length,
      entries: top.map(entry),
      me: mine ? entry(mine) : null,
    };
  }

  // ------------------------------------------------------------------ helpers

  /**
   * Ends the session when the campaign ended or was closed or its active time is used up (lazy, on reads). A read counts no
   * time unless it ends the session (then the time away, 60 s at most).
   */
  private async settle(tx: Tx, s: SessionRow): Promise<SessionRow> {
    if (s.status !== ARENA_STATUS.started) return s;
    const credit = creditNow(s, 'away');
    if (!credit.end) return s;
    await endArenaSession(tx, s.id, credit.end, credit.seconds);
    return this.ownSession(tx, ARENAS[s.arena_type === ARENAS.special.arenaType ? 'special' : 'periodic'], s.account_id, s.id);
  }

  /** The student's attempts in progress of this arena: ended when past a clock, or when their campaign was closed. */
  private async settleOpen(arena: ArenaInfo, accountId: bigint) {
    await this.prisma.$transaction(async (tx) => {
      const open = await tx.$queryRaw<SessionRow[]>`
        SELECT ${sessionColumns(arena)} FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id
        WHERE s.account_id = ${accountId} AND s.arena_type = ${arena.arenaType} AND s.status = ${ARENA_STATUS.started} AND s.flow_version = ${CAMPAIGN_FLOW_VERSION}
        FOR UPDATE OF s`;
      for (const s of open) await this.settle(tx, s);
    });
  }

  private async creditCurrent(tx: Tx, sessionId: bigint, seconds: number) {
    if (seconds <= 0) return;
    await tx.$executeRaw`
      UPDATE arena_session_items SET time_spent_seconds = time_spent_seconds + ${seconds}, updated_at = now()
      WHERE id = (SELECT id FROM arena_session_items WHERE arena_session_id = ${sessionId}
                    AND state NOT IN ('correct', 'solution', 'skipped') ORDER BY position LIMIT 1)`;
  }

  private summary(session: SessionRow, items: ItemRow[]) {
    const started = session.status === ARENA_STATUS.started;
    const answersXp = items.reduce((s, i) => s + (i.xp_awarded ?? 0), 0);
    const entryXp = session.entry_xp ?? 0;
    const credited = creditedOf(answersXp, session.earlier_best);
    const bestScore = Math.max(session.other_best, answersXp);
    const over = session.campaign_status === CAMPAIGN_STATUS.closed || session.window_left <= 0;
    return {
      ...sessionFields(
        {
          id: session.id,
          status: ARENA_STATUS_NAME[session.status] ?? 'exited',
          started,
          ended_reason: session.ended_reason,
          paused_at: session.paused_at,
          started_at: session.started_at,
          completed_at: session.completed_at,
          language_id: session.language_id,
        },
        items,
      ),
      campaignId: Number(session.campaign_id),
      campaignName: session.campaign_name,
      attemptNumber: session.attempt_number,
      attemptsLeft: over ? 0 : Math.max(0, MAX_ATTEMPTS - session.attempts_used),
      score: answersXp,
      bestScore,
      league: started ? null : leagueView(bestScore, session.questions, session.finalized, session.official_league),
      xpEarned: entryXp + credited,
      xp: { entry: entryXp, answers: answersXp, credited, total: entryXp + credited },
      progress: progressOf(items),
      timeLimitSeconds: CAMPAIGN_TIME_LIMIT_SECONDS,
      remainingSeconds: started ? arenaRemaining(session) : 0,
      endsAt: started ? endsAtOf(session) : null,
      campaignEndsAt: session.to_date.toISOString(),
    };
  }

  private state(i: ItemRow, keys: OptionKeys) {
    return exerciseState(i, keys.steps(i.step_progress));
  }

  private itemView(arena: ArenaInfo, i: ItemRow, content: ExerciseContent, images: ImageLinks) {
    const keys = this.keys(arena, i, content);
    return {
      ...this.state(i, keys),
      lessonId: Number(i.lesson_id),
      microLessonId: Number(i.micro_lesson_id),
      template: !!i.generated,
      gradable: true,
      content: toPublic(content, i.seed, images, keys),
      ...(CLOSED.has(i.state)
        ? {
            result: {
              finalAnswer: keys.answerOut(i.final_answer),
              correct: i.final_correct,
              solution: withImages(content.solution, content, images),
              correctAnswer: keys.answerOut(correctAnswerOf(content)),
            },
          }
        : {}),
    };
  }

  private async ownSession(db: Db, arena: ArenaInfo, accountId: bigint, sessionId: bigint, lock = false): Promise<SessionRow> {
    const rows = lock
      ? await db.$queryRaw<SessionRow[]>`
          SELECT ${sessionColumns(arena)} FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id
          WHERE s.id = ${sessionId} AND s.account_id = ${accountId} AND s.arena_type = ${arena.arenaType} FOR UPDATE OF s`
      : await db.$queryRaw<SessionRow[]>`
          SELECT ${sessionColumns(arena)} FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id
          WHERE s.id = ${sessionId} AND s.account_id = ${accountId} AND s.arena_type = ${arena.arenaType}`;
    // Another user's session, another arena's, and Rails sessions (no frozen questions) answer like a missing one.
    if (!rows[0] || rows[0].flow_version !== CAMPAIGN_FLOW_VERSION) throw notFound(`${arena.label} session`);
    return rows[0];
  }

  private items(db: Db, sessionId: bigint) {
    return db.$queryRaw<ItemRow[]>`SELECT ${ITEM_COLUMNS} FROM arena_session_items WHERE arena_session_id = ${sessionId} ORDER BY position`;
  }

  private async contents(items: ItemRow[]) {
    const versions = await this.versions.get<ExerciseContent>(this.prisma, items.filter((i) => !i.generated).map((i) => i.content_version_id));
    return new Map(items.map((i) => [String(i.id), i.generated ?? versions.get(String(i.content_version_id))!]));
  }

  private async imageLinks(contents: ExerciseContent[]): Promise<ImageLinks> {
    const withBlob = contents.flatMap((c) => c.images.filter((i) => i.blobId != null));
    const urls = await this.storage.urlsForBlobs(withBlob.map((i) => i.blobId!));
    return new Map(withBlob.map((i) => [i.contentImageId, urls.get(String(i.blobId)) ?? null]));
  }

  /** The student's language and the profile values campaigns target (country, grade, city, school). */
  private async audienceOf(db: Db, accountId: bigint): Promise<Audience> {
    const [a] = await db.$queryRaw<Row[]>`
      SELECT a.app_language_id, p.country_id, p.category_id, p.city_id, p.school_id FROM accounts a
      LEFT JOIN LATERAL (SELECT country_id, category_id, city_id, school_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${accountId}`;
    if (!a) throw new AppError(401, 'SESSION_REVOKED');
    return { country: a.country_id, grade: a.category_id, city: a.city_id, school: a.school_id, language: a.app_language_id };
  }
}
