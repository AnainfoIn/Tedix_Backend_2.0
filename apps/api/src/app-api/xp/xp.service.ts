import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NotificationsService } from '../../notifications/notifications.service';
import { AppError } from '../common/app-error';
import { LEARNING_PREMIUM_XP } from '../entitlements/entitlements.rules';
import { SHIELD_MULTIPLIER, SHIELD_RUNNING } from './shield-boost';

type Db = Prisma.TransactionClient;

/** XP keys of the lesson flow (bx_block_educational_gamification_event_points.key). */
export const XP_KEYS = {
  correctFirstAttempt: 'lesson_question_correct_first_attempt',
  correctAfterRetry: 'lesson_question_correct_after_retry',
  microLessonSummaryViewed: 'lesson_ml_summary_viewed',
  // Competitions (Rails realigned Puzzle Mix to these keys, metadata competition_type: puzzle_mix): 10 and 5 XP.
  competitionCorrectFirstAttempt: 'competition_question_correct_first_attempt',
  competitionCorrectAfterRetry: 'competition_question_correct_after_retry',
  /** Training Arena joining XP (Rails ArenaSession ENTRY_EVENT_KEYS['training']). */
  trainingCompetitionJoined: 'training_competition_joined',
  /** Periodic / Special Arena joining XP (Rails ArenaSession ENTRY_EVENT_KEYS['periodic'] / ['special']). */
  periodicCompetitionJoined: 'main_stage_competition_joined',
  specialCompetitionJoined: 'special_arena_competition_joined',
} as const;

/**
 * The XP an active Shield multiplies: what a student earns by learning and competing. An award with any other key
 * is credited as it is, so a new kind of reward is never boosted by accident. Rewards (`REWARD_XP_KEYS`: the 50 XP instead of
 * a Shadow, monthly, campaign and TIP prizes) are never boosted, and `awardReward` refuses a key of this list.
 */
export const BOOSTED_XP_KEYS: ReadonlySet<string> = new Set(Object.values(XP_KEYS));

/**
 * Rewards: XP given for a result, never multiplied (db/changes/023 creates the events). Each is credited with
 * `XpService.awardReward`, which refuses to credit anything when its event is missing, so no XP reaches an account
 * without a history row. The amount of the three prizes is set per prize (their event `xp` is 0, documentation only).
 */
export const REWARD_XP_KEYS = {
  /** 50 XP instead of a Shadow when every Shadow is already unlocked (the event's XP). */
  shadowFallback: 'shadow_fallback_xp',
  /** A Periodic / Special Arena XP prize (amount of the campaign reward). */
  campaignPrize: 'campaign_reward_xp',
  /** A TIP competition XP prize (amount of the reward). */
  tipPrize: 'tip_reward_xp',
  /** A monthly reward's XP, collected by the student (amount of the allocation). */
  monthlyPrize: 'monthly_reward_xp',
} as const;

/**
 * Reward events whose XP is fixed by the app, not by Admin: the amount the API credits and the texts show (API docs, app
 * copy: "50 XP instead of a Shadow"). The event row holds the same value; Admin › Event Points refuses another one
 * (admin/records/rules/gamification.ts), and the credit uses this value, so the two can never disagree.
 */
export const FIXED_REWARD_XP: Readonly<Record<string, number>> = { [REWARD_XP_KEYS.shadowFallback]: 50 };

/** Reward events whose amount is set on each prize: their event `xp` is not used and stays 0. */
export const PRIZE_XP_KEYS: ReadonlySet<string> = new Set([REWARD_XP_KEYS.campaignPrize, REWARD_XP_KEYS.tipPrize, REWARD_XP_KEYS.monthlyPrize]);

/** Where a reward comes from: kept in the history row (`metadata.source_type`, `source_id`) for audit. */
export interface XpSource {
  type: string;
  id: bigint | number;
}

/** The event's own XP of an accounts_event_points row (alias ap): `xp` is what was credited, boost included. */
export const BASE_XP = Prisma.sql`COALESCE((ap.metadata->>'base_xp')::int, ap.xp)`;

