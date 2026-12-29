import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RAILS_SERVICE_NAME, StorageService } from '../../storage/storage.service';
import { CLEANUP_RECORD, RAILS_SHARE_RECORD, SHARE_IMAGE_RECORD, STORAGE_TIMEOUT_MS } from './share-images.rules';

type Tx = Prisma.TransactionClient;
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const SWEEP_MS = 5 * 60_000;
/** An upload that did not end by now never will (its storage call stops after 20 seconds). */
const ABANDONED_MINUTES = 10;
const MAX_WAIT_MINUTES = 6 * 60;
const PER_SWEEP = 200;

interface Pending {
  id: bigint;
  name: string;
  account_id: bigint;
  since: Date;
  blob_id: bigint;
  key: string;
  service_name: string;
  metadata: string | null;
}
interface CleanupState {
  attempts: number;
  lastTriedAt: string | null;
  nextTryAt: string;
  lastError: string;
}

/**
 * Deletes the files of shared images, and does not forget one before the storage confirms that it is gone. What is to be deleted
 * is an attachment of record type `ShareImageCleanup` (record id = the account, created_at = pending since): no link leads to it
 * any more, and its rows go only once the file is seen to be missing. Until then it is tried again, 5 minutes to 6 hours apart,
 * without end; the attempts, the last error and the next try are in the blob's metadata (`cleanup`) and in the log.
 */
