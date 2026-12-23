import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { bananaOdds } from './banana-rewards.rules';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
const logger = new Logger('BananaRewards');
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/** record_type of the accessories' images in Active Storage. */
export const ACCESSORY_CLASS = 'AvatarAccessory';

export interface BananaReward {
  id: number;
}

/** Tests replace `pick`: a whole number from 0 (included) to `max` (not included). 0 is a banana. */
export const bananaRandom = { pick: (max: number) => randomInt(max) };

/** An accessory (alias c) the app can offer: active, with both images (an upload that failed leaves one without). */
export const OFFERED = Prisma.sql`c.active AND (SELECT COUNT(DISTINCT f.name) FROM active_storage_attachments f
  WHERE f.record_type = ${ACCESSORY_CLASS} AND f.record_id = c.id AND f.name IN ('image', 'overlay_image')) = 2`;

/** Accessories offered that the account does not have yet. */
const claimable = (accountId: bigint) => Prisma.sql`
  SELECT 1 FROM avatar_accessories c WHERE ${OFFERED} AND NOT EXISTS (SELECT 1 FROM banana_rewards b WHERE b.account_id = ${accountId} AND b.accessory_id = c.id)`;

/**
 * After a Lesson was completed (LessonService only: no other flow gives bananas), in the same transaction, once per session: the
 * banana the student ignored expires, then a new one is drawn. Every completed attempt counts, also of the same lesson. Never for a
 * guest or an account without a profile, nor when there is nothing left to claim.
 * Behind a savepoint, like the streak: a failure is logged and undone and gives no banana; the lesson still completes.
 */
export async function drawBanana(tx: Tx, accountId: bigint, sessionId: bigint): Promise<BananaReward | null> {
  if (!(await hasDbChange(tx as unknown as PrismaService, 'bananaRewards'))) return null;
  await tx.$executeRaw`SAVEPOINT banana_reward`;
  try {
    const id = await draw(tx, accountId, sessionId);
    await tx.$executeRaw`RELEASE SAVEPOINT banana_reward`;
    return id == null ? null : { id: Number(id) };
  } catch (e) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT banana_reward`;
    logger.error(`No banana drawn for account ${accountId}, lesson session ${sessionId}: ${(e as Error).message}`);
    return null;
  }
}

async function draw(tx: Tx, accountId: bigint, sessionId: bigint): Promise<bigint | null> {
  // The account row, as every XP award and claim: two lessons completed at once, or a claim, go one after the other.
  const [student] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT (a.activated IS TRUE AND EXISTS (SELECT 1 FROM bx_block_profile_profiles p WHERE p.account_id = a.id)) AS ok
    FROM accounts a WHERE a.id = ${accountId} FOR UPDATE`;
  await tx.$executeRaw`UPDATE banana_rewards SET expired_at = ${NOW}, updated_at = ${NOW} WHERE account_id = ${accountId} AND claimed_at IS NULL AND expired_at IS NULL`;
  if (!student?.ok) return null;
  // Completed attempts since the last banana (the first time: since there are accessories), this one included.
  const [n] = await tx.$queryRaw<{ left: boolean; lessons: number }[]>`
    SELECT EXISTS (${claimable(accountId)}) AS left,
      (SELECT COUNT(*)::int FROM lesson_sessions s WHERE s.account_id = ${accountId} AND s.status = 1 AND s.completed_at > COALESCE(
        (SELECT MAX(b.created_at) FROM banana_rewards b WHERE b.account_id = ${accountId}), (SELECT MIN(c.created_at) AT TIME ZONE 'UTC' FROM avatar_accessories c))) AS lessons`;
  if (!n?.left || bananaRandom.pick(bananaOdds(n.lessons)) !== 0) return null;
  const [row] = await tx.$queryRaw<{ id: bigint }[]>`
    INSERT INTO banana_rewards (account_id, lesson_session_id, created_at, updated_at) VALUES (${accountId}, ${sessionId}, ${NOW}, ${NOW}) RETURNING id`;
  return row.id;
}

/** The banana of a completed lesson session while it can still be claimed (the result screen opened again), else null. */
export async function openBanana(db: Db, accountId: bigint, sessionId: bigint): Promise<BananaReward | null> {
  if (!(await hasDbChange(db as unknown as PrismaService, 'bananaRewards'))) return null;
  const [row] = await db.$queryRaw<{ id: bigint }[]>`
    SELECT b.id FROM banana_rewards b WHERE b.lesson_session_id = ${sessionId} AND b.account_id = ${accountId} AND b.claimed_at IS NULL AND b.expired_at IS NULL
      AND EXISTS (${claimable(accountId)})`;
  return row ? { id: Number(row.id) } : null;
}
