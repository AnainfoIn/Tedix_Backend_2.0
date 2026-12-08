import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

type Db = Prisma.TransactionClient | PrismaService;
export type ContentKind = 'exercise' | 'micro_lesson';

/** JSON with object keys sorted at every level, so equal content always gives the same text and hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const CACHE_LIMIT = 5000;

/**
 * Immutable content versions (db/changes/007). A session points at the versions current when it
 * started; an admin edit makes a new version for later sessions and never touches the old one.
 * Versions never change, so the in-process cache needs no invalidation.
 */
@Injectable()
export class ContentVersionsService {
  private readonly cache = new Map<string, unknown>();

  /** The id of this exact content (kind, source, language, hash), created on first use. */
  async idFor(db: Db, kind: ContentKind, sourceId: number, languageId: bigint, content: unknown): Promise<bigint> {
    const json = canonicalJson(content);
    const hash = createHash('sha256').update(json).digest('hex');
    const [created] = await db.$queryRaw<{ id: bigint }[]>`
      INSERT INTO content_versions (kind, source_id, language_id, content_hash, content)
      VALUES (${kind}, ${sourceId}, ${languageId}, ${hash}, ${json}::jsonb)
      ON CONFLICT ON CONSTRAINT content_versions_unique DO NOTHING
      RETURNING id`;
    if (created) return created.id;
    const [existing] = await db.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM content_versions WHERE kind = ${kind} AND source_id = ${sourceId} AND language_id = ${languageId} AND content_hash = ${hash}`;
    return existing.id;
  }

  /** Content by version id (from the cache when possible). */
  async get<T>(db: Db, ids: bigint[]): Promise<Map<string, T>> {
    const out = new Map<string, T>();
    const missing = [...new Set(ids.map(String))].filter((id) => {
      if (this.cache.has(id)) {
        out.set(id, this.cache.get(id) as T);
        return false;
      }
      return true;
    });
    if (missing.length) {
      const rows = await db.$queryRaw<{ id: bigint; content: T }[]>`
        SELECT id, content FROM content_versions WHERE id = ANY(${missing.map((id) => BigInt(id))}::bigint[])`;
      for (const r of rows) {
        out.set(String(r.id), r.content);
        if (this.cache.size >= CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value as string);
        this.cache.set(String(r.id), r.content);
      }
    }
    return out;
  }
}