@Injectable()
export class ShareImageFilesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('ShareImageFiles');
  private timer?: NodeJS.Timeout;
  private stopping = false;
  private sweeping?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep().catch((e: unknown) => this.logger.warn(`Regular clean-up: ${text(e)}`)), SWEEP_MS);
    this.timer.unref?.();
  }

  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.sweeping?.catch(() => undefined);
  }

  /**
   * In the caller's transaction: these files are to be deleted, with the resized copies the previous app may have made of them.
   * Their links are dead when it commits. Answers what to give `remove` after it.
   */
  async release(tx: Tx, which: Prisma.Sql, accountId: bigint): Promise<bigint[]> {
    const rows = await tx.$queryRaw<{ id: bigint; blob_id: bigint; name: string }[]>`
      UPDATE active_storage_attachments a SET name = CASE WHEN a.record_type = ${RAILS_SHARE_RECORD} THEN 'deleting-old:' ELSE 'deleting:' END || a.id,
        record_type = ${CLEANUP_RECORD}, record_id = ${accountId}, created_at = ${NOW}
      WHERE ${which} RETURNING a.id, a.blob_id, a.name`;
    const old = rows.filter((r) => r.name.startsWith('deleting-old:')).map((r) => r.blob_id);
    if (!old.length) return rows.map((r) => r.id);
    const [{ found }] = await tx.$queryRaw<{ found: boolean }[]>`SELECT to_regclass('active_storage_variant_records') IS NOT NULL AS found`;
    if (!found) return rows.map((r) => r.id);
    // Resized copies with rows of their own (Rails can also keep them without: `remove` looks for those in the storage).
    const copies = await tx.$queryRaw<{ id: bigint }[]>`
      UPDATE active_storage_attachments a SET name = 'deleting:' || a.id, record_type = ${CLEANUP_RECORD}, record_id = ${accountId}, created_at = ${NOW}
      WHERE a.record_type = 'ActiveStorage::VariantRecord' AND a.record_id IN (SELECT id FROM active_storage_variant_records WHERE blob_id = ANY(${old}::bigint[])) RETURNING a.id`;
    await tx.$executeRaw`DELETE FROM active_storage_variant_records WHERE blob_id = ANY(${old}::bigint[])`;
    return [...rows, ...copies].map((r) => r.id);
  }

  /** Tries now. Answers how many are gone for sure and how many stay pending (those are tried again by themselves). Never throws. */
  async remove(ids: bigint[]): Promise<{ deleted: number; pending: number }> {
    if (!ids.length) return { deleted: 0, pending: 0 };
    try {
      const rows = await this.pending(Prisma.sql`a.id = ANY(${ids}::bigint[]) AND a.name LIKE 'deleting%'`);
      let deleted = ids.length - rows.length; // Done by another run meanwhile.
      for (const row of rows) if (await this.removeOne(row)) deleted++;
      return { deleted, pending: ids.length - deleted };
    } catch (e) {
      this.logger.error(`Clean-up of ${ids.length} file(s) postponed: ${text(e)}`);
      return { deleted: 0, pending: ids.length };
    }
  }

  /**
   * For an upload that failed or timed out: the storage may still finish it, so a file that is "not there" now proves nothing.
   * It is looked for after 10 minutes.
   */
  async removeLater(ids: bigint[]): Promise<void> {
    for (const row of await this.pending(Prisma.sql`a.id = ANY(${ids}::bigint[])`)) await this.saveState(row, { attempts: 0, lastTriedAt: null, nextTryAt: inMinutes(ABANDONED_MINUTES), lastError: 'The upload failed' });
  }

  /** Every 5 minutes: abandoned uploads, images of accounts deleted elsewhere, and the files whose next try is due. */
  sweep(): Promise<void> {
    return (this.sweeping ??= this.sweepOnce().finally(() => (this.sweeping = undefined)));
  }

  private async sweepOnce() {
    await this.prisma.$executeRaw`
      UPDATE active_storage_attachments SET name = 'deleting:' || id
      WHERE record_type = ${CLEANUP_RECORD} AND name LIKE 'uploading:%' AND created_at < ${NOW} - make_interval(mins => ${ABANDONED_MINUTES}::int)`;
    // Only images of this app; those of the previous app are touched by an account deletion alone.
    const orphans = await this.prisma.$queryRaw<{ record_id: bigint }[]>`
      SELECT DISTINCT a.record_id FROM active_storage_attachments a LEFT JOIN accounts c ON c.id = a.record_id
      WHERE a.record_type = ${SHARE_IMAGE_RECORD} AND (c.id IS NULL OR c.status = 2)`;
    for (const { record_id: account } of orphans) {
      await this.prisma.$transaction((tx) => this.release(tx, Prisma.sql`a.record_type = ${SHARE_IMAGE_RECORD} AND a.record_id = ${account}`, account));
    }
    const rows = await this.pending(Prisma.sql`a.name LIKE 'deleting%'`);
    const due = rows.filter((r) => !(Date.parse(stateOf(r)?.nextTryAt ?? '') > Date.now())).slice(0, PER_SWEEP);
    let left = rows.length;
    for (const row of due) {
      if (this.stopping) return;
      if (await this.removeOne(row)) left--;
    }
    if (left) this.logger.warn(`${left} shared image file(s) still to delete from the storage, the oldest since ${rows[0].since.toISOString()}`);
  }

  private pending(which: Prisma.Sql): Promise<Pending[]> {
    return this.prisma.$queryRaw<Pending[]>`
      SELECT a.id, a.name, a.record_id AS account_id, a.created_at AS since, b.id AS blob_id, b.key, b.service_name, b.metadata
      FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id WHERE a.record_type = ${CLEANUP_RECORD} AND ${which} ORDER BY a.created_at, a.id`;
  }

  private async removeOne(row: Pending): Promise<boolean> {
    try {
      const [{ shared }] = await this.prisma.$queryRaw<{ shared: boolean }[]>`SELECT EXISTS (SELECT 1 FROM active_storage_attachments WHERE blob_id = ${row.blob_id} AND id <> ${row.id}) AS shared`;
      // A file something else uses too stays; only our hold on it goes.
      if (!shared) await this.deleteFile(row);
      await this.prisma.$transaction([
        this.prisma.$executeRaw`DELETE FROM active_storage_attachments WHERE id = ${row.id}`,
        this.prisma.$executeRaw`DELETE FROM active_storage_blobs b WHERE b.id = ${row.blob_id} AND NOT EXISTS (SELECT 1 FROM active_storage_attachments x WHERE x.blob_id = b.id)`,
      ]);
      return true;
    } catch (e) {
      await this.postpone(row, text(e));
      return false;
    }
  }

  /** Throws unless the storage says that the file, and every resized copy of it, is no longer there. */
  private async deleteFile(row: Pending) {
    const { store } = this.storage;
    if (!store.configured) throw new Error('File storage is not configured');
    if (row.service_name !== RAILS_SERVICE_NAME) throw new Error(`The file is in another storage ("${row.service_name}")`);
    const copies = row.name.startsWith('deleting-old:') ? `variants/${row.key}/` : null;
    if (!(await store.exists(row.key, STORAGE_TIMEOUT_MS))) this.logger.warn(`File ${row.key} of account ${row.account_id} was not in the storage`);
    else await store.remove(row.key, STORAGE_TIMEOUT_MS);
    if (copies) for (const key of await store.list(copies, STORAGE_TIMEOUT_MS)) await store.remove(key, STORAGE_TIMEOUT_MS);
    if ((await store.exists(row.key, STORAGE_TIMEOUT_MS)) || (copies && (await store.list(copies, STORAGE_TIMEOUT_MS)).length)) throw new Error('The storage still has the file after deleting it');
  }

  private async postpone(row: Pending, lastError: string) {
    const attempts = (stateOf(row)?.attempts ?? 0) + 1;
    const minutes = Math.min(5 * 2 ** Math.min(attempts - 1, 10), MAX_WAIT_MINUTES);
    const cleanup: CleanupState = { attempts, lastTriedAt: inMinutes(0), nextTryAt: inMinutes(minutes), lastError: lastError.slice(0, 300) };
    this.logger.error(`File ${row.key} (blob ${row.blob_id}, account ${row.account_id}) is NOT deleted yet: ${cleanup.lastError}. Attempt ${attempts}, pending since ${row.since.toISOString()}, next try after ${cleanup.nextTryAt}`);
    await this.saveState(row, cleanup).catch((e: unknown) => this.logger.error(`Clean-up state of file ${row.key} not saved: ${text(e)}`));
  }

  private async saveState(row: Pending, cleanup: CleanupState) {
    await this.prisma.$executeRaw`UPDATE active_storage_blobs SET metadata = ${JSON.stringify({ ...parse(row.metadata), cleanup })} WHERE id = ${row.blob_id}`;
  }
}

const text = (e: unknown) => (e instanceof Error ? e.message || e.name : String(e));
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const stateOf = (row: Pending) => parse(row.metadata).cleanup as CleanupState | undefined;
const parse = (metadata: string | null): Record<string, unknown> => {
  try {
    return (JSON.parse(metadata || '{}') as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
};
