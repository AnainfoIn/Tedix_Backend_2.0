import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { baseAvatar } from './base-avatar';
import { ACCESSORY_CLASS, OFFERED } from './banana-draw';

type Row = Record<string, any>;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * Banana Rewards: the accessories, the claim of one with a banana (drawn when a Lesson completes, banana-draw.ts) and the one the
 * avatar wears. A claimed accessory is the student's for good, also when an admin switches it off. No XP is involved.
 */
@Injectable()
export class BananaRewardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private async ready() {
    if (!(await hasDbChange(this.prisma, 'bananaRewards'))) {
      throw new AppError(503, 'NEEDS_DB_CHANGE', 'Banana Rewards need database change 027 (avatar_accessories, banana_rewards).');
    }
  }

  /** What the admin offers now, plus what the student has. */
  async accessories(accountId: bigint) {
    await this.ready();
    const list = await this.load(accountId);
    return { summary: { claimed: list.filter((a) => a.claimed).length, total: list.length }, baseAvatar: baseAvatar(), accessories: list };
  }

  /**
   * Gives one accessory for an open banana. The account row is locked, as when a banana is drawn: two taps or two devices give
   * one accessory. The accessory row is held too, so an admin cannot delete or switch it off in between.
   */
  async claim(accountId: bigint, rewardId: bigint, accessoryId: number) {
    await this.ready();
    const newlyClaimed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
      const [banana] = await tx.$queryRaw<Row[]>`SELECT id, accessory_id, claimed_at, expired_at FROM banana_rewards WHERE id = ${rewardId} AND account_id = ${accountId}`;
      if (!banana) throw new AppError(404, 'NOT_FOUND', 'Banana reward not found');
      if (banana.claimed_at) {
        if (Number(banana.accessory_id) === accessoryId) return false;
        throw new AppError(409, 'BANANA_ALREADY_USED');
      }
      if (banana.expired_at) throw new AppError(409, 'BANANA_EXPIRED');
      const [accessory] = await tx.$queryRaw<Row[]>`
        SELECT c.id, ${OFFERED} AS offered, EXISTS (SELECT 1 FROM banana_rewards b WHERE b.account_id = ${accountId} AND b.accessory_id = c.id) AS owned
        FROM avatar_accessories c WHERE c.id = ${accessoryId} FOR SHARE OF c`;
      if (accessory?.owned) throw new AppError(409, 'ACCESSORY_ALREADY_CLAIMED');
      if (!accessory?.offered) throw new AppError(404, 'NOT_FOUND', 'Accessory not found');
      await tx.$executeRaw`UPDATE banana_rewards SET accessory_id = ${accessoryId}, claimed_at = ${NOW}, updated_at = ${NOW} WHERE id = ${rewardId}`;
      return true;
    });
    const { summary, accessories } = await this.accessories(accountId);
    return { newlyClaimed, accessory: accessories.find((a) => a.id === accessoryId)!, summary };
  }

  /** Puts a claimed accessory on the avatar instead of the one worn, or takes it off (null). */
  async wear(accountId: bigint, accessoryId: number | null) {
    await this.ready();
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
      if (accessoryId !== null) {
        const [own] = await tx.$queryRaw<Row[]>`SELECT id FROM banana_rewards WHERE account_id = ${accountId} AND accessory_id = ${accessoryId}`;
        if (!own) throw new AppError(409, 'ACCESSORY_NOT_CLAIMED');
      }
      // First off, then on: the database allows one worn accessory.
      await tx.$executeRaw`UPDATE banana_rewards SET worn = false, updated_at = ${NOW} WHERE account_id = ${accountId} AND worn AND accessory_id IS DISTINCT FROM ${accessoryId}::bigint`;
      if (accessoryId !== null) await tx.$executeRaw`UPDATE banana_rewards SET worn = true, updated_at = ${NOW} WHERE account_id = ${accountId} AND accessory_id = ${accessoryId} AND NOT worn`;
    });
    return { accessory: await this.worn(accountId) };
  }

  /** The accessory the avatar wears (GET /me); null before change 027. */
  async worn(accountId: bigint) {
    if (!(await hasDbChange(this.prisma, 'bananaRewards'))) return null;
    return (await this.load(accountId, true))[0] ?? null;
  }

  private async load(accountId: bigint, wornOnly = false) {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT c.id, c.name, c.label, c.overlay_x::float8 AS x, c.overlay_y::float8 AS y, c.overlay_width::float8 AS width, c.overlay_rotation::float8 AS rotation, b.claimed_at, COALESCE(b.worn, false) AS worn
      FROM avatar_accessories c LEFT JOIN banana_rewards b ON b.accessory_id = c.id AND b.account_id = ${accountId}
      WHERE ${wornOnly ? Prisma.sql`b.worn` : Prisma.sql`b.id IS NOT NULL OR (${OFFERED})`} ORDER BY c.position, c.id`;
    const files = await this.storage.filesForMany(ACCESSORY_CLASS, rows.map((r) => r.id as bigint), ['image', 'overlay_image']);
    return rows.map((r) => {
      const f = files.get(String(r.id));
      return {
        id: Number(r.id),
        name: r.name as string,
        label: (r.label as string | null) || null,
        imageUrl: f?.image?.url ?? null,
        overlay: { imageUrl: f?.overlay_image?.url ?? null, x: r.x as number, y: r.y as number, width: r.width as number, rotation: r.rotation as number },
        claimed: r.claimed_at !== null,
        claimedAt: (r.claimed_at as Date | null)?.toISOString() ?? null,
        worn: r.worn as boolean,
      };
    });
  }
}
