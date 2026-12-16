import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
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
import { afterSessionEnded } from '../common/subject-tier';
import { formatTime, planSlots, rngOf } from '../common/question-plan';
import { ContentVersionsService } from '../lesson/content-versions.service';
import { ExerciseContent, loadExercisesByIds } from '../lesson/exercise-content';
import { correctAnswerOf } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, toPublic, withImages } from '../lesson/public-view';
import { SponsorsService } from '../sponsors/sponsors.service';
import { XpService } from '../xp/xp.service';
import { CAMPAIGN_QUESTION_COUNT, campaignPlanOf, readStoredPlan, StoredPlan, storedPlanOf } from './campaign-plan';
import {
  ACCESS_MESSAGE,
  accessOf,
  ArenaInfo,
  ArenaKind,
  ARENA_STATUS,
  ARENA_STATUS_NAME,
  ARENAS,
  CAMPAIGN_FLOW_VERSION,
  CAMPAIGN_STATUS,
  CAMPAIGN_TIME_LIMIT_SECONDS,
  DeadlineState,
  endOf,
  remainingOf,
  stretchOf,
} from './campaign-arena.rules';
import { endArenaSession } from './campaign-arena.sessions';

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
  time_left: number;
  window_left: number;
  ends_at: Date | null;
  campaign_status: number;
  campaign_name: string;
  to_date: Date;
  entry_xp: number;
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

const entryXpOf = (arena: ArenaInfo) => Prisma.sql`(SELECT COALESCE(SUM(ap.xp), 0)::int FROM bx_block_educational_gamification_accounts_event_points ap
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
    WHEN s.started_at + ${LIMIT} <= LEAST(c.to_date, COALESCE(s.completed_at, c.to_date)) THEN 'time_limit'
    WHEN c.to_date <= COALESCE(s.completed_at, c.to_date) THEN 'campaign_ended'
    ELSE 'campaign_closed' END`;
const sessionColumns = (arena: ArenaInfo) => Prisma.sql`s.id, s.account_id, s.campaign_id, s.arena_type, s.status, s.started_at, s.completed_at, s.flow_version,
  s.language_id, ${ENDED_REASON} AS ended_reason, s.paused_at,
  GREATEST(0, EXTRACT(EPOCH FROM (${NOW} - COALESCE(s.last_activity_at, s.started_at, ${NOW}))))::int AS gap_seconds,
  FLOOR(EXTRACT(EPOCH FROM ((s.started_at + ${LIMIT}) - ${NOW})))::int AS time_left,
  FLOOR(EXTRACT(EPOCH FROM (c.to_date - ${NOW})))::int AS window_left,
  LEAST(s.started_at + ${LIMIT}, c.to_date) AS ends_at,
  c.status AS campaign_status, c.name AS campaign_name, c.to_date, ${entryXpOf(arena)} AS entry_xp`;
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

const deadlineOf = (s: SessionRow): DeadlineState => ({
  closed: s.campaign_status === CAMPAIGN_STATUS.closed,
  timeLeft: s.time_left,
  windowLeft: s.window_left,
  gapSeconds: s.gap_seconds,
  paused: !!s.paused_at,
});

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const endedMessage = (arena: ArenaInfo): Record<string, string> => ({
  completed: `This ${arena.label} competition is completed.`,
  exited: `This ${arena.label} competition was left: it can be played only once.`,
  time_limit: `The 5 minutes of this ${arena.label} competition are over.`,
  campaign_ended: `This ${arena.label} competition has ended.`,
  campaign_closed: `This ${arena.label} competition was closed.`,
});
const sessionClosed = (arena: ArenaInfo, s: SessionRow) =>
  new AppError(409, 'SESSION_CLOSED', endedMessage(arena)[s.ended_reason ?? ''] ?? `This ${arena.label} competition has ended.`, { endedReason: [s.ended_reason ?? 'ended'] });

