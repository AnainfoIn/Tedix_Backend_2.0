import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RECEIVES, SWITCH_ON } from './audience';
import { NotificationEmailsService, QueuedEmail } from './notification-emails.service';
import { notificationsReady } from './ready';
import { NotificationData, NotificationKind, show, SWITCHABLE } from './notification-types';

type Db = Prisma.TransactionClient | PrismaService;

export type NewNotification = {
  [K in NotificationKind]: {
    accountId: bigint;
    kind: K;
    data: NotificationData[K];
    /** What happened, for this student: the same key never notifies twice. */
    key: string;
    announcementId?: bigint;
    /** The switch in Settings stops it. Default: SWITCHABLE. */
    switchable?: boolean;
    /** Its email, sent only when the notification is new. The key is the notification's. */
    email?: Omit<QueuedEmail, 'key' | 'accountId'>;
  };
}[NotificationKind];

const BATCH = 500;

/**
 * The one place that notifies students. A feature says what happened (`add`), in the transaction of what happened, so neither exists without the
 * other; here it is decided who may get it (audience.ts), and one that is there already is not added again.
 * Before db change 038 nothing is notified and nothing fails.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');
  private startedAt?: Date;

  constructor(
    private readonly prisma: PrismaService,
    readonly emails: NotificationEmailsService,
  ) {}

  ready(): Promise<boolean> {
    return notificationsReady(this.prisma);
  }

  /** Since when notifications run: written once, at the first run. Nothing that happened earlier is notified. */
  async since(): Promise<Date> {
    if (this.startedAt) return this.startedAt;
    await this.prisma.$executeRaw`INSERT INTO notification_settings (id) VALUES (1) ON CONFLICT DO NOTHING`;
    const [s] = await this.prisma.$queryRaw<{ started_at: Date }[]>`SELECT started_at FROM notification_settings`;
    return (this.startedAt = s.started_at);
  }

  /** Answers how many were new. */
  async add(db: Db, items: NewNotification[]): Promise<number> {
    if (!items.length || !(await this.ready())) return 0;
    let added = 0;
    for (let i = 0; i < items.length; i += BATCH) added += await this.addBatch(db, items.slice(i, i + BATCH));
    return added;
  }

  private async addBatch(db: Db, items: NewNotification[]): Promise<number> {
    const rows = items.map((n) => {
      const text = show(n.kind, n.data)!;
      return {
        account_id: n.accountId.toString(), kind: n.kind, data: n.data, key: n.key, title: text.title, body: text.body, announcement_id: n.announcementId?.toString() ?? null, switchable: n.switchable ?? SWITCHABLE.has(n.kind),
      };
    });
    // The text is kept in Rails' columns too, so that the previous app shows a readable row.
    const saved = await db.$queryRaw<{ account_id: bigint; dedupe_key: string }[]>`
      INSERT INTO notifications (account_id, kind, data, dedupe_key, announcement_id, headings, contents, status, is_read, created_at, updated_at)
      SELECT a.id, x.kind, x.data, x.key, x.announcement_id, x.title, x.body, 0, false, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(account_id bigint, kind text, data jsonb, key text, title text, body text, announcement_id bigint, switchable boolean)
      JOIN accounts a ON a.id = x.account_id
      WHERE ${RECEIVES} AND (NOT x.switchable OR ${SWITCH_ON})
      ORDER BY a.id
      ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING account_id, dedupe_key`;
    if (saved.length) {
      const isNew = new Set(saved.map((r) => r.dedupe_key));
      await this.emails.enqueue(db, items.filter((n) => n.email && isNew.has(n.key)).map((n) => ({ ...n.email!, key: n.key, accountId: n.accountId })));
    }
    return saved.length;
  }

  /** For a place without a transaction of its own, where a failure must not undo what was done: logged. */
  async addSafely(items: NewNotification[]): Promise<void> {
    try {
      await this.prisma.$transaction((tx) => this.add(tx, items));
    } catch (e) {
      this.logger.error(`${items[0]?.kind}: ${(e as Error).message}`);
    }
  }
}
