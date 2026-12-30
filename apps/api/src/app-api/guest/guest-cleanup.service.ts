import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { GuestAccountsRepository } from './guest-accounts.repository';
import { GUEST_CLEANUP_BATCH, GUEST_CLEANUP_INTERVAL_MS, GUEST_CLEANUP_MARGIN_SECONDS } from './guest.rules';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;

/**
 * What a guest can own, deleted in this order (children first). `owner`: the SQL that gives the guest account a row of
 * `table` (alias t) belongs to. Tables missing from the database are skipped. This list says WHAT to delete; it is never
 * trusted for safety: the catalog scan below decides whether a guest may be deleted at all.
 */
interface OwnedTable {
  table: string;
  /** `FROM` part, alias t (and s for a session). */
  from: string;
  owner: string;
  /** More rows of the guest to delete (`$1` the guest ids), besides `owner = ANY($1)`. */
  also?: string;
}
const own = (table: string, also?: string): OwnedTable => ({ table, from: `${q(table)} t`, owner: 't.account_id', also });
const child = (table: string, session: string, column: string): OwnedTable => ({
  table,
  from: `${q(table)} t JOIN ${q(session)} s ON s.id = t.${q(column)}`,
  owner: 's.account_id',
});
export const GUEST_OWNED_TABLES: OwnedTable[] = [
  own('banana_rewards'),
  own('session_shadow_displays'),
  child('lesson_session_items', 'lesson_sessions', 'lesson_session_id'),
  child('lesson_attempts', 'lesson_sessions', 'lesson_session_id'),
  own('lesson_sessions'),
  own('bx_block_educational_gamification_lesson_progresses'),
  child('puzzle_mix_session_items', 'puzzle_mix_sessions', 'puzzle_mix_session_id'),
  child('puzzle_mix_session_lessons', 'puzzle_mix_sessions', 'puzzle_mix_session_id'),
  child('puzzle_mix_attempts', 'puzzle_mix_sessions', 'puzzle_mix_session_id'),
  own('puzzle_mix_sessions'),
  child('arena_session_items', 'arena_sessions', 'arena_session_id'),
  child('arena_attempts', 'arena_sessions', 'arena_session_id'),
  own('arena_sessions'),
  child('weekly_challenge_session_items', 'weekly_challenge_sessions', 'weekly_challenge_session_id'),
  child('weekly_challenge_attempts', 'weekly_challenge_sessions', 'weekly_challenge_session_id'),
  own('weekly_challenge_sessions'),
  own('share_records'),
  own('tip_votes'),
  own('parent_consents'),
  own('bx_block_educational_gamification_accounts_event_points'),
  own('account_shadows'),
  own('account_shields'),
  own('tier_histories'),
  own('student_subject_tiers'),
  own('bx_block_educational_gamification_main_leaderboards'),
  own('social_identities'),
  own('push_notifications', `t.push_notificable_type IN (${accountClasses()}) AND t.push_notificable_id = ANY($1::bigint[])`),
  // Rails' admin notifications can reach any account (a guest too): their email rows hang on the notification.
  child('email_notifications', 'notifications', 'notification_id'),
  own('notifications'),
  own('notification_emails'),
  own('app_auth_tokens'),
  own('bx_block_profile_profiles'),
  own('app_guest_accounts'),
];

/** Rails classes of an account in polymorphic columns (`<x>_type` / `<x>_id`). */
function accountClasses(): string {
  return ['AccountBlock::Account', 'AccountBlock::EmailAccount', 'AccountBlock::SocialAccount', 'AccountBlock::SmsAccount'].map((c) => `'${c}'`).join(', ');
}

