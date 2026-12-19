import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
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
 * The XP a boost (booster or Shield) multiplies: what a student earns by learning and competing. An award with any other key
 * is credited as it is, so a new kind of reward is never boosted by accident. XP given outside this service (the 50 XP instead
 * of a Shadow, monthly, campaign and TIP prizes) is never boosted either, as in Rails.
 */
export const BOOSTED_XP_KEYS: ReadonlySet<string> = new Set(Object.values(XP_KEYS));
const BOOSTER_MULTIPLIER = 2;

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
 * The only place lesson XP is awarded. Same rules as the Rails AccountsEventPoint callbacks:
 * positive XP doubled while a booster runs, then multiplied by the active shield; negative XP capped
 * at the current total; accounts.total_xp (never below 0) and learning_premium (1000+) updated.
 * Runs inside the caller's transaction and locks the account row (as Rails `with_lock`), so an award
 * and the state change that earned it are saved together or not at all.
 */
@Injectable()
export class XpService {
  private readonly logger = new Logger('Xp');

  /**
   * `description` null: the event's own description (what Rails writes for lesson answers). `creditOf`: how much of the
   * event's XP reaches the account (the arenas credit only what improves the student's best attempt), before booster and
   * shield; `baseXp` stays the event's XP. Nothing to credit: no event row, the account is untouched.
   */
  async award(tx: Db, accountId: bigint, key: string, metadata: Record<string, unknown>, description: string | null, creditOf?: (baseXp: number) => number): Promise<XpAward> {
    const [event] = await tx.$queryRaw<{ id: bigint; xp: number | null; description: string | null }[]>`
      SELECT id, xp, description FROM bx_block_educational_gamification_event_points WHERE key = ${key} ORDER BY id LIMIT 1`;
    if (!event) {
      this.logger.error(`EventPoint missing: ${key}`);
      return NONE;
    }
    const [account] = await tx.$queryRaw<{ total_xp: number | null }[]>`SELECT total_xp FROM accounts WHERE id = ${accountId} FOR UPDATE`;
    if (!account) return NONE;
    const baseXp = event.xp ?? 0;
    let xp = creditOf ? creditOf(baseXp) : baseXp;
    if (creditOf && xp <= 0) return { ...NONE, baseXp };
    let boosterId: bigint | null = null;
    const meta: Record<string, unknown> = { ...metadata };
    if (xp > 0 && BOOSTED_XP_KEYS.has(key)) {
      // One award gets ONE boost: with a booster (x2) and an activated Shield both running, the higher multiplier counts (the
      // Shield when equal), never one on top of the other. The event row keeps the credited XP in `xp` and, when boosted,
      // `base_xp`, `xp_multiplier`, `boost` (and the Shield) in its metadata.
      const [booster] = await tx.$queryRaw<{ id: bigint }[]>`
        SELECT id FROM bx_block_educational_gamification_accounts_boosters
        WHERE account_id = ${accountId} AND start_time <= (now() AT TIME ZONE 'UTC') AND end_time >= (now() AT TIME ZONE 'UTC')
        ORDER BY id DESC LIMIT 1`;
      const [shield] = await tx.$queryRaw<{ id: bigint; shield_id: bigint; multiplier: number | null }[]>`
        SELECT a.id, a.shield_id, ${SHIELD_MULTIPLIER} AS multiplier FROM account_shields a JOIN shields s ON s.id = a.shield_id
        WHERE a.account_id = ${accountId} AND ${SHIELD_RUNNING}
        ORDER BY a.id LIMIT 1`;
      const shieldMultiplier = shield?.multiplier ?? 1;
      const multiplier = Math.max(shieldMultiplier, booster ? BOOSTER_MULTIPLIER : 1);
      if (multiplier > 1) {
        const byShield = shieldMultiplier === multiplier;
        xp *= multiplier;
        Object.assign(meta, { base_xp: baseXp, xp_multiplier: multiplier, boost: byShield ? 'shield' : 'booster' });
        if (byShield) Object.assign(meta, { shield_id: Number(shield.shield_id), account_shield_id: Number(shield.id) });
        else boosterId = booster.id;
      }
    } else if (xp < 0) {
      const available = account.total_xp ?? 0;
      if (available <= 0) return { ...NONE, baseXp };
      if (available < -xp) {
        meta.capped_from = xp;
        xp = -available;
      }
    }
    const [row] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO bx_block_educational_gamification_accounts_event_points
        (account_id, event_point_id, accounts_booster_id, xp, description, metadata, created_at, updated_at)
      VALUES (${accountId}, ${event.id}, ${boosterId}, ${xp}, ${description ?? event.description}, ${JSON.stringify(meta)}::jsonb,
              (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
      RETURNING id`;
    await tx.$executeRaw`
      UPDATE accounts SET
        total_xp = GREATEST(COALESCE(total_xp, 0) + ${xp}, 0),
        learning_premium = GREATEST(COALESCE(total_xp, 0) + ${xp}, 0) >= 1000,
        updated_at = (now() AT TIME ZONE 'UTC')
      WHERE id = ${accountId}`;
    return { baseXp, creditedXp: xp, accountsEventPointId: row.id };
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
