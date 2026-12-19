import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { APP_TIME_ZONE } from '../../common/time-zone';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { safeHtml } from '../info/safe-html';
import { SHIELD_MULTIPLIER, SHIELD_RUNNING } from '../xp/shield-boost';
import { boostStatus, shieldStatus } from './collection.rules';

type Row = Record<string, any>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/** As Rails `now + shield.duration`: calendar days, weeks and months of the application's time zone (India; a month from 31 January ends on the last day of February). */
const RAILS_TIME_ZONE = APP_TIME_ZONE;
const EXPIRY_SWEEP_MS = 5 * 60 * 1000;
const SHIELD = 'BxBlockEducationalGamification::Shield';
const SHADOW = 'BxBlockEducationalGamification::Shadow';
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);

/**
 * The student's Collection: Shields, their Shadows and what is unlocked (Rails ShieldsController / ShadowsController).
 * Locked items are sent without their name, text or image. Shadows are earned elsewhere (ShadowRewardService); written here:
 * the claim of a completed Shield and its one activation (the XP boost itself is applied by XpService).
 */
@Injectable()
export class CollectionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Collection');
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.expireBoosts().catch((e) => this.logger.warn(`Shield expiry: ${(e as Error).message}`)), EXPIRY_SWEEP_MS);
    this.sweeper.unref?.();
  }

  onModuleDestroy() {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  /**
   * Clears `active` on boosts past their end (Rails ExpireAccountShieldsWorker, every 5 minutes). Only tidies the rows: the end
   * of a boost is its `active_until`, checked at every award and read. The times stay, as the record of the activation.
   */
  async expireBoosts(): Promise<number> {
    return this.prisma.$executeRaw`UPDATE account_shields SET active = false, updated_at = ${NOW} WHERE active = true AND active_until <= ${NOW}`;
  }

  /** Active Shields, plus inactive ones the student has or has a Shadow of: what was earned never disappears. */
  async collection(accountId: bigint) {
    const [shields, shadows] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        SELECT s.id, s.name, s.content, COALESCE(s.active, false) AS active, own.id IS NOT NULL AS claimed, own.unlocked_at,
          COALESCE(own.multiplier, s.xp_multiplier) AS multiplier, s.duration_value, s.duration_unit, own.id AS own_id, own.activated_at, own.active_until,
          COALESCE(own.running, false) AS running, COALESCE(CEIL(EXTRACT(EPOCH FROM (own.active_until - ${NOW})))::int, 0) AS remaining
        FROM shields s
        LEFT JOIN LATERAL (
          SELECT a.id, a.unlocked_at, a.activated_at, a.active_until, ${SHIELD_RUNNING} AS running, ${SHIELD_MULTIPLIER} AS multiplier
          FROM account_shields a WHERE a.account_id = ${accountId} AND a.shield_id = s.id ORDER BY a.id LIMIT 1) own ON true
        WHERE s.active = true OR own.id IS NOT NULL OR EXISTS (
          SELECT 1 FROM account_shadows x JOIN shadows sh ON sh.id = x.shadow_id JOIN shadow_categories c ON c.id = sh.shadow_category_id
          WHERE x.account_id = ${accountId} AND c.shield_id = s.id)
        ORDER BY s.created_at ASC, s.id ASC`,
      // The album order is the order Shadows are earned in (ShadowRewardService.unlockNext).
      this.prisma.$queryRaw<Row[]>`
        SELECT sh.id, sh.name, sh.tagline, sh.content, c.id AS category_id, c.name AS category_name, c.shield_id, own.id IS NOT NULL AS unlocked, own.unlocked_at
        FROM shadows sh JOIN shadow_categories c ON c.id = sh.shadow_category_id
        LEFT JOIN LATERAL (SELECT a.id, a.unlocked_at FROM account_shadows a WHERE a.account_id = ${accountId} AND a.shadow_id = sh.id ORDER BY a.id LIMIT 1) own ON true
        ORDER BY c.position ASC, sh.created_at ASC, sh.id ASC`,
    ]);
    // Image links only for what the student has.
    const [shieldImages, shadowImages] = await Promise.all([
      this.images(SHIELD, shields.filter((s) => s.claimed).map((s) => s.id)),
      this.images(SHADOW, shadows.filter((s) => s.unlocked).map((s) => s.id)),
    ]);
    // The one XpService applies (Rails account.active_shield).
    const [running] = shields.filter((s) => s.running).sort((a, b) => Number(a.own_id - b.own_id));
    const list = shields.map((s) => {
      const mine = shadows.filter((x) => x.shield_id === s.id);
      const unlocked = mine.filter((x) => x.unlocked).length;
      return {
        id: Number(s.id),
        name: s.name as string,
        status: shieldStatus({ active: s.active, claimed: s.claimed, totalShadows: mine.length, unlockedShadows: unlocked }),
        progress: { unlocked, total: mine.length },
        unlockedAt: s.claimed ? iso(s.unlocked_at) : null,
        content: s.claimed ? safeHtml(s.content) : null,
        imageUrl: s.claimed ? shieldImages.get(String(s.id)) ?? null : null,
        boost: {
          status: boostStatus({ claimed: s.claimed, activated: !!s.activated_at, running: s.running }),
          canActivate: s.active && s.claimed && !s.activated_at && !running,
          multiplier: s.multiplier as number,
          durationValue: s.duration_value as number,
          durationUnit: s.duration_unit as string,
          activatedAt: iso(s.activated_at),
          activeUntil: iso(s.active_until),
          remainingSeconds: s.running ? (s.remaining as number) : 0,
        },
        shadows: mine.map((x, i) =>
          x.unlocked
            ? {
                id: Number(x.id),
                slot: i + 1,
                unlocked: true as const,
                unlockedAt: iso(x.unlocked_at),
                name: x.name as string,
                tagline: x.tagline as string,
                content: safeHtml(x.content),
                shadowCategoryId: Number(x.category_id),
                shadowCategoryName: x.category_name as string,
                imageUrl: shadowImages.get(String(x.id)) ?? null,
              }
            : { id: Number(x.id), slot: i + 1, unlocked: false as const },
        ),
      };
    });
    const sum = (pick: (s: (typeof list)[number], i: number) => number) => list.reduce((n, s, i) => n + pick(s, i), 0);
    return {
      summary: {
        // The locked Shadows of an inactive Shield can't be unlocked: not in the total.
        shadows: { unlocked: sum((s) => s.progress.unlocked), total: sum((s, i) => (shields[i].active ? s.progress.total : s.progress.unlocked)) },
        shields: { unlocked: list.filter((s) => s.status === 'unlocked').length, total: list.length },
      },
      activeBoost: running
        ? {
            shieldId: Number(running.id),
            name: running.name as string,
            multiplier: running.multiplier as number,
            activatedAt: iso(running.activated_at),
            activeUntil: iso(running.active_until)!,
            remainingSeconds: running.remaining as number,
          }
        : null,
      shields: list,
    };
  }

  /**
   * Claims a Shield whose Shadows are all unlocked (Rails shields/:id/unlock): one account_shields row, not activated, so
   * its XP boost does not start. The account row is locked, as when a Shadow is unlocked: two taps or two devices give one Shield.
   */
  async claimShield(accountId: bigint, shieldId: bigint) {
    const newlyUnlocked = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
      const [s] = await tx.$queryRaw<Row[]>`
        SELECT COALESCE(s.active, false) AS active,
          EXISTS (SELECT 1 FROM account_shields a WHERE a.account_id = ${accountId} AND a.shield_id = s.id) AS claimed,
          (SELECT COUNT(*)::int FROM shadows sh JOIN shadow_categories c ON c.id = sh.shadow_category_id WHERE c.shield_id = s.id) AS total,
          (SELECT COUNT(*)::int FROM shadows sh JOIN shadow_categories c ON c.id = sh.shadow_category_id WHERE c.shield_id = s.id
             AND EXISTS (SELECT 1 FROM account_shadows x WHERE x.account_id = ${accountId} AND x.shadow_id = sh.id)) AS unlocked
        FROM shields s WHERE s.id = ${shieldId}`;
      if (s?.claimed) return false;
      if (!s?.active) throw new AppError(404, 'NOT_FOUND', 'Shield not found');
      if (shieldStatus({ active: true, claimed: false, totalShadows: s.total, unlockedShadows: s.unlocked }) !== 'claimable') {
        throw new AppError(409, 'SHIELD_NOT_COMPLETE', undefined, { shadows: [`${s.unlocked} of ${s.total}`] });
      }
      const added = await tx.$executeRaw`
        INSERT INTO account_shields (account_id, shield_id, unlocked_at, active, created_at, updated_at)
        VALUES (${accountId}, ${shieldId}, ${NOW}, false, ${NOW}, ${NOW}) ON CONFLICT DO NOTHING`;
      return added > 0;
    });
    const { summary, shields } = await this.collection(accountId);
    return { newlyUnlocked, shield: shields.find((s) => s.id === Number(shieldId))!, summary };
  }

  /**
   * Starts the XP boost of a claimed Shield (Rails shields/:id/activate): once per Shield, one Shield at a time. Its
   * account_shields row is the record of the activation: Shield, multiplier, start, end, active. The account row is locked, as for
   * every XP award and claim, so two activations at once (or one during an award) go one after the other.
   */
  async activateShield(accountId: bigint, shieldId: bigint) {
    if (!(await hasDbChange(this.prisma, 'shieldActivations'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Activating a Shield needs database change 016 (account_shields.xp_multiplier).');
    }
    const newlyActivated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
      const [shield] = await tx.$queryRaw<Row[]>`SELECT id FROM shields WHERE id = ${shieldId} AND active = true`;
      if (!shield) throw new AppError(404, 'NOT_FOUND', 'Shield not found');
      const mine = await tx.$queryRaw<Row[]>`
        SELECT a.id, a.shield_id, a.activated_at, a.active_until, ${SHIELD_RUNNING} AS running FROM account_shields a WHERE a.account_id = ${accountId} ORDER BY a.id`;
      const own = mine.find((a) => a.shield_id === shieldId);
      if (!own) throw new AppError(409, 'SHIELD_NOT_CLAIMED');
      if (own.running) return false;
      if (own.activated_at) throw new AppError(409, 'SHIELD_ALREADY_USED', undefined, own.active_until ? { activeUntil: [iso(own.active_until)!] } : undefined);
      const other = mine.find((a) => a.running);
      if (other) throw new AppError(409, 'SHIELD_BOOST_RUNNING', undefined, { shieldId: [String(other.shield_id)], activeUntil: [iso(other.active_until)!] });
      const started = await tx.$executeRaw`
        UPDATE account_shields a SET active = true, activated_at = ${NOW}, xp_multiplier = s.xp_multiplier, updated_at = ${NOW},
          active_until = ((now() AT TIME ZONE ${RAILS_TIME_ZONE}) + make_interval(
            days => CASE s.duration_unit WHEN 'days' THEN s.duration_value ELSE 0 END,
            weeks => CASE s.duration_unit WHEN 'weeks' THEN s.duration_value ELSE 0 END,
            months => CASE s.duration_unit WHEN 'months' THEN s.duration_value ELSE 0 END)) AT TIME ZONE ${RAILS_TIME_ZONE} AT TIME ZONE 'UTC'
        FROM shields s WHERE s.id = a.shield_id AND a.id = ${own.id} AND a.activated_at IS NULL`;
      return started > 0;
    });
    const { activeBoost, shields } = await this.collection(accountId);
    return { newlyActivated, activeBoost, shield: shields.find((s) => s.id === Number(shieldId))! };
  }

  /** Signed image links by record id. */
  private async images(recordType: string, ids: bigint[]): Promise<Map<string, string | null>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.$queryRaw<{ record_id: bigint; blob_id: bigint }[]>`
      SELECT record_id, blob_id FROM active_storage_attachments
      WHERE record_type = ${recordType} AND name = 'image' AND record_id = ANY(${ids}::bigint[]) ORDER BY id`;
    const urls = await this.storage.urlsForBlobs(rows.map((r) => r.blob_id));
    return new Map(rows.map((r) => [String(r.record_id), urls.get(String(r.blob_id)) ?? null]));
  }
}