function q(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/** One way a row can point at a guest: `sql` lists the guest account ids ($1 bigint[], $2 text[]) that have such rows. */
export interface GuestReference {
  table: string;
  via: string;
  sql: string;
}

/** The delete left rows pointing at a guest: rolled back, and the guest is blocked. */
class StillReferenced extends Error {
  constructor(
    message: string,
    readonly tables: string[],
  ) {
    super(message);
  }
}

export interface CleanupResult {
  deleted: bigint[];
  blocked: { accountId: bigint; tables: string[] }[];
}

/**
 * Deletes guests that were not registered in time (and guests given up at login), each one completely or not at all:
 * 1. candidates: a guest row, not registered (converted_at NULL), the account not verified, past its deadline (by
 *    GUEST_CLEANUP_MARGIN_SECONDS more), not blocked; locked with SKIP LOCKED (a registration or another server working on
 *    it wins; never waits, never deadlocks);
 * 2. the catalog scan (scanReferences), read from the database every run, so new tables are covered without a code change:
 *    every column ending in account_id, every foreign key to accounts or to a table deleted here, every polymorphic
 *    <x>_type/<x>_id pair holding an account class, every profile_id column. A guest with rows in a table this service does
 *    not delete is NOT touched: it is marked cleanup_blocked_at (with the tables) and logged;
 * 3. the delete (GUEST_OWNED_TABLES, children first), then the same scan must find nothing (else the whole transaction is
 *    rolled back), then the account. A database refusal (a foreign key) rolls everything back too.
 * Batches of GUEST_CLEANUP_BATCH in one transaction; when a batch fails, each guest is tried alone. A guest whose rows
 * the delete cannot remove is blocked; any other failure (a lock timeout, a database error) is rolled back, logged and
 * tried again at the next run. Every run that deletes or blocks anything is logged.
 */
@Injectable()
export class GuestCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('GuestCleanup');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly guests: GuestAccountsRepository,
  ) {}

  /** Tests call run() themselves. */
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.run(), GUEST_CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One cleanup run: the guests past their deadline (+ the margin). */
  async run(): Promise<CleanupResult> {
    const result: CleanupResult = { deleted: [], blocked: [] };
    if (this.running || !(await this.guests.ready())) return result;
    this.running = true;
    try {
      const due = await this.prisma.$queryRaw<{ account_id: bigint }[]>`
        SELECT g.account_id FROM app_guest_accounts g JOIN accounts a ON a.id = g.account_id
        WHERE g.converted_at IS NULL AND g.cleanup_blocked_at IS NULL AND a.activated IS NOT TRUE
          AND g.delete_after <= now() - make_interval(secs => ${GUEST_CLEANUP_MARGIN_SECONDS})
        ORDER BY g.delete_after, g.account_id LIMIT ${GUEST_CLEANUP_BATCH}`;
      if (due.length) await this.deleteGuests(due.map((d) => d.account_id), 'cleanup', result);
    } catch (e) {
      this.logger.error(`Guest cleanup failed, tried again at the next run: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
    return result;
  }

  /**
   * Deletes these guests now. `cleanup`: past their deadline + the margin. `discard`: given up (GuestAccountsRepository.retire
   * set the deadline to now; the sign-up was never started), no margin. Never throws: failures are logged and left to the
   * next cleanup run.
   */
  async deleteGuests(ids: bigint[], mode: 'cleanup' | 'discard', result: CleanupResult = { deleted: [], blocked: [] }): Promise<CleanupResult> {
    if (!ids.length || !(await this.guests.ready())) return result;
    try {
      const references = await this.scanReferences(this.prisma);
      const owned = new Set(GUEST_OWNED_TABLES.map((t) => t.table).concat('accounts'));
      // Rows in tables this service does not delete: those guests are not touched.
      const hits = await this.referencedBy(this.prisma, references, ids);
      const clean: bigint[] = [];
      for (const id of ids) {
        const unknown = [...(hits.get(String(id)) ?? [])].filter((t) => !owned.has(t));
        if (unknown.length) await this.block(id, `rows in tables the guest cleanup does not delete: ${unknown.join(', ')}`, unknown, result);
        else clean.push(id);
      }
      if (!clean.length) return result;
      const alone = async (id: bigint) => {
        try {
          result.deleted.push(...(await this.deleteBatch([id], mode, references)));
        } catch (e) {
          // Rows the delete cannot remove: not touched again until a person checks. Anything else (a lock timeout, a
          // database error): rolled back, tried again at the next run.
          if (e instanceof StillReferenced) await this.block(id, `rolled back, ${e.message}`, e.tables, result);
          else this.logger.warn(`Guest ${id} not deleted (rolled back, tried again at the next run): ${(e as Error).message}`);
        }
      };
      if (clean.length === 1) await alone(clean[0]);
      else {
        try {
          result.deleted.push(...(await this.deleteBatch(clean, mode, references)));
        } catch (e) {
          this.logger.warn(`Guest batch of ${clean.length} rolled back (${(e as Error).message}); each guest is tried alone`);
          for (const id of clean) await alone(id);
        }
      }
    } catch (e) {
      this.logger.error(`Guests ${ids.join(', ')} not deleted, tried again at the next run: ${(e as Error).message}`);
    }
    return result;
  }

  /** One transaction: lock, delete, check, delete the accounts. Returns the guests deleted (locked ones are skipped). */
  private async deleteBatch(ids: bigint[], mode: 'cleanup' | 'discard', references: GuestReference[]): Promise<bigint[]> {
    return this.prisma.$transaction(
      async (tx) => {
        const due =
          mode === 'cleanup'
            ? Prisma.sql`g.delete_after <= now() - make_interval(secs => ${GUEST_CLEANUP_MARGIN_SECONDS})`
            : Prisma.sql`g.delete_after <= now() AND g.conversion_started_at IS NULL`;
        const locked = (
          await tx.$queryRaw<{ account_id: bigint }[]>`
            SELECT g.account_id FROM app_guest_accounts g JOIN accounts a ON a.id = g.account_id
            WHERE g.account_id = ANY(${ids}::bigint[]) AND g.converted_at IS NULL AND g.cleanup_blocked_at IS NULL
              AND a.activated IS NOT TRUE AND ${due}
            ORDER BY g.account_id FOR UPDATE OF g, a SKIP LOCKED`
        ).map((r) => r.account_id);
        if (!locked.length) return [];
        const existing = await this.existingTables(tx);
        const counts: string[] = [];
        for (const t of GUEST_OWNED_TABLES) {
          if (!existing.has(t.table)) continue;
          const n = await tx.$executeRawUnsafe(
            `DELETE FROM ${q(t.table)} WHERE ctid IN (SELECT t.ctid FROM ${t.from} WHERE ${t.owner} = ANY($1::bigint[])${t.also ? ` OR (${t.also})` : ''})`,
            locked,
          );
          if (n) counts.push(`${t.table} ${n}`);
        }
        // Nothing may still point at these accounts (a table added later, a reference the list does not know).
        const left = await this.referencedBy(tx, references, locked);
        if (left.size) {
          const tables = [...new Set([...left.values()].flatMap((s) => [...s]))];
          throw new StillReferenced(`rows still point at the guests after the delete: ${tables.join(', ')}`, tables);
        }
        const n = await tx.$executeRaw`DELETE FROM accounts WHERE id = ANY(${locked}::bigint[]) AND activated IS NOT TRUE`;
        if (n !== locked.length) throw new Error(`expected to delete ${locked.length} accounts, deleted ${n}`);
        this.logger.log(`Guests deleted (${mode}): ${locked.join(', ')} | ${counts.join(', ') || 'no other rows'}`);
        return locked;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  private async block(accountId: bigint, note: string, tables: string[], result: CleanupResult) {
    try {
      await this.prisma.$executeRaw`
        UPDATE app_guest_accounts SET cleanup_blocked_at = now(), cleanup_note = ${note}
        WHERE account_id = ${accountId} AND converted_at IS NULL`;
    } catch (e) {
      this.logger.error(`Guest ${accountId} could not be marked blocked: ${(e as Error).message}`);
    }
    result.blocked.push({ accountId, tables });
    this.logger.warn(`Guest ${accountId} NOT deleted: ${note}. Check it in the database, then clear cleanup_blocked_at to try again.`);
  }

  private async existingTables(db: Db): Promise<Set<string>> {
    const rows = await db.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`;
    return new Set(rows.map((r) => r.name));
  }

  /**
   * Every way a row can point at an account, read from the database catalog (nothing to update when tables change):
   * 1. columns whose name ends in account_id; 2. foreign keys to accounts, whatever the column is called; 3. foreign keys to
   * a table the cleanup deletes from (their rows belong to the guest through it); 4. polymorphic <x>_type / <x>_id pairs
   * holding an account class; 5. profile_id columns (the guest's profile is deleted).
   */
  async scanReferences(db: Db): Promise<GuestReference[]> {
    const existing = await this.existingTables(db);
    const refs = new Map<string, GuestReference>();
    const add = (table: string, via: string, sql: string) => refs.set(`${table}|${via}`, { table, via, sql });
    const idMatch = (column: string, type: string) =>
      /^(bigint|integer|smallint)$/.test(type) ? `t.${q(column)} = ANY($1::bigint[])` : `t.${q(column)}::text = ANY($2::text[])`;
    const ownerOf = (column: string, type: string) => (/^(bigint|integer|smallint)$/.test(type) ? `t.${q(column)}` : `t.${q(column)}::text`);

    const accountColumns = await db.$queryRaw<{ table_name: string; column_name: string; data_type: string }[]>`
      SELECT c.table_name, c.column_name, c.data_type FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema() AND c.column_name LIKE '%account\\_id'`;
    for (const c of accountColumns) {
      add(c.table_name, c.column_name, `SELECT DISTINCT ${ownerOf(c.column_name, c.data_type)}::text AS account_id FROM ${q(c.table_name)} t WHERE ${idMatch(c.column_name, c.data_type)}`);
    }

    const keys = await db.$queryRaw<{ child: string; child_column: string; child_type: string; parent: string; parent_column: string }[]>`
      SELECT cc.relname AS child, ca.attname AS child_column, format_type(ca.atttypid, ca.atttypmod) AS child_type,
             pc.relname AS parent, pa.attname AS parent_column
      FROM pg_constraint k
      JOIN pg_class cc ON cc.oid = k.conrelid JOIN pg_class pc ON pc.oid = k.confrelid
      JOIN pg_attribute ca ON ca.attrelid = k.conrelid AND ca.attnum = k.conkey[1]
      JOIN pg_attribute pa ON pa.attrelid = k.confrelid AND pa.attnum = k.confkey[1]
      WHERE k.contype = 'f' AND cardinality(k.conkey) = 1 AND cc.relnamespace = current_schema()::regnamespace`;
    const ownedBy = new Map(GUEST_OWNED_TABLES.map((t) => [t.table, t]));
    for (const k of keys) {
      if (k.parent === 'accounts') {
        add(k.child, k.child_column, `SELECT DISTINCT ${ownerOf(k.child_column, k.child_type)}::text AS account_id FROM ${q(k.child)} t WHERE ${idMatch(k.child_column, k.child_type)}`);
        continue;
      }
      const parent = ownedBy.get(k.parent);
      if (!parent || !existing.has(k.parent)) continue;
      add(
        k.child,
        `${k.child_column} -> ${k.parent}.${k.parent_column}`,
        `SELECT DISTINCT o.account_id::text AS account_id FROM ${q(k.child)} c
           JOIN (SELECT t.${q(k.parent_column)} AS key, ${parent.owner} AS account_id FROM ${parent.from} WHERE ${parent.owner} = ANY($1::bigint[])) o
             ON o.key = c.${q(k.child_column)}`,
      );
    }

    const pairs = await db.$queryRaw<{ table_name: string; type_column: string; id_column: string }[]>`
      SELECT a.table_name, a.column_name AS type_column, b.column_name AS id_column
      FROM information_schema.columns a
      JOIN information_schema.columns b ON b.table_schema = a.table_schema AND b.table_name = a.table_name
        AND b.column_name = regexp_replace(a.column_name, '_type$', '_id')
      JOIN information_schema.tables t ON t.table_schema = a.table_schema AND t.table_name = a.table_name AND t.table_type = 'BASE TABLE'
      WHERE a.table_schema = current_schema() AND a.column_name LIKE '%\\_type' AND a.data_type IN ('character varying', 'text')`;
    const classes = accountClasses();
    for (const p of pairs) {
      add(
        p.table_name,
        `${p.type_column}/${p.id_column}`,
        `SELECT DISTINCT t.${q(p.id_column)}::text AS account_id FROM ${q(p.table_name)} t WHERE t.${q(p.type_column)} IN (${classes}) AND t.${q(p.id_column)}::text = ANY($2::text[])`,
      );
    }

    if (existing.has('bx_block_profile_profiles')) {
      const profileColumns = await db.$queryRaw<{ table_name: string }[]>`
        SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema() AND c.column_name = 'profile_id' AND c.data_type IN ('bigint', 'integer')`;
      for (const p of profileColumns) {
        add(
          p.table_name,
          'profile_id',
          `SELECT DISTINCT pr.account_id::text AS account_id FROM ${q(p.table_name)} t JOIN bx_block_profile_profiles pr ON pr.id = t.profile_id WHERE pr.account_id = ANY($1::bigint[])`,
        );
      }
    }
    return [...refs.values()];
  }

  /** Account id → the tables that still have rows pointing at it, by the references found by scanReferences. */
  async referencedBy(db: Db, references: GuestReference[], ids: bigint[]): Promise<Map<string, Set<string>>> {
    const hits = new Map<string, Set<string>>();
    const texts = ids.map(String);
    for (const r of references) {
      // Both parameters are named in every query, so their types are known even where one is not used.
      const rows = await db.$queryRawUnsafe<{ account_id: string }[]>(
        `SELECT DISTINCT x.account_id FROM (${r.sql}) x WHERE $1::bigint[] IS NOT NULL AND $2::text[] IS NOT NULL`,
        ids,
        texts,
      );
      for (const row of rows) {
        if (!hits.has(row.account_id)) hits.set(row.account_id, new Set());
        hits.get(row.account_id)!.add(r.table);
      }
    }
    return hits;
  }
}
