import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { AppError } from '../common/app-error';
import { ContentVersionsService } from '../lesson/content-versions.service';
import { ExerciseContent, generateVariant, isGradable, loadExercisesByIds } from '../lesson/exercise-content';
import { AnswerShapeError, correctAnswerOf, grade } from '../lesson/grading';
import { OptionKeys } from '../lesson/option-keys';
import { ImageLinks, toPublic, withImages } from '../lesson/public-view';
import { ProfileService } from '../profile/profile.service';
import { ATTEMPT_TTL_SECONDS, AttemptClaims, AttemptSource, readAttempt, signAttempt } from './attempt-token';

type Row = Record<string, any>;

export interface ChallengeFilters {
  lessonId?: number;
  microLessonId?: number;
  unitId?: number;
}

/**
 * Challenge and AHA exercises, served by the same rule as the lesson flow (exercise-mode.ts): a
 * Template gets new values for every new attempt, a Regular exercise is served exactly as saved.
 * Grading is on the server; the attempt itself travels in a signed token (attempt-token.ts).
 * Selection follows Rails: AHA = the newest AHA exercise of the student's current unit; Challenge =
 * a random challenge / both exercise of the given lesson, micro lesson or unit.
 */
@Injectable()
export class PracticeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: ContentVersionsService,
    private readonly storage: StorageService,
    private readonly profiles: ProfileService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  private secret(): string {
    const secret = this.env.app.jwtSecret;
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Challenges and AHA are not configured on the server (APP_JWT_SECRET).');
    return secret;
  }

  private async student(accountId: bigint) {
    const [r] = await this.prisma.$queryRaw<Row[]>`
      SELECT a.app_language_id, p.country_id FROM accounts a
      LEFT JOIN LATERAL (SELECT country_id FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${accountId}`;
    if (!r) throw new AppError(401, 'SESSION_REVOKED');
    return { languageId: r.app_language_id == null ? null : BigInt(r.app_language_id), countryId: r.country_id == null ? null : BigInt(r.country_id) };
  }

  /** The newest AHA exercise of the student's current unit (the selected one, any grade). */
  async aha(accountId: bigint) {
    const { unit } = await this.profiles.currentUnit(accountId);
    if (!unit) throw new AppError(404, 'NO_EXERCISE', 'No unit is selected yet, so there is no AHA exercise.');
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT id FROM bx_block_assessmenttest_assessments WHERE is_aha = true AND unit_id = ${unit.id} ORDER BY created_at DESC, id DESC LIMIT 20`;
    return this.firstServable(accountId, rows.map((r) => BigInt(r.id)), 'aha');
  }

  /** A random challenge exercise of the lesson, micro lesson or unit (Rails challenge_assessment). */
  async challenge(accountId: bigint, f: ChallengeFilters) {
    const s = await this.student(accountId);
    const where = [Prisma.sql`category_type IN (1, 2)`, Prisma.sql`is_aha IS NOT TRUE`];
    if (f.lessonId) where.push(Prisma.sql`lesson_id = ${f.lessonId}`);
    if (f.microLessonId) where.push(Prisma.sql`micro_lesson_id = ${f.microLessonId}`);
    if (f.unitId) where.push(Prisma.sql`unit_id = ${f.unitId}`);
    if (s.countryId != null) where.push(Prisma.sql`(country_id = ${s.countryId} OR country_id IS NULL)`);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT id FROM bx_block_assessmenttest_assessments WHERE ${Prisma.join(where, ' AND ')} ORDER BY random() LIMIT 20`;
    return this.firstServable(accountId, rows.map((r) => BigInt(r.id)), 'challenge');
  }

  /** The first exercise that can be served: a broken template (it cannot make a question) is skipped. */
  private async firstServable(accountId: bigint, ids: bigint[], src: AttemptSource) {
    const s = await this.student(accountId);
    const secret = this.secret();
    for (const c of await loadExercisesByIds(this.prisma, ids, s.languageId)) {
      const seed = randomInt(1, 2 ** 31 - 1);
      const content = c.variables?.length ? generateVariant(c, seed) : c;
      if (!content) continue;
      const v = await this.versions.idFor(this.prisma, 'exercise', c.exerciseId, s.languageId ?? 0n, c);
      const token = signAttempt(secret, { a: String(accountId), e: c.exerciseId, v: String(v), s: seed, src, exp: Math.floor(Date.now() / 1000) + ATTEMPT_TTL_SECONDS });
      return this.view(content, seed, token, src, !!c.variables?.length);
    }
    throw new AppError(404, 'NO_EXERCISE', src === 'aha' ? 'No AHA exercise is available for this unit yet.' : 'No challenge exercise is available here yet.');
  }

  private async view(content: ExerciseContent, seed: number, token: string, src: AttemptSource, template: boolean) {
    const keys = new OptionKeys(content, this.secret(), seed);
    const images = await this.images(content);
    return {
      source: src,
      mode: template ? ('template' as const) : ('regular' as const),
      gradable: isGradable(content),
      exercise: toPublic(content, seed, images, keys),
      attemptToken: token,
    };
  }

  private async images(c: ExerciseContent): Promise<ImageLinks> {
    const withBlob = c.images.filter((i) => i.blobId != null);
    const urls = await this.storage.urlsForBlobs(withBlob.map((i) => i.blobId!));
    return new Map(withBlob.map((i) => [i.contentImageId, urls.get(String(i.blobId)) ?? null]));
  }

  /** The attempt's question again, exactly as served (same frozen content, same seed). */
  private async attempt(accountId: bigint, token: unknown) {
    const secret = this.secret();
    const claims = readAttempt(secret, token);
    if (!claims || claims.a !== String(accountId)) throw new AppError(400, 'ATTEMPT_INVALID', 'This attempt is not valid any more: get the exercise again.');
    const original = (await this.versions.get<ExerciseContent>(this.prisma, [BigInt(claims.v)])).get(claims.v);
    if (!original) throw new AppError(400, 'ATTEMPT_INVALID', 'This attempt is not valid any more: get the exercise again.');
    const content = original.variables?.length ? generateVariant(original, claims.s) : original;
    if (!content) throw new AppError(400, 'ATTEMPT_INVALID', 'This attempt is not valid any more: get the exercise again.');
    return { claims, content, keys: new OptionKeys(content, secret, claims.s) };
  }

  async answer(accountId: bigint, token: unknown, answer: unknown) {
    const { claims, content, keys } = await this.attempt(accountId, token);
    if (!isGradable(content)) throw new AppError(422, 'NOT_GRADABLE', 'This is a memory card: ask for the solution to see its back.');
    let g;
    try {
      g = grade(content, keys.answerIn(answer), claims.p ?? null);
    } catch (e) {
      if (e instanceof AnswerShapeError) throw new AppError(422, 'VALIDATION_FAILED', e.message, { answer: [e.message] });
      throw e;
    }
    const next: AttemptClaims = { ...claims, p: g.progress };
    return {
      result: g.outcome,
      steps: keys.steps(g.progress),
      // Step progress travels in the token: send the new one with the next answer of this exercise.
      attemptToken: signAttempt(this.secret(), next),
      ...(g.outcome === 'correct' ? { correctAnswer: keys.answerOut(correctAnswerOf(content)) } : {}),
    };
  }

  async hint(accountId: bigint, token: unknown) {
    const { content } = await this.attempt(accountId, token);
    return { hint: withImages(content.hint, content, await this.images(content)) };
  }

  /** The worked solution and the correct answer (a memory card: its back). */
  async solution(accountId: bigint, token: unknown) {
    const { content, keys } = await this.attempt(accountId, token);
    const images = await this.images(content);
    const correct = correctAnswerOf(content) as Record<string, unknown> | null;
    return {
      solution: withImages(content.solution, content, images),
      correctAnswer: keys.answerOut(correct),
      ...(correct && 'back' in correct ? { back: withImages(String(correct.back ?? ''), content, images) } : {}),
    };
  }
}
