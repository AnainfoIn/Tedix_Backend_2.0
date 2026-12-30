import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { safeHtml } from '../info/safe-html';
import { FIXED_REWARD_XP, REWARD_XP_KEYS, XpService, XpSource } from '../xp/xp.service';

type Tx = Prisma.TransactionClient;
type Row = Record<string, any>;

/**
 * XP given instead of a Shadow when the user already has every Shadow (Rails ShadowsController FALLBACK_XP_AMOUNT): fixed at
 * 50, the amount the texts show. Credited with the event `shadow_fallback_xp` (db change 023, same value, locked in Admin).
 */
export const SHADOW_FALLBACK_XP = FIXED_REWARD_XP[REWARD_XP_KEYS.shadowFallback];
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/** The Shadows of the active shields the account does not have yet. */
const notUnlocked = (accountId: bigint) => Prisma.sql`
      FROM shadows s JOIN shadow_categories c ON c.id = s.shadow_category_id JOIN shields sh ON sh.id = c.shield_id
      WHERE sh.active = true AND NOT EXISTS (SELECT 1 FROM account_shadows a WHERE a.account_id = ${accountId} AND a.shadow_id = s.id)`;

export interface ShadowUnlock {
  reward: 'shadow' | 'xp';
  xpAwarded: number;
  totalXp: number | null;
  shadow: Row | null;
}

/**
 * The Shadow reward of a competition run (Puzzle Mix, Training Arena), as Rails ShadowsController#unlock:
 * the next Shadow of the active shields (shields by age, then category position, then Shadow age) that
 * the user does not have yet, or 50 XP when there is none left. The caller checks its own rules (run
 * completed, once per lesson or unit) and marks its session `shadow_unlocked` in the same transaction.
 */
@Injectable()
export class ShadowRewardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly xp: XpService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * Inside the caller's transaction, after its checks. Locks the account row. `source`: the session claimed, kept in the XP
   * history when the reward is XP (never multiplied).
   */
  async unlockNext(tx: Tx, accountId: bigint, source: XpSource): Promise<ShadowUnlock> {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
    const [shadow] = await tx.$queryRaw<Row[]>`
      SELECT s.id, s.name, s.tagline, s.content, s.shadow_category_id, c.name AS category_name ${notUnlocked(accountId)}
      ORDER BY sh.created_at ASC, c.position ASC, s.created_at ASC
      LIMIT 1`;
    if (!shadow) {
      const award = await this.xp.awardReward(tx, accountId, REWARD_XP_KEYS.shadowFallback, { source, amount: SHADOW_FALLBACK_XP, metadata: { source: 'app_v2' } });
      const [a] = await tx.$queryRaw<{ total_xp: number }[]>`SELECT total_xp FROM accounts WHERE id = ${accountId}`;
      return { reward: 'xp', xpAwarded: award.creditedXp, totalXp: a?.total_xp ?? null, shadow: null };
    }
    await tx.$executeRaw`
      INSERT INTO account_shadows (account_id, shadow_id, unlocked_at, active, created_at, updated_at)
      VALUES (${accountId}, ${shadow.id}, ${NOW}, false, ${NOW}, ${NOW})`;
    await this.tellShieldComplete(tx, accountId, BigInt(shadow.shadow_category_id));
    return { reward: 'shadow', xpAwarded: 0, totalXp: null, shadow };
  }

  /** It was the last Shadow of its Shield, and the Shield is not claimed. */
  private async tellShieldComplete(tx: Tx, accountId: bigint, categoryId: bigint) {
    if (!(await this.notifications?.ready())) return;
    const [shield] = await tx.$queryRaw<{ id: bigint; name: string }[]>`
      SELECT sh.id, sh.name FROM shields sh JOIN shadow_categories c ON c.shield_id = sh.id
      WHERE c.id = ${categoryId} AND NOT EXISTS (SELECT 1 FROM account_shields o WHERE o.account_id = ${accountId} AND o.shield_id = sh.id)
        AND NOT EXISTS (SELECT 1 FROM shadows s JOIN shadow_categories k ON k.id = s.shadow_category_id WHERE k.shield_id = sh.id
                        AND NOT EXISTS (SELECT 1 FROM account_shadows a WHERE a.account_id = ${accountId} AND a.shadow_id = s.id))`;
    if (shield) await this.notifications!.add(tx, [{ accountId, kind: 'shield_complete', key: `shield_complete:${shield.id}:${accountId}`, data: { shieldId: Number(shield.id), shield: shield.name } }]);
  }

  /** Whether a claim would still give a Shadow (false: every Shadow is unlocked, a claim gives XP). */
  async anyLeft(db: Tx | PrismaService, accountId: bigint): Promise<boolean> {
    const [row] = await db.$queryRaw<{ left: boolean }[]>`SELECT EXISTS (SELECT 1 ${notUnlocked(accountId)}) AS left`;
    return !!row?.left;
  }

  /** The response of a claim (after the transaction): the Shadow with its image link. */
  async present(out: ShadowUnlock) {
    if (!out.shadow) return { reward: out.reward, xpAwarded: out.xpAwarded, totalXp: out.totalXp, shadow: null };
    const [blob] = await this.prisma.$queryRaw<{ blob_id: bigint }[]>`
      SELECT blob_id FROM active_storage_attachments WHERE record_type = 'BxBlockEducationalGamification::Shadow' AND record_id = ${out.shadow.id} AND name = 'image' LIMIT 1`;
    const urls = blob ? await this.storage.urlsForBlobs([Number(blob.blob_id)]) : new Map<string, string | null>();
    return {
      reward: out.reward,
      xpAwarded: 0,
      totalXp: null,
      shadow: {
        id: Number(out.shadow.id),
        name: out.shadow.name,
        tagline: out.shadow.tagline,
        content: safeHtml(out.shadow.content),
        shadowCategoryId: Number(out.shadow.shadow_category_id),
        shadowCategoryName: out.shadow.category_name,
        imageUrl: blob ? urls.get(String(blob.blob_id)) ?? null : null,
      },
    };
  }
}
