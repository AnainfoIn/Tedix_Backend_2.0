import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { NotificationsService } from '../../notifications/notifications.service';
import { NOTIFICATION_KINDS, prizesOf, show } from '../../notifications/notification-types';
import { prizeStates } from '../../notifications/prize-states';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { listQuery } from './app-notifications.schemas';

/** Rails' notifications.status: 0 unread, 1 read, 2 deleted. */
const DELETED = 2;

/** The student's own list. Rows of the previous app (no kind) and of a kind this version does not know are left out. */
@Injectable()
export class AppNotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  private mine(accountId: bigint): Prisma.Sql {
    return Prisma.sql`n.account_id = ${accountId} AND n.kind = ANY(${NOTIFICATION_KINDS}::text[]) AND n.status IS DISTINCT FROM ${DELETED}`;
  }

  async list(accountId: bigint, q: z.output<typeof listQuery>) {
    if (!(await this.notifications.ready())) return { items: [], page: q.page, perPage: q.perPage, total: 0, hasMore: false, unread: 0 };
    const [counts] = await this.prisma.$queryRaw<{ total: number; unread: number }[]>`
      SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE n.is_read IS NOT TRUE)::int AS unread FROM notifications n WHERE ${this.mine(accountId)}`;
    const rows = await this.prisma.$queryRaw<{ id: bigint; kind: string; data: Record<string, unknown> | null; is_read: boolean | null; created_at: Date }[]>`
      SELECT n.id, n.kind, n.data, n.is_read, n.created_at FROM notifications n WHERE ${this.mine(accountId)} ORDER BY n.id DESC LIMIT ${q.perPage} OFFSET ${(q.page - 1) * q.perPage}`;
    // A button says what can be done now: "Claim prize" until it is claimed.
    const keys = [...new Set(rows.flatMap((r) => prizesOf(r.data)))];
    const states = keys.length ? await prizeStates(this.prisma, this.prisma, keys) : new Map();
    const toClaim = new Set(keys.filter((k) => states.get(k)?.status === 'to_claim'));
    const items = rows.map((r) => {
      const { covers: _covers, ...values } = r.data ?? {};
      return { id: Number(r.id), type: r.kind, ...show(r.kind, r.data, { toClaim })!, read: !!r.is_read, createdAt: r.created_at.toISOString(), values };
    });
    return { items, page: q.page, perPage: q.perPage, total: counts.total, hasMore: q.page * q.perPage < counts.total, unread: counts.unread };
  }

  async unread(accountId: bigint): Promise<{ unread: number }> {
    if (!(await this.notifications.ready())) return { unread: 0 };
    const [r] = await this.prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM notifications n WHERE ${this.mine(accountId)} AND n.is_read IS NOT TRUE`;
    return { unread: r.n };
  }

  /** Again changes nothing. Another student's: not found. */
  async read(accountId: bigint, id: bigint): Promise<{ unread: number }> {
    const ready = await this.notifications.ready();
    const [found] = ready ? await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT n.id FROM notifications n WHERE n.id = ${id} AND ${this.mine(accountId)}` : [];
    if (!found) throw new AppError(404, 'NOT_FOUND', 'This notification does not exist.');
    await this.markRead(accountId, Prisma.sql`n.id = ${id}`);
    return this.unread(accountId);
  }

  async readAll(accountId: bigint): Promise<{ unread: number }> {
    if (await this.notifications.ready()) await this.markRead(accountId, Prisma.sql`true`);
    return this.unread(accountId);
  }

  private markRead(accountId: bigint, which: Prisma.Sql): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE notifications n SET is_read = true, status = 1, read_at = (now() AT TIME ZONE 'UTC'), updated_at = (now() AT TIME ZONE 'UTC') WHERE ${this.mine(accountId)} AND n.is_read IS NOT TRUE AND ${which}`;
  }
}
