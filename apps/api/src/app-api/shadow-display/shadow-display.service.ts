import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { DisplayItem, pickShadow, stillPending } from './shadow-display.rules';
import { SHADOW_PATTERNS, ShadowPattern, shadowPattern } from './shadow-patterns';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;

/** record_type and attachment name of the silhouette in Active Storage. */
export const SHADOW_CLASS = 'BxBlockEducationalGamification::Shadow';
export const SILHOUETTE = 'silhouette';
/** The flows that show a Shadow. To add one: its name here, then `upcoming`, `freeze` and `ofSession` in its service. */
export type DisplayFlow = 'weekly_challenge';

interface Candidate {
  id: bigint;
  display_pattern: string;
  display_line: string;
}
interface Shown {
  shadowId: bigint;
  pattern: ShadowPattern;
  line: string;
  exerciseId: number | null;
  pending: boolean;
}

/**
 * Shadow visibility: the one Shadow a student meets in a session, for display only. Chosen among the Shadows an admin gave a pattern,
 * unlocked or not; it never reads or writes what the student has unlocked. Before the session it is worked out (upcoming), at the
 * start it is stored (freeze), so it stays the same whatever an admin changes meanwhile (ofSession).
 * Never in the way: a failure is logged and shows no Shadow; the flow goes on.
 */
@Injectable()
export class ShadowDisplayService {
  private readonly logger = new Logger('ShadowDisplay');

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** The Shadow of each session not started yet, by key. `keys`: what one session is of (a challenge id). */
  async upcoming(accountId: bigint, flow: DisplayFlow, keys: string[]) {
    const none = new Map<string, Awaited<ReturnType<ShadowDisplayService['present']>>>();
    if (!keys.length) return none;
    return this.safely(none, async () => {
      if (!(await this.ready())) return none;
      const candidates = await this.candidates(this.prisma);
      const out: typeof none = new Map();
      for (const key of keys) {
        const c = pickShadow(candidates, accountId, `${flow}:${key}`);
        if (c) out.set(key, await this.present({ shadowId: c.id, pattern: shadowPattern(c.display_pattern)!, line: c.display_line, exerciseId: null, pending: true }));
      }
      return out;
    });
  }

  /** At the start of a session, in its transaction (behind a savepoint): stores its Shadow, and the question it belongs to. */
  async freeze(tx: Tx, accountId: bigint, flow: DisplayFlow, key: string, sessionId: bigint, exerciseIds: Array<bigint | number>): Promise<void> {
    if (!(await this.ready())) return;
    await tx.$executeRaw`SAVEPOINT shadow_display`;
    try {
      const c = pickShadow(await this.candidates(tx), accountId, `${flow}:${key}`);
      if (c) {
        const exercise = shadowPattern(c.display_pattern)!.onOneQuestion && exerciseIds.length ? BigInt(exerciseIds[randomInt(exerciseIds.length)]) : null;
        await tx.$executeRaw`
          INSERT INTO session_shadow_displays (account_id, flow, session_id, shadow_id, pattern, line, exercise_id)
          VALUES (${accountId}, ${flow}, ${sessionId}, ${c.id}, ${c.display_pattern}, ${c.display_line}, ${exercise}) ON CONFLICT (flow, session_id) DO NOTHING`;
      }
      await tx.$executeRaw`RELEASE SAVEPOINT shadow_display`;
    } catch (e) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT shadow_display`;
      this.logger.error(`No Shadow for ${flow} session ${sessionId}: ${(e as Error).message}`);
    }
  }

  /** The stored Shadow of a session in progress; null for a session without one (also those started before change 028). */
  async ofSession(flow: DisplayFlow, sessionId: bigint, items: DisplayItem[]) {
    return this.safely(null, async () => {
      if (!(await this.ready())) return null;
      const [row] = await this.prisma.$queryRaw<{ shadow_id: bigint; pattern: string; line: string; exercise_id: bigint | null }[]>`
        SELECT shadow_id, pattern, line, exercise_id FROM session_shadow_displays WHERE flow = ${flow} AND session_id = ${sessionId}`;
      const pattern = shadowPattern(row?.pattern);
      if (!row || !pattern) return null;
      return this.present({
        shadowId: row.shadow_id, pattern, line: row.line, exerciseId: row.exercise_id == null ? null : Number(row.exercise_id), pending: stillPending(pattern, row.exercise_id, items),
      });
    });
  }

  private ready() {
    return hasDbChange(this.prisma, 'shadowDisplay');
  }

  /** The Shadows that can show themselves: a known pattern, a line and a silhouette, of an active Shield. */
  private candidates(db: Db) {
    return db.$queryRaw<Candidate[]>`
      SELECT s.id, s.display_pattern, s.display_line
      FROM shadows s JOIN shadow_categories c ON c.id = s.shadow_category_id JOIN shields sh ON sh.id = c.shield_id
      WHERE sh.active = true AND s.display_pattern = ANY(${SHADOW_PATTERNS.map((p) => p.id)}::text[]) AND COALESCE(s.display_line, '') <> ''
        AND EXISTS (SELECT 1 FROM active_storage_attachments a WHERE a.record_type = ${SHADOW_CLASS} AND a.record_id = s.id AND a.name = ${SILHOUETTE})
      ORDER BY s.id`;
  }

  private async present(s: Shown) {
    const [shadow] = await this.prisma.$queryRaw<{ name: string }[]>`SELECT name FROM shadows WHERE id = ${s.shadowId}`;
    const files = await this.storage.filesForMany(SHADOW_CLASS, [s.shadowId], [SILHOUETTE]);
    const silhouetteUrl = files.get(String(s.shadowId))?.[SILHOUETTE]?.url;
    // Without its silhouette there is nothing to show (never the colour image).
    if (!shadow || !silhouetteUrl) return null;
    const { id, moment, delayMs, durationMs, pausesTimer, actions } = s.pattern;
    return {
      shadowId: Number(s.shadowId), name: shadow.name, silhouetteUrl, line: s.line,
      pattern: id, moment, delayMs, durationMs, pausesTimer, exerciseId: s.exerciseId, pending: s.pending, actions,
    };
  }

  private async safely<T>(fallback: T, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      this.logger.error(`No Shadow shown: ${(e as Error).message}`);
      return fallback;
    }
  }
}
