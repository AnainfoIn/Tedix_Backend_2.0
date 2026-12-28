import { Inject, Injectable } from '@nestjs/common';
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
import { ATTEMPT_TTL_SECONDS, AttemptClaims, readAttempt, signAttempt } from './attempt-token';

type Row = Record<string, any>;

/**
 * One exercise outside a session (the AHA of the Guest Flow, app-api/guest), served by the same rule as the lesson flow
 * (exercise-mode.ts): a Template gets new values for every new attempt, a Regular exercise is served exactly as saved.
 * Grading is on the server; the attempt itself travels in a signed token (attempt-token.ts). The caller picks the exercises.
 */
@Injectable()
export class PracticeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly versions: ContentVersionsService,
    private readonly storage: StorageService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  private secret(): string {
    const secret = this.env.app.jwtSecret;
    if (!secret) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'AHA is not configured on the server (APP_JWT_SECRET).');
    return secret;
  }

  private async languageOf(accountId: bigint): Promise<bigint | null> {
    const [r] = await this.prisma.$queryRaw<Row[]>`SELECT app_language_id FROM accounts WHERE id = ${accountId}`;
    if (!r) throw new AppError(401, 'SESSION_REVOKED');
    return r.app_language_id == null ? null : BigInt(r.app_language_id);
  }

  /** A new attempt of the first of `ids` that can be served; null when none can. `keep`: only the ones it lets through. */
  async serve(accountId: bigint, ids: bigint[], keep = (list: ExerciseContent[]) => list) {
    const languageId = await this.languageOf(accountId);
    const secret = this.secret();
    for (const c of keep(await loadExercisesByIds(this.prisma, ids, languageId))) {
      const seed = randomInt(1, 2 ** 31 - 1);
      const content = c.variables?.length ? generateVariant(c, seed) : c;
      if (!content) continue;
      const v = await this.versions.idFor(this.prisma, 'exercise', c.exerciseId, languageId ?? 0n, c);
      const token = signAttempt(secret, { a: String(accountId), e: c.exerciseId, v: String(v), s: seed, exp: Math.floor(Date.now() / 1000) + ATTEMPT_TTL_SECONDS });
      return this.view(content, seed, token, !!c.variables?.length);
    }
    return null;
  }

  private async view(content: ExerciseContent, seed: number, token: string, template: boolean) {
    const keys = new OptionKeys(content, this.secret(), seed);
    const images = await this.images(content);
    return {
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
    if (!isGradable(content)) throw new AppError(422, 'NOT_GRADABLE', 'This is a memory card: it has no answer to check.');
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
}