/**
 * Periodic Arena and Special Arena (campaign-arena.rules.ts): one service, the arena given by each call. The same building
 * blocks as Weekly Challenge and Training Arena (frozen content versions, opaque option keys, grading on the server,
 * retries, requestId idempotency, the shared exercise actions and Rails attempt rows, the XP service), with the campaign's
 * 20 frozen questions, two server clocks that never pause (5 minutes and the campaign's end), the entry rules (free entries,
 * subscriptions) and the leaderboard.
 */
@Injectable()
export class CampaignArenaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: ContentVersionsService,
    private readonly xp: XpService,
    private readonly storage: StorageService,
    private readonly sponsors: SponsorsService,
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
    if (!(await hasDbChange(this.prisma, 'campaignArenas'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', `${arena.label} needs database changes 007, 012 and 014 (content_versions, arena_session_items, campaigns.question_plan).`);
    }
  }

  // ------------------------------------------------------------------ entry

  /**
   * The student's entry state for the arena: subscriptions (Paid, Learning), free entries (Periodic). Every Shadow the
   * student unlocked counts, as Rails (profile `shadows_unlocked`: account.shadows.count). account_shadows.active is not
   * "unlocked": it is the old app's "activated" power, false on every Shadow a claim gives.
   */
  async access(kind: ArenaKind, accountId: bigint, db: Db = this.prisma) {
    const arena = ARENAS[kind];
    const [a] = await db.$queryRaw<Row[]>`
      SELECT COALESCE(a.payment_premium, false) AS paid, COALESCE(a.total_xp, 0)::int AS total_xp, COALESCE(a.freemium_arena_attempts_count, 0)::int AS free_used,
        (SELECT COUNT(*)::int FROM account_shadows sh WHERE sh.account_id = a.id) AS shadows
      FROM accounts a WHERE a.id = ${accountId}`;
    if (!a) throw new AppError(401, 'SESSION_REVOKED');
    return accessOf(arena, { paymentPremium: !!a.paid, totalXp: a.total_xp, shadows: a.shadows, freeEntriesUsed: a.free_used });
  }

  // ------------------------------------------------------------------ campaigns

  /**
   * The arena's published campaigns the student sees (their audience) that have not ended: live ones and upcoming ones
   * (with the countdown to their start), soonest ending first; each with its active sponsors, question count and the
   * student's one attempt. Sessions past a clock are ended first.
   */
  async list(kind: ArenaKind, accountId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    const audience = await this.audienceOf(this.prisma, accountId);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.name, c.from_date, c.to_date, c.question_plan,
        GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (c.from_date - ${NOW}))))::int AS starts_in,
        FLOOR(EXTRACT(EPOCH FROM (c.to_date - ${NOW})))::int AS window_left
      FROM campaigns c
      WHERE c.arena_type = ${kind} AND c.status = ${CAMPAIGN_STATUS.published} AND c.to_date > ${NOW} AND ${audienceOf(audience)}
      ORDER BY c.from_date <= ${NOW} DESC, c.to_date, c.id`;
    const ids = rows.map((r) => BigInt(r.id));
    await this.settleOpen(arena, accountId, ids);
    const sessions = ids.length
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT DISTINCT ON (s.campaign_id) s.id, s.campaign_id, s.status, ${ENDED_REASON} AS ended_reason, s.flow_version
          FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id
          WHERE s.account_id = ${accountId} AND s.campaign_id = ANY(${ids}::bigint[]) ORDER BY s.campaign_id, s.id DESC`
      : [];
    const sessionOf = new Map(sessions.map((s) => [String(s.campaign_id), s]));
    const sponsorsOf = await this.sponsors.ofCampaigns(ids, kind);
    const access = await this.access(kind, accountId);
    return {
      access,
      campaigns: rows.map((r) => {
        const s = sessionOf.get(String(r.id));
        const live = r.starts_in === 0;
        const plan = readStoredPlan(r.question_plan);
        return {
          id: Number(r.id),
          name: r.name,
          state: live ? 'live' : 'upcoming',
          fromDate: r.from_date.toISOString(),
          toDate: r.to_date.toISOString(),
          startsInSeconds: r.starts_in,
          windowRemainingSeconds: Math.max(0, r.window_left),
          questionCount: plan?.slots.length ?? CAMPAIGN_QUESTION_COUNT,
          timeLimitSeconds: CAMPAIGN_TIME_LIMIT_SECONDS,
          sponsors: sponsorsOf.get(String(r.id)) ?? [],
          attempt: s ? { sessionId: Number(s.id), status: ARENA_STATUS_NAME[s.status] ?? 'exited', endedReason: s.ended_reason ?? null, completed: s.status === ARENA_STATUS.completed } : null,
          canStart: live && !s && access.canEnter,
          canResume: !!s && s.status === ARENA_STATUS.started && s.flow_version === CAMPAIGN_FLOW_VERSION,
        };
      }),
    };
  }

  // ------------------------------------------------------------------ sessions

  /**
   * Enters the campaign: resumes the student's session while both clocks still run, or creates the one session with the
   * campaign's questions (its frozen plan; one is frozen now for a campaign that has none, e.g. published by Rails) and
   * takes the entry: the joining XP, and a free entry for a Periodic Arena student without subscription. Checked in this
   * order, nothing created or used before all pass: the campaign is live (CAMPAIGN_NOT_AVAILABLE with the countdown when
   * not started), not attempted (ALREADY_ATTEMPTED), questions can be made (availability NO_QUESTIONS, session null), the
   * entry (PAYMENT_REQUIRED, with the access state).
   */
  async start(kind: ArenaKind, accountId: bigint, campaignId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    this.secret(arena);
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        // Two taps, two devices, two campaigns at once: serialised per student (free entries are counted per student).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`campaign-arena:${accountId}`}))`;
        const audience = await this.audienceOf(tx, accountId);
        const [campaign] = await tx.$queryRaw<Row[]>`
          SELECT c.id, c.status, c.lesson_ids::text[] AS lesson_ids, c.question_plan, c.from_date,
            (c.from_date <= ${NOW}) AS begun, (c.to_date > ${NOW}) AS before_end,
            GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (c.from_date - ${NOW}))))::int AS starts_in
          FROM campaigns c
          WHERE c.id = ${campaignId} AND c.arena_type = ${kind} AND c.status <> ${CAMPAIGN_STATUS.draft} AND ${audienceOf(audience)}`;
        if (!campaign) throw notFound(`${arena.label} competition`);

        const [existing] = await tx.$queryRaw<{ id: bigint; flow_version: number | null }[]>`
          SELECT id, flow_version FROM arena_sessions WHERE account_id = ${accountId} AND campaign_id = ${campaignId} ORDER BY id DESC LIMIT 1`;
        if (existing) {
          if (existing.flow_version !== CAMPAIGN_FLOW_VERSION) return { attempted: { id: existing.id, reason: null as string | null } };
          const s = await this.settle(tx, await this.ownSession(tx, arena, accountId, existing.id, true));
          if (s.status !== ARENA_STATUS.started) return { attempted: { id: s.id, reason: s.ended_reason } };
          await tx.$executeRaw`UPDATE arena_sessions SET paused_at = NULL, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${s.id}`;
          return { sessionId: s.id, resumed: true, available: true };
        }

        const reason = campaign.status === CAMPAIGN_STATUS.closed ? 'closed' : !campaign.begun ? 'not_started' : !campaign.before_end ? 'ended' : null;
        if (reason) return { notAvailable: { reason, startsIn: campaign.starts_in as number, startsAt: (campaign.from_date as Date).toISOString() } };

        const plan = await this.planOf(tx, campaign);
        if (!plan) return { sessionId: null, resumed: false, available: false };

        const access = await this.access(kind, accountId, tx);
        if (!access.canEnter) return { payment: access };

        const contents = new Map((await loadExercisesByIds(tx, [...new Set(plan.slots.map((s) => BigInt(s.exerciseId)))], audience.language)).map((c) => [c.exerciseId, c]));
        const questions = planSlots(plan.slots.map((s) => contents.get(s.exerciseId) ?? null), rngOf(randomInt(1, 2 ** 31 - 1)));
        if (!questions.length) return { sessionId: null, resumed: false, available: false };
        const lessonOf = new Map(plan.slots.map((s) => [s.exerciseId, s.lessonId]));

        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO arena_sessions (account_id, campaign_id, arena_type, status, started_at, total_questions, shadow_unlocked, free_arena_pass,
                                      created_at, updated_at, flow_version, language_id, last_activity_at)
          VALUES (${accountId}, ${campaignId}, ${arena.arenaType}, ${ARENA_STATUS.started}, ${NOW}, 0, false, ${access.usesFreeEntry},
                  ${NOW}, ${NOW}, ${CAMPAIGN_FLOW_VERSION}, ${audience.language}, ${NOW})
          RETURNING id`;
        for (const [index, q] of questions.entries()) {
          const versionId = await this.versions.idFor(tx, 'exercise', q.content.exerciseId, audience.language ?? 0n, q.content);
          await tx.$executeRaw`
            INSERT INTO arena_session_items (arena_session_id, position, lesson_id, micro_lesson_id, exercise_id, content_version_id, seed, generated)
            VALUES (${session.id}, ${index + 1}, ${lessonOf.get(q.content.exerciseId) ?? 0}, ${q.content.microLessonId}, ${q.content.exerciseId},
                    ${versionId}, ${q.seed}, ${q.generated ? JSON.stringify(q.generated) : null}::jsonb)`;
        }
        // The entry: a free Periodic entry (Rails increment_freemium_attempt!, never for a subscriber), then the joining XP.
        if (access.usesFreeEntry) {
          await tx.$executeRaw`UPDATE accounts SET freemium_arena_attempts_count = COALESCE(freemium_arena_attempts_count, 0) + 1, updated_at = ${NOW} WHERE id = ${accountId}`;
        }
        await this.xp.award(
          tx,
          accountId,
          arena.entryKey,
          { source_type: 'ArenaSession', source_id: Number(session.id), competition_type: arena.competitionType, campaign_id: Number(campaignId), source: 'app_v2' },
          null,
        );
        return { sessionId: session.id, resumed: false, available: true };
      },
      { timeout: 30_000 },
    );
    if ('attempted' in outcome && outcome.attempted) {
      throw new AppError(409, 'ALREADY_ATTEMPTED', `You have already played this ${arena.label} competition: it can be played only once.`, {
        sessionId: [String(outcome.attempted.id)],
        ...(outcome.attempted.reason ? { endedReason: [outcome.attempted.reason] } : {}),
      });
    }
    if ('notAvailable' in outcome && outcome.notAvailable) {
      const n = outcome.notAvailable;
      throw new AppError(409, 'CAMPAIGN_NOT_AVAILABLE', n.reason === 'not_started' ? `This ${arena.label} competition has not started yet.` : `This ${arena.label} competition has ended.`, {
        reason: [n.reason],
        ...(n.reason === 'not_started' ? { startsInSeconds: [String(n.startsIn)], startsAt: [n.startsAt] } : {}),
      });
    }
    if ('payment' in outcome && outcome.payment) {
      const p = outcome.payment;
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

  /** Pause: the stretch on screen is credited and the session marked paused; the two clocks do NOT stop. */
  async pause(kind: ArenaKind, accountId: bigint, sessionId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    return this.prisma.$transaction(async (tx) => {
      const session = await this.settle(tx, await this.ownSession(tx, arena, accountId, sessionId, true));
      if (session.status === ARENA_STATUS.started && !session.paused_at) {
        await this.creditCurrent(tx, sessionId, stretchOf(deadlineOf(session)));
        await tx.$executeRaw`UPDATE arena_sessions SET paused_at = ${NOW}, last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      }
      const now = await this.ownSession(tx, arena, accountId, sessionId);
      return this.summary(now, await this.items(tx, sessionId));
    });
  }

  /** Leave for good: answers and XP stay; it is not completed and can't be played again. */
  async exit(kind: ArenaKind, accountId: bigint, sessionId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    return this.prisma.$transaction(async (tx) => {
      const session = await this.ownSession(tx, arena, accountId, sessionId, true);
      if (session.status !== ARENA_STATUS.started) throw sessionClosed(arena, session);
      const d = deadlineOf(session);
      await endArenaSession(tx, sessionId, endOf(d) ?? 'exited', stretchOf(d));
      const done = await this.ownSession(tx, arena, accountId, sessionId);
      return this.summary(done, await this.items(tx, sessionId));
    });
  }

  // ------------------------------------------------------------------ exercises

  /**
   * One action on the current question. The clocks first: past the 5 minutes the action is not taken (`time_up`), past the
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

      const d = deadlineOf(session);
      const end = endOf(d);
      if (end) {
        await endArenaSession(tx, sessionId, end, stretchOf(d));
        const ended = await this.ownSession(tx, arena, accountId, sessionId);
        const all = await this.items(tx, sessionId);
        const target = all.find((i) => !CLOSED.has(i.state) && rows.some((r) => r.id === i.id)) ?? all.find((i) => i.id === rows[rows.length - 1].id)!;
        const content = target.generated ?? (await this.versions.get<ExerciseContent>(tx, [target.content_version_id])).get(String(target.content_version_id))!;
        const response: Row = {
          result: end === 'time_limit' ? 'time_up' : 'campaign_ended',
          exercise: this.state(target, this.keys(arena, target, content)),
          xpAwarded: 0,
          xpCredited: 0,
          session: this.summary(ended, all),
        };
        await saveNotTaken(tx, TABLES, target, target.time_spent_seconds, body.requestId, fingerprint, response);
        return response;
      }
      if (session.paused_at) throw new AppError(409, 'SESSION_PAUSED', `This ${arena.label} competition is paused: open it again (start) to continue. Its time keeps running.`);
      const all = await this.items(tx, sessionId);
      const item = currentOf(all, rows);

      const content = item.generated ?? (await this.versions.get<ExerciseContent>(tx, [item.content_version_id])).get(String(item.content_version_id))!;
      const keys = this.keys(arena, item, content);
      const next: ItemRow = { ...item, time_spent_seconds: item.time_spent_seconds + stretchOf(d) };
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
        }));
        next.xp_awarded = award.baseXp;
      }

      const merged = all.map((i) => (i.id === item.id ? next : i));
      if (CLOSED.has(next.state) && merged.every((i) => CLOSED.has(i.state))) {
        await tx.$executeRaw`
          UPDATE arena_sessions SET status = ${ARENA_STATUS.completed}, completed_at = ${NOW}, ended_reason = 'completed', paused_at = NULL, updated_at = ${NOW}
          WHERE id = ${sessionId} AND status = ${ARENA_STATUS.started}`;
        await afterSessionEnded(tx, 'arena', sessionId);
      }
      await tx.$executeRaw`UPDATE arena_sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ${sessionId}`;
      const after = await this.ownSession(tx, arena, accountId, sessionId);

      const response: Row = {
        result,
        exercise: this.state(next, keys),
        xpAwarded: award.baseXp,
        xpCredited: award.creditedXp,
        ...extra,
        session: this.summary(after, merged),
      };
      await saveItem(tx, TABLES, item, next, award, attemptId, action, body.requestId, fingerprint, response);
      return response;
    });
  }

  // ------------------------------------------------------------------ leaderboard

  /**
   * The campaign's leaderboard, as Rails ranks it (BuildCampaignLeaderboardsWorker): the XP of the answers (sum of
   * arena_attempts.xp_earned; the joining XP does not count), then the time (lowest first). Live while the campaign runs;
   * once Rails finalized it (campaign_leaderboards), those rows. The top 50 and the student's own row.
   */
  async leaderboard(kind: ArenaKind, accountId: bigint, campaignId: bigint) {
    const arena = ARENAS[kind];
    await this.ready(arena);
    const audience = await this.audienceOf(this.prisma, accountId);
    const [c] = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.name, c.status, c.leaderboard_finalized, (c.to_date <= ${NOW}) AS ended FROM campaigns c
      WHERE c.id = ${campaignId} AND c.arena_type = ${kind} AND c.status <> ${CAMPAIGN_STATUS.draft}
        AND (${audienceOf(audience)} OR EXISTS (SELECT 1 FROM arena_sessions s WHERE s.campaign_id = c.id AND s.account_id = ${accountId}))`;
    if (!c) throw notFound(`${arena.label} competition`);
    const finalized = !!c.leaderboard_finalized;
    const ranked = finalized
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT l.account_id, l.xp::int AS xp, l.ranking::int AS rank,
            (SELECT COALESCE(SUM(t.time_taken_in_seconds), 0)::int FROM arena_attempts t JOIN arena_sessions s ON s.id = t.arena_session_id
              WHERE s.campaign_id = l.campaign_id AND s.account_id = l.account_id) AS time_seconds
          FROM campaign_leaderboards l WHERE l.campaign_id = ${campaignId} ORDER BY l.ranking, l.account_id`
      : await this.prisma.$queryRaw<Row[]>`
          SELECT account_id, xp, time_seconds, (ROW_NUMBER() OVER (ORDER BY xp DESC, time_seconds ASC, account_id))::int AS rank FROM (
            SELECT s.account_id, COALESCE(SUM(t.xp_earned), 0)::int AS xp, COALESCE(SUM(t.time_taken_in_seconds), 0)::int AS time_seconds
            FROM arena_attempts t JOIN arena_sessions s ON s.id = t.arena_session_id
            WHERE s.campaign_id = ${campaignId} GROUP BY s.account_id) x
          ORDER BY rank`;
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
        xp: Number(r.xp),
        timeSeconds: Number(r.time_seconds),
        time: formatTime(Number(r.time_seconds)),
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

  private async settle(tx: Tx, s: SessionRow): Promise<SessionRow> {
    if (s.status !== ARENA_STATUS.started) return s;
    const d = deadlineOf(s);
    const end = endOf(d);
    if (!end) return s;
    await endArenaSession(tx, s.id, end, stretchOf(d));
    return this.ownSession(tx, ARENAS[s.arena_type === ARENAS.special.arenaType ? 'special' : 'periodic'], s.account_id, s.id);
  }

  /** The student's open sessions of this arena (list): ended when past a clock. */
  private async settleOpen(arena: ArenaInfo, accountId: bigint, campaignIds: bigint[]) {
    await this.prisma.$transaction(async (tx) => {
      const open = await tx.$queryRaw<SessionRow[]>`
        SELECT ${sessionColumns(arena)} FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id
        WHERE s.account_id = ${accountId} AND s.arena_type = ${arena.arenaType} AND s.status = ${ARENA_STATUS.started} AND s.flow_version = ${CAMPAIGN_FLOW_VERSION}
          AND (c.status = ${CAMPAIGN_STATUS.closed} OR s.started_at + ${LIMIT} <= ${NOW} OR c.to_date <= ${NOW} OR s.campaign_id = ANY(${campaignIds}::bigint[]))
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
      xpEarned: entryXp + answersXp,
      xp: { entry: entryXp, answers: answersXp, total: entryXp + answersXp },
      progress: progressOf(items),
      timeLimitSeconds: CAMPAIGN_TIME_LIMIT_SECONDS,
      remainingSeconds: started ? remainingOf(deadlineOf(session)) : 0,
      endsAt: session.ends_at?.toISOString() ?? null,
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
