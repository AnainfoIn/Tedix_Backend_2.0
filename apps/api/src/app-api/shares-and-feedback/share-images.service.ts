import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { loadEnv } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { md5Base64 } from '../../storage/object-store';
import { RAILS_SERVICE_NAME, railsBlobKey, StorageService } from '../../storage/storage.service';
import { findActivitySession, findSessionExercise } from '../common/activity-session';
import { AppError } from '../common/app-error';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { ShareImageFilesService } from './share-image-files.service';
import { checkImage, CLEANUP_RECORD, MAX_NEW_PER_DAY, RAILS_SHARE_RECORD, SHARE_IMAGE_RECORD, shareImageName, ShareItem, STORAGE_TIMEOUT_MS } from './share-images.rules';
import type { ShareType } from './sharing.rules';

type Tx = Prisma.TransactionClient;
const STATUS_DELETED = 2;
/** How long another request for the item waits for an upload: a little more than the storage may take. After that it uploads itself. */
const RESERVED_SECONDS = 25;
const WAIT_STEP_MS = 300;

export interface StoredShareImage {
  code: string;
  contentType: string;
  width: number;
  height: number;
}

/** The public images of shared exercises and results (share-images.rules.ts): one per student and item, never twice. */
@Injectable()
export class ShareImagesService {
  private readonly logger = new Logger('ShareImages');

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly rate: RateLimiterService,
    readonly files: ShareImageFilesService,
  ) {}

  /** The image this item already has, so that the app does not make or send it again. */
  async find(accountId: bigint, item: ShareItem, db: Tx = this.prisma): Promise<StoredShareImage | null> {
    const [row] = await db.$queryRaw<{ key: string; content_type: string; metadata: string }[]>`
      SELECT b.key, b.content_type, b.metadata FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id
      WHERE a.record_type = ${SHARE_IMAGE_RECORD} AND a.record_id = ${accountId} AND a.name = ${shareImageName(item)} ORDER BY a.id LIMIT 1`;
    return row ? { code: row.key, contentType: row.content_type, ...sizeOf(row.metadata) } : null;
  }

  /**
   * Keeps the image of an item, or gives the one it has. Three steps, so that no database connection waits for the storage:
   * 1. under the student's lock, the item is reserved (an `uploading:` row, which also counts for the day's limit);
   * 2. the upload, outside any transaction; another request for the item meanwhile waits for the reservation instead of uploading;
   * 3. under the lock again, the reservation becomes the image, unless there is one by now or the account was deleted.
   * A file that does not become the image is deleted, or kept on the list of files to delete (share-image-files.service.ts).
   */
  async save(accountId: bigint, item: ShareItem, buffer: Buffer | undefined): Promise<{ image: StoredShareImage; created: boolean }> {
    this.rate.hit([[RATE_RULES.shareImagePerAccount, String(accountId)]]);
    const before = await this.find(accountId, item);
    if (before) return { image: before, created: false };
    const checked = checkImage(buffer);
    if (typeof checked === 'string') throw new AppError(422, 'VALIDATION_FAILED', checked, { image: [checked] });
    if (!this.storage.configured) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'File storage is not configured on the server');

    const image: StoredShareImage = { code: railsBlobKey(), contentType: checked.contentType, width: checked.width, height: checked.height };
    const filename = `tedix-${item.type === 'RESULT' ? 'result' : 'exercise'}.${checked.extension}`;
    let reserved: bigint | StoredShareImage | 'wait';
    while ((reserved = await this.reserve(accountId, item, image, filename, buffer!)) === 'wait') await new Promise((done) => setTimeout(done, WAIT_STEP_MS));
    if (typeof reserved !== 'bigint') return { image: reserved, created: false };
    const reservation = reserved;
    let stored = false;
    try {
      await this.storage.store.put(image.code, buffer!, checked.contentType, filename, STORAGE_TIMEOUT_MS);
      stored = true;
      return await this.publish(accountId, item, reservation, image);
    } catch (error) {
      // If the database is away too, the reservation stays: the regular clean-up finds it after 10 minutes.
      this.logger.error(`Share image ${image.code} of account ${accountId} was not saved: ${error instanceof Error ? error.message : error}`);
      await this.discard(accountId, reservation, stored).catch((e: unknown) => this.logger.error(`Its clean-up waits for the regular one: ${e instanceof Error ? e.message : e}`));
      throw error;
    }
  }

  private reserve(accountId: bigint, item: ShareItem, image: StoredShareImage, filename: string, buffer: Buffer): Promise<bigint | StoredShareImage | 'wait'> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, accountId);
      const existing = await this.find(accountId, item, tx);
      if (existing) return existing;
      const name = `uploading:${shareImageName(item)}`;
      const [other] = await tx.$queryRaw<{ id: bigint }[]>`
        SELECT id FROM active_storage_attachments WHERE record_type = ${CLEANUP_RECORD} AND record_id = ${accountId} AND name = ${name}
          AND created_at > (now() AT TIME ZONE 'UTC') - make_interval(secs => ${RESERVED_SECONDS}) LIMIT 1`;
      if (other) return 'wait' as const;
      // The same rules as POST /shares: the student's own session; a result once finished; an exercise of the session.
      const session = await findActivitySession(tx, accountId, item.flow, BigInt(item.sessionId));
      if (item.type === 'EXERCISE_IMAGE') await findSessionExercise(tx, session, BigInt(item.exerciseId!));
      else if (!session.finished) throw new AppError(409, 'SESSION_NOT_COMPLETED', 'The result can be shared once the session is finished');
      await this.checkDailyLimit(tx, accountId);
      const blob = await tx.storageBlob.create({
        data: {
          key: image.code, filename, contentType: image.contentType, byteSize: BigInt(buffer.length), checksum: md5Base64(buffer), serviceName: RAILS_SERVICE_NAME,
          metadata: JSON.stringify({ identified: true, analyzed: true, width: image.width, height: image.height }),
        },
      });
      const [row] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at)
        VALUES (${name}, ${CLEANUP_RECORD}, ${accountId}, ${blob.id}, (now() AT TIME ZONE 'UTC')) RETURNING id`;
      return row.id;
    });
  }

  private async publish(accountId: bigint, item: ShareItem, reservation: bigint, image: StoredShareImage): Promise<{ image: StoredShareImage; created: boolean }> {
    const existing = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, accountId);
      // A deletion that comes later waits for this transaction, and then removes the image.
      const [account] = await tx.$queryRaw<{ status: number | null }[]>`SELECT status FROM accounts WHERE id = ${accountId} FOR SHARE`;
      if (!account || account.status === STATUS_DELETED) throw new AppError(401, 'SESSION_REVOKED');
      const other = await this.find(accountId, item, tx);
      if (other) return other;
      const done = await tx.$executeRaw`
        UPDATE active_storage_attachments SET record_type = ${SHARE_IMAGE_RECORD}, name = ${shareImageName(item)}
        WHERE id = ${reservation} AND record_type = ${CLEANUP_RECORD} AND name LIKE 'uploading:%'`;
      if (!done) throw new Error('The upload took too long');
      return null;
    });
    if (!existing) return { image, created: true };
    await this.discard(accountId, reservation, true);
    return { image: existing, created: false };
  }

  private async discard(accountId: bigint, reservation: bigint, stored: boolean) {
    const ids = await this.prisma.$transaction((tx) =>
      this.files.release(tx, Prisma.sql`a.id = ${reservation} AND a.record_type = ${CLEANUP_RECORD} AND a.name LIKE 'uploading:%'`, accountId));
    if (stored) await this.files.remove(ids);
    else await this.files.removeLater(ids);
  }

  private lock(tx: Tx, accountId: bigint) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`share-image:${accountId}`}))`;
  }

  private async checkDailyLimit(tx: Tx, accountId: bigint) {
    const [day] = await tx.$queryRaw<{ n: number; wait: number | null }[]>`
      SELECT COUNT(*)::int AS n, CEIL(EXTRACT(EPOCH FROM MIN(created_at) + interval '24 hours' - (now() AT TIME ZONE 'UTC')))::int AS wait
      FROM active_storage_attachments
      WHERE (record_type = ${SHARE_IMAGE_RECORD} OR (record_type = ${CLEANUP_RECORD} AND name LIKE 'uploading:%')) AND record_id = ${accountId} AND created_at > (now() AT TIME ZONE 'UTC') - interval '24 hours'`;
    if (day.n >= MAX_NEW_PER_DAY) throw new AppError(429, 'RATE_LIMITED', `At most ${MAX_NEW_PER_DAY} new share images a day`, undefined, Math.max(1, day.wait ?? 1));
  }

  /** A public link: only the codes of shared images of an account that still exists, never another file of the storage. */
  async byCode(code: string): Promise<(StoredShareImage & { type: ShareType; romanian: boolean }) | null> {
    const [row] = await this.prisma.$queryRaw<{ name: string; content_type: string; metadata: string; language: string | null }[]>`
      SELECT a.name, b.content_type, b.metadata, l.name AS language
      FROM active_storage_blobs b JOIN active_storage_attachments a ON a.blob_id = b.id AND a.record_type = ${SHARE_IMAGE_RECORD}
      JOIN accounts c ON c.id = a.record_id AND c.status IS DISTINCT FROM ${STATUS_DELETED} LEFT JOIN bx_block_language_options_languages l ON l.id = c.app_language_id
      WHERE b.key = ${code}`;
    if (!row) return null;
    return {
      code, contentType: row.content_type, ...sizeOf(row.metadata),
      type: row.name.endsWith(':result') ? 'RESULT' : 'EXERCISE_IMAGE',
      romanian: (row.language ?? loadEnv().app.defaultLanguageName).toLowerCase() === 'romanian',
    };
  }

  bytes(code: string): Promise<Buffer | null> {
    return this.storage.store.get(code, STORAGE_TIMEOUT_MS);
  }

  /**
   * Admin › Shares › Remove image: the link stops working at once; the share and its XP stay. `fileDeleted` false: the storage did
   * not confirm it yet, so it is tried again. Null: the share has no image.
   */
  async removeForShare(shareId: bigint): Promise<{ fileDeleted: boolean } | null> {
    const ids = await this.prisma.$transaction(async (tx) => {
      const [share] = await tx.$queryRaw<{ account_id: bigint; flow: ShareItem['flow'] | null; session_id: bigint | null; exercise_id: bigint | null }[]>`
        SELECT account_id, flow, session_id, exercise_id FROM share_records WHERE id = ${shareId}`;
      if (!share?.flow || share.session_id === null) return [];
      const exerciseId = share.exercise_id === null ? undefined : Number(share.exercise_id);
      const name = shareImageName({ type: exerciseId === undefined ? 'RESULT' : 'EXERCISE_IMAGE', flow: share.flow, sessionId: Number(share.session_id), exerciseId });
      return this.files.release(tx, Prisma.sql`a.record_type = ${SHARE_IMAGE_RECORD} AND a.record_id = ${share.account_id} AND a.name = ${name}`, share.account_id);
    });
    return ids.length ? { fileDeleted: (await this.files.remove(ids)).pending === 0 } : null;
  }

  /** Account deletion, in its transaction: every shared image, also those of the previous app. The links are dead when it commits; then `files.remove`. */
  releaseAll(tx: Tx, accountId: bigint): Promise<bigint[]> {
    return this.files.release(tx, Prisma.sql`((a.record_type = ${SHARE_IMAGE_RECORD} AND a.record_id = ${accountId})
      OR (a.record_type = ${RAILS_SHARE_RECORD} AND a.record_id IN (SELECT id FROM share_records WHERE account_id = ${accountId})))`, accountId);
  }
}

const sizeOf = (metadata: string | null) => {
  const m = JSON.parse(metadata || '{}') as { width?: number; height?: number };
  return { width: m.width ?? 0, height: m.height ?? 0 };
};
