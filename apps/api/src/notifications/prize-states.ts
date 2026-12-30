import { Prisma } from '@prisma/client';
import { hasDbChange } from '../common/db-changes';
import { PrismaService } from '../prisma/prisma.service';
import { competitionPrizeStatus, monthlyPrizeStatus, PrizeStatus } from '../app-api/prizes/prizes.rules';
import { PrizeKey } from './notification-types';

type Db = Prisma.TransactionClient | PrismaService;
type Row = { id: bigint; prizeType: number; status: number | null; xpAmount: number | null; creditedAt?: Date | null; claimedAt?: Date | null; shippedAt?: Date | null; deliveredAt?: Date | null; collectedAt?: Date | null };

export interface PrizeState {
  status: PrizeStatus;
  gift: boolean;
  claimedAt: Date | null;
}

/** The state of prizes, by the app's prize id: the same rules as the prize lists of the app (prizes.rules.ts). A prize that is gone is left out. */
export async function prizeStates(prisma: PrismaService, db: Db, keys: PrizeKey[]): Promise<Map<string, PrizeState>> {
  const out = new Map<string, PrizeState>();
  const idsOf = (sources: string[]) => keys.filter((k) => sources.includes(k.split('-')[0])).map((k) => BigInt(k.split('-')[1]));
  const campaign = idsOf(['periodic', 'special']);
  const tip = idsOf(['tip']);
  const monthly = idsOf(['monthly']);
  const credited = campaign.length || tip.length ? Prisma.raw((await hasDbChange(prisma, 'competitionPrizeClaim')) ? 'credited_at' : 'NULL::timestamp') : Prisma.empty;
  const put = (sources: string[], rows: Row[], statusOf: (r: Row) => PrizeStatus) => {
    const byId = new Map(rows.map((r) => [r.id.toString(), r]));
    for (const k of keys) {
      const [source, id] = k.split('-');
      const r = sources.includes(source) ? byId.get(id) : undefined;
      if (r) out.set(k, { status: statusOf(r), gift: Number(r.prizeType) === 0, claimedAt: r.claimedAt ?? null });
    }
  };
  const columns = Prisma.sql`id, prize_type AS "prizeType", status, xp_amount AS "xpAmount", claimed_at AS "claimedAt"`;
  if (campaign.length) put(['periodic', 'special'], await db.$queryRaw<Row[]>`SELECT ${columns}, ${credited} AS "creditedAt" FROM campaign_reward_allocations WHERE id = ANY(${campaign}::bigint[])`, competitionPrizeStatus);
  if (tip.length) put(['tip'], await db.$queryRaw<Row[]>`SELECT ${columns}, ${credited} AS "creditedAt" FROM tip_competition_reward_allocations WHERE id = ANY(${tip}::bigint[])`, competitionPrizeStatus);
  if (monthly.length) {
    const collected = Prisma.raw((await hasDbChange(prisma, 'monthlyRewardCollect')) ? 'collected_at' : 'NULL::timestamp');
    put(['monthly'], await db.$queryRaw<Row[]>`SELECT ${columns}, shipped_at AS "shippedAt", delivered_at AS "deliveredAt", ${collected} AS "collectedAt" FROM monthly_reward_allocations WHERE id = ANY(${monthly}::bigint[])`, monthlyPrizeStatus);
  }
  return out;
}
