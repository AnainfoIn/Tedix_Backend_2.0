import { Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { usableExercises } from '../common/question-plan';
import { PracticeService } from '../practice/practice.service';
import { GuestAccountsRepository } from './guest-accounts.repository';
import { GUEST_PREFERRED, plain } from './guest-defaults.service';
import { GuestService } from './guest.service';

/** Exercises read at once while looking for one that can be served. */
const BATCH = 20;
/** Devices remembered; past it the ones not seen for longest are forgotten. */
const MAX_DEVICES = 10_000;

/**
 * Which AHA exercises each device was given. Every Explore makes a new guest, so it is kept by device and not by guest. In
 * memory on purpose (no table): after a restart, or on another server, an exercise can come again.
 */
export class SeenExercises {
  private readonly devices = new Map<string, number[]>();

  constructor(private readonly max = MAX_DEVICES) {}

  /** `ids` in the order to try them: the ones not given yet, then the others from the one given longest ago to the last one. */
  order(device: string, ids: number[]): number[] {
    const seen = this.devices.get(device) ?? [];
    const at = new Map(seen.map((id, i) => [id, i]));
    return [...shuffled(ids.filter((id) => !at.has(id))), ...ids.filter((id) => at.has(id)).sort((a, b) => at.get(a)! - at.get(b)!)];
  }

  add(device: string, id: number): void {
    const seen = (this.devices.get(device) ?? []).filter((x) => x !== id);
    this.devices.delete(device); // to the end: the most recent
    this.devices.set(device, [...seen, id]);
    if (this.devices.size > this.max) this.devices.delete(this.devices.keys().next().value!);
  }
}

function shuffled(ids: number[]): number[] {
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The AHA exercise of the Guest Flow (Welcome > Explore): any exercise marked AHA of Romania, whatever its grade, lesson or micro
 * lesson, another one on each request. Served and graded like the other exercises (PracticeService); a right answer gives the
 * guest's 50 XP, once (GuestService.ahaCompleted). No exercise: `fallback`, and the app shows its own.
 */
@Injectable()
export class GuestAhaService {
  private readonly seen = new SeenExercises();

  constructor(
    private readonly prisma: PrismaService,
    private readonly guests: GuestAccountsRepository,
    private readonly guest: GuestService,
    private readonly practice: PracticeService,
  ) {}

  async exercise(accountId: bigint) {
    const device = (await this.live(accountId)).device_id_hash ?? String(accountId);
    const ids = this.seen.order(device, await this.romanianAha());
    for (let i = 0; i < ids.length; i += BATCH) {
      const served = await this.practice.serve(accountId, ids.slice(i, i + BATCH).map(BigInt), usableExercises);
      if (!served) continue;
      this.seen.add(device, served.exercise.exerciseId);
      return { ...served, source: 'exercise' as const };
    }
    return { source: 'fallback' as const };
  }

  /** `xp` only with the right answer; `alreadyCredited` when this guest got its AHA XP before. */
  async answer(accountId: bigint, token: unknown, answer: unknown) {
    await this.live(accountId);
    const graded = await this.practice.answer(accountId, token, answer);
    return { ...graded, xp: graded.result === 'correct' ? await this.guest.ahaCompleted(accountId) : null };
  }

  async hint(accountId: bigint, token: unknown) {
    await this.live(accountId);
    return this.practice.hint(accountId, token);
  }

  private async live(accountId: bigint) {
    await this.guest.ready();
    const row = await this.guests.live(this.prisma, accountId);
    if (!row) throw new AppError(403, 'GUEST_ONLY', 'This AHA exercise is for guests only.');
    return row;
  }

  private async romanianAha(): Promise<number[]> {
    const countries = await this.prisma.$queryRaw<{ id: bigint; name: string | null }[]>`SELECT id, name FROM account_block_countries`;
    const romania = countries.filter((c) => plain(c.name) === plain(GUEST_PREFERRED.country)).map((c) => c.id);
    if (!romania.length) return [];
    const rows = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM bx_block_assessmenttest_assessments WHERE is_aha IS TRUE AND country_id = ANY(${romania}::bigint[]) ORDER BY id`;
    return rows.map((r) => Number(r.id));
  }
}