export interface XpAward {
  /** The event's own XP (10, 5, 50): what lesson_attempts.xp_earned and the result screen use. */
  baseXp: number;
  /** What was added to the account, boost included. */
  creditedXp: number;
  accountsEventPointId: bigint | null;
}

const NONE: XpAward = { baseXp: 0, creditedXp: 0, accountsEventPointId: null };

/**
 * The only place XP is awarded, in the whole app (learning, competing, goals, shares, rewards, the inactivity penalty).
 * Same rules as the Rails AccountsEventPoint callbacks:
 * positive XP of a learning/competing key multiplied by the active Shield (the only XP multiplier: Rails boosters are
 * not used by the app and are ignored; accounts_booster_id stays empty); negative XP capped
 * at the current total; accounts.total_xp (never below 0) and learning_premium (1000+) updated.
 * Runs inside the caller's transaction and locks the account row (as Rails `with_lock`), so an award
 * and the state change that earned it are saved together or not at all.
 */
@Injectable()
export class XpService {
  private readonly logger = new Logger('Xp');

  constructor(@Optional() private readonly notifications?: NotificationsService) {}

  /**
   * `description` null: the event's own description (what Rails writes for lesson answers). `creditOf`: how much of the
   * event's XP reaches the account (the arenas credit only what improves the student's best attempt), before the
   * Shield; `baseXp` stays the event's XP. Nothing to credit: no event row, the account is untouched.
   */
  async award(tx: Db, accountId: bigint, key: string, metadata: Record<string, unknown>, description: string | null, creditOf?: (baseXp: number) => number): Promise<XpAward> {
    const event = await this.event(tx, key);
    if (!event) {
      this.logger.error(`EventPoint missing: ${key}`);
      return NONE;
    }
    const [account] = await tx.$queryRaw<{ total_xp: number | null }[]>`SELECT total_xp FROM accounts WHERE id = ${accountId} FOR UPDATE`;
    if (!account) return NONE;
    const baseXp = event.xp ?? 0;
    let xp = creditOf ? creditOf(baseXp) : baseXp;
    if (creditOf && xp <= 0) return { ...NONE, baseXp };
    const meta: Record<string, unknown> = { ...metadata };
    if (xp > 0 && BOOSTED_XP_KEYS.has(key)) {
      // The active Shield's multiplier (the one saved at activation). The history row keeps the credited XP in `xp` and, when
      // multiplied, `base_xp`, `xp_multiplier`, `boost: 'shield'`, `shield_id` and `account_shield_id` in its metadata.
      const [shield] = await tx.$queryRaw<{ id: bigint; shield_id: bigint; multiplier: number | null }[]>`
        SELECT a.id, a.shield_id, ${SHIELD_MULTIPLIER} AS multiplier FROM account_shields a JOIN shields s ON s.id = a.shield_id
        WHERE a.account_id = ${accountId} AND ${SHIELD_RUNNING}
        ORDER BY a.id LIMIT 1`;
      const multiplier = shield?.multiplier ?? 1;
      if (multiplier > 1) {
        xp *= multiplier;
        Object.assign(meta, { base_xp: baseXp, xp_multiplier: multiplier, boost: 'shield', shield_id: Number(shield.shield_id), account_shield_id: Number(shield.id) });
      }
    } else if (xp < 0) {
      const available = account.total_xp ?? 0;
      if (available <= 0) return { ...NONE, baseXp };
      if (available < -xp) {
        meta.capped_from = xp;
        xp = -available;
      }
    }
    const id = await this.credit(tx, accountId, event.id, xp, description ?? event.description, meta);
    return { baseXp, creditedXp: xp, accountsEventPointId: id };
  }

