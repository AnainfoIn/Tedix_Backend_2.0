import { hasDbChange } from '../common/db-changes';
import { PrismaService } from '../prisma/prisma.service';

const ASK_AGAIN_MS = 30_000;
let missingUntil = 0;

/**
 * db change 038 is there and the API may write its tables. "Yes" is remembered for good, "no" for half a minute: many flows ask, inside their own
 * transaction, and must not each ask the database again.
 */
export async function notificationsReady(prisma: Pick<PrismaService, '$queryRawUnsafe'>): Promise<boolean> {
  if (Date.now() < missingUntil) return false;
  const ok = await hasDbChange(prisma, 'notifications');
  if (!ok && process.env.NODE_ENV !== 'test') missingUntil = Date.now() + ASK_AGAIN_MS;
  return ok;
}
