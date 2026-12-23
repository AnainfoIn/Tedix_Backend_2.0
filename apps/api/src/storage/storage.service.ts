import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomInt } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { md5Base64, ObjectStore, objectStoreFromEnv } from './object-store';

/** Rails service name for the bucket (config/environments/*: active_storage.service = :minio). */
export const RAILS_SERVICE_NAME = 'minio';

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

/** Attachment name of the files kept after a replacement: `image` -> `previous_image`. */
const previousName = (name: string) => `previous_${name}`;

export interface PreviousFile extends AttachedFile {
  /** When it was attached, and when the next file took its place. */
  addedAt: string;
  replacedAt: string | null;
}

export interface AttachedFile {
  id: number;
  filename: string;
  contentType: string | null;
  byteSize: number;
  url: string | null;
}

/**
 * Reads and writes Rails Active Storage records (active_storage_blobs / _attachments) so a
 * file uploaded here shows in the Rails admin and the app, and the other way round.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger('Storage');
  readonly store: ObjectStore;

  constructor(private readonly prisma: PrismaService) {
    this.store = objectStoreFromEnv();
    if (!this.store.configured) this.logger.warn('File storage is not configured: set the STORAGE_* variables to upload and show files.');
  }

  get configured(): boolean {
    return this.store.configured;
  }

  /** Files attached to one record, by attachment name (image, cheatsheet_pdf, ...). */
  async filesFor(recordType: string, recordId: bigint, names: string[]): Promise<Record<string, AttachedFile | null>> {
    const map = await this.filesForMany(recordType, [recordId], names);
    return map.get(recordId.toString()) ?? Object.fromEntries(names.map((n) => [n, null]));
  }

  async filesForMany(recordType: string, recordIds: bigint[], names: string[]) {
    const result = new Map<string, Record<string, AttachedFile | null>>();
    for (const id of recordIds) result.set(id.toString(), Object.fromEntries(names.map((n) => [n, null])));
    if (!recordIds.length) return result;
    const attachments = await this.prisma.storageAttachment.findMany({
      where: { recordType, recordId: { in: recordIds }, name: { in: names } },
      orderBy: { id: 'asc' },
    });
    const blobs = await this.prisma.storageBlob.findMany({ where: { id: { in: attachments.map((a) => a.blobId) } } });
    const blobById = new Map(blobs.map((b) => [b.id.toString(), b]));
    for (const attachment of attachments) {
      const blob = blobById.get(attachment.blobId.toString());
      if (!blob) continue;
      result.get(attachment.recordId.toString())![attachment.name] = {
        id: Number(blob.id),
        filename: blob.filename,
        contentType: blob.contentType,
        byteSize: Number(blob.byteSize),
        url: await this.store.url(blob.key, blob.filename, blob.contentType),
      };
    }
    return result;
  }

  /**
   * Signed links for blobs by id (lesson flow: files frozen in a content version keep pointing at the
   * blob they had when the session started). A blob that no longer exists gives null.
   */
  async urlsForBlobs(blobIds: Array<bigint | number>): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    const wanted = [...new Set(blobIds.map((id) => String(id)))];
    if (!wanted.length) return out;
    const blobs = await this.prisma.storageBlob.findMany({ where: { id: { in: wanted.map((id) => BigInt(id)) } } });
    for (const id of wanted) out.set(id, null);
    for (const blob of blobs) out.set(blob.id.toString(), await this.store.url(blob.key, blob.filename, blob.contentType));
    return out;
  }

  /** Uploads the file and makes it the record's only attachment with that name (has_one_attached). */
  async attach(recordType: string, recordId: bigint, name: string, file: UploadedFile): Promise<void> {
    if (!this.store.configured) {
      throw new ServiceUnavailableException('File storage is not configured yet, so files cannot be uploaded.');
    }
    const key = railsBlobKey();
    await this.store.put(key, file.buffer, file.mimetype, file.originalname);
    const blob = await this.prisma.storageBlob.create({ data: blobData(key, file) });
    const old = await this.prisma.storageAttachment.findMany({ where: { recordType, recordId, name } });
    await this.prisma.storageAttachment.create({ data: { name, recordType, recordId, blobId: blob.id } });
    for (const attachment of old) await this.detach(attachment.id, attachment.blobId);
  }

  /**
   * As `attach`, but the file it replaces stays: its attachment is renamed `previous_<name>`, so nothing shows it as the current
   * one and its blob is never purged. One transaction: readers see the old file or the new one, never none or both.
   */
  async replaceKeepingPrevious(recordType: string, recordId: bigint, name: string, file: UploadedFile): Promise<void> {
    if (!this.store.configured) {
      throw new ServiceUnavailableException('File storage is not configured yet, so files cannot be uploaded.');
    }
    const key = railsBlobKey();
    await this.store.put(key, file.buffer, file.mimetype, file.originalname);
    await this.prisma.$transaction(async (tx) => {
      // Two admins at once: one after the other, so the first one's file is kept too.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${recordType}:${recordId}:${name}`}, 0))`;
      const blob = await tx.storageBlob.create({ data: blobData(key, file) });
      await tx.storageAttachment.updateMany({ where: { recordType, recordId, name }, data: { name: previousName(name) } });
      await tx.storageAttachment.create({ data: { name, recordType, recordId, blobId: blob.id } });
    });
  }

  /** The files `replaceKeepingPrevious` kept, newest first. */
  async previousFiles(recordType: string, recordId: bigint, name: string): Promise<PreviousFile[]> {
    const rows = await this.prisma.storageAttachment.findMany({ where: { recordType, recordId, name: { in: [name, previousName(name)] } }, orderBy: { id: 'asc' } });
    const blobs = await this.prisma.storageBlob.findMany({ where: { id: { in: rows.map((r) => r.blobId) } } });
    const out: PreviousFile[] = [];
    for (const [i, row] of rows.entries()) {
      const blob = blobs.find((b) => b.id === row.blobId);
      if (row.name === name || !blob) continue;
      out.unshift({
        id: Number(blob.id),
        filename: blob.filename,
        contentType: blob.contentType,
        byteSize: Number(blob.byteSize),
        url: await this.store.url(blob.key, blob.filename, blob.contentType),
        addedAt: row.createdAt.toISOString(),
        replacedAt: rows[i + 1]?.createdAt.toISOString() ?? null,
      });
    }
    return out;
  }

  /**
   * Two-step attach, for a record created in a transaction that may still refuse it: upload the file as a blob
   * nothing uses yet, then attachBlob inside the record's transaction (record and file appear together), or
   * discardBlob when the transaction refused it (no file is left behind).
   */
  async uploadBlob(file: UploadedFile): Promise<bigint> {
    if (!this.store.configured) {
      throw new ServiceUnavailableException('File storage is not configured yet, so files cannot be uploaded.');
    }
    const key = railsBlobKey();
    await this.store.put(key, file.buffer, file.mimetype, file.originalname);
    const blob = await this.prisma.storageBlob.create({
      data: {
        key,
        filename: file.originalname,
        contentType: file.mimetype,
        metadata: JSON.stringify({ identified: true }),
        byteSize: BigInt(file.size),
        checksum: md5Base64(file.buffer),
        serviceName: RAILS_SERVICE_NAME,
      },
    });
    return blob.id;
  }

  /** Attaches an uploaded blob to a record, in the caller's transaction (has_one_attached: a new record has none yet). */
  async attachBlob(db: Prisma.TransactionClient, recordType: string, recordId: bigint, name: string, blobId: bigint): Promise<void> {
    await db.$executeRaw`
      INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at)
      VALUES (${name}, ${recordType}, ${recordId}, ${blobId}, (now() AT TIME ZONE 'UTC'))`;
  }

  /** Deletes an uploaded blob that no record uses (the refused case of uploadBlob). */
  async discardBlob(blobId: bigint): Promise<void> {
    if (await this.prisma.storageAttachment.count({ where: { blobId } })) return;
    const blob = await this.prisma.storageBlob.delete({ where: { id: blobId } }).catch(() => null);
    if (!blob) return;
    await this.store.remove(blob.key).catch((error: unknown) =>
      this.logger.warn(`Could not delete file ${blob.key}: ${error instanceof Error ? error.message : error}`),
    );
  }

  /** Removes every attachment of a record, e.g. when it is deleted (Rails purges them too). */
  async purgeAll(recordType: string, recordId: bigint): Promise<void> {
    const attachments = await this.prisma.storageAttachment.findMany({ where: { recordType, recordId } });
    for (const attachment of attachments) await this.detach(attachment.id, attachment.blobId);
  }

  async purge(recordType: string, recordId: bigint, name: string): Promise<void> {
    const attachments = await this.prisma.storageAttachment.findMany({ where: { recordType, recordId, name } });
    for (const attachment of attachments) await this.detach(attachment.id, attachment.blobId);
  }

  private async detach(attachmentId: bigint, blobId: bigint): Promise<void> {
    await this.prisma.storageAttachment.delete({ where: { id: attachmentId } });
    const stillUsed = await this.prisma.storageAttachment.count({ where: { blobId } });
    if (stillUsed) return;
    const blob = await this.prisma.storageBlob.delete({ where: { id: blobId } });
    await this.store.remove(blob.key).catch((error: unknown) =>
      this.logger.warn(`Could not delete file ${blob.key}: ${error instanceof Error ? error.message : error}`),
    );
  }
}

const blobData = (key: string, file: UploadedFile) => ({
  key,
  filename: file.originalname,
  contentType: file.mimetype,
  metadata: JSON.stringify({ identified: true }),
  byteSize: BigInt(file.size),
  checksum: md5Base64(file.buffer),
  serviceName: RAILS_SERVICE_NAME,
});

/** Same format as Rails `SecureRandom.base36(28)`: 28 lowercase letters and digits. */
export function railsBlobKey(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let key = '';
  for (let i = 0; i < 28; i++) key += alphabet.charAt(randomInt(alphabet.length));
  return key;
}