  /**
   * A reward (`REWARD_XP_KEYS`): never multiplied, always with a history row. `amount`: the prize's XP; without it, the
   * event's own XP. The history row keeps `source_type` / `source_id` (the allocation or session it comes from) and
   * `base_xp`. Refuses, so the caller's transaction is undone, when the event is missing (db change 023 not applied) or
   * the amount is not a positive whole number: XP is never credited without history.
   */
  async awardReward(
    tx: Db,
    accountId: bigint,
    key: (typeof REWARD_XP_KEYS)[keyof typeof REWARD_XP_KEYS],
    reward: { source: XpSource; amount?: number; metadata?: Record<string, unknown>; description?: string },
  ): Promise<XpAward> {
    if (BOOSTED_XP_KEYS.has(key)) throw new Error(`XP key ${key} is multiplied: use award()`);
    const event = await this.event(tx, key);
    if (!event) {
      this.logger.error(`EventPoint missing: ${key} (db change 023)`);
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'XP rewards need database change 023 (XP history events).');
    }
    const xp = reward.amount ?? event.xp ?? 0;
    if (!Number.isSafeInteger(xp) || xp <= 0) throw new Error(`XP reward ${key} needs a positive whole amount, got ${xp}`);
    const [account] = await tx.$queryRaw<{ total_xp: number | null }[]>`SELECT total_xp FROM accounts WHERE id = ${accountId} FOR UPDATE`;
    if (!account) throw new Error(`XP reward ${key}: account ${accountId} not found`);
    const meta = { ...(reward.metadata ?? {}), source_type: reward.source.type, source_id: Number(reward.source.id), base_xp: xp };
    const id = await this.credit(tx, accountId, event.id, xp, reward.description ?? event.description, meta);
    return { baseXp: xp, creditedXp: xp, accountsEventPointId: id };
  }

  private async event(tx: Db, key: string) {
    const [event] = await tx.$queryRaw<{ id: bigint; xp: number | null; description: string | null }[]>`
      SELECT id, xp, description FROM bx_block_educational_gamification_event_points WHERE key = ${key} ORDER BY id LIMIT 1`;
    return event ?? null;
  }

  /**
   * The one place XP changes: the history row, then the balance (never below 0) and the Learning premium (1000 XP), in
   * the caller's transaction with the account row locked by the caller. Times are UTC wall clock, as Rails writes them.
   */
  private async credit(tx: Db, accountId: bigint, eventId: bigint, xp: number, description: string | null, meta: Record<string, unknown>) {
    const [row] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO bx_block_educational_gamification_accounts_event_points
        (account_id, event_point_id, xp, description, metadata, created_at, updated_at)
      VALUES (${accountId}, ${eventId}, ${xp}, ${description}, ${JSON.stringify(meta)}::jsonb,
              (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
      RETURNING id`;
    await tx.$executeRaw`
      UPDATE accounts SET
        total_xp = GREATEST(COALESCE(total_xp, 0) + ${xp}, 0),
        learning_premium = GREATEST(COALESCE(total_xp, 0) + ${xp}, 0) >= ${LEARNING_PREMIUM_XP},
        updated_at = (now() AT TIME ZONE 'UTC')
      WHERE id = ${accountId}`;
    await this.tellLearningPremium(tx, accountId, xp);
    return row.id;
  }

  /** XP crossed 1,000. Only without Paid Premium (nothing changes for the others), and each way at most once a month. */
  private async tellLearningPremium(tx: Db, accountId: bigint, xp: number) {
    if (!xp || !(await this.notifications?.ready())) return;
    const [a] = await tx.$queryRaw<{ total: number; paid: boolean; month: string }[]>`
      SELECT COALESCE(total_xp, 0)::int AS total, (payment_premium IS TRUE) AS paid, to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month FROM accounts WHERE id = ${accountId}`;
    const before = a.total - xp;
    const on = a.total >= LEARNING_PREMIUM_XP;
    if (a.paid || on === before >= LEARNING_PREMIUM_XP) return;
    const kind = on ? 'learning_premium_on' : 'learning_premium_off';
    await this.notifications!.add(tx, [{ accountId, kind, key: `${kind}:${accountId}:${a.month}`, data: { xp: a.total } }]);
  }

  /** Whether the account already has an award of this key whose metadata contains `match` (Rails `metadata @>`). */
  async hasAward(tx: Db, accountId: bigint, key: string, match: Record<string, unknown>): Promise<boolean> {
    const [row] = await tx.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM bx_block_educational_gamification_accounts_event_points ap
        JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
        WHERE ap.account_id = ${accountId} AND e.key = ${key} AND ap.metadata @> ${JSON.stringify(match)}::jsonb
      ) AS found`;
    return !!row?.found;
  }
}
