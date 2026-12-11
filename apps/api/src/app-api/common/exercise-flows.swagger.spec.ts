import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { tidyDocument } from '../../swagger';
import { LessonController } from '../lesson/lesson.controller';
import { LessonService } from '../lesson/lesson.service';
import { PuzzleMixController } from '../puzzle-mix/puzzle-mix.controller';
import { PuzzleMixService } from '../puzzle-mix/puzzle-mix.service';
import { TrainingArenaController } from '../training-arena/training-arena.controller';
import { TrainingArenaService } from '../training-arena/training-arena.service';
import { WeeklyChallengeController } from '../weekly-challenge/weekly-challenge.controller';
import { WeeklyChallengeService } from '../weekly-challenge/weekly-challenge.service';
import { PeriodicArenaController, SpecialArenaController } from '../campaign-arena/campaign-arena.controller';
import { CampaignArenaService } from '../campaign-arena/campaign-arena.service';
import { AppAuthGuard } from './app-auth.guard';

/**
 * The exercise flows (Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic Arena, Special Arena) answer their common routes the same way: same summaries, the same exercise
 * schema, the same common session fields, and a response example on every success answer.
 */
const FLOWS = {
  lesson: '/api/v1/lesson-sessions',
  puzzleMix: '/api/v1/puzzle-mix-sessions',
  training: '/api/v1/training-arena-sessions',
  weekly: '/api/v1/weekly-challenge-sessions',
  periodic: '/api/v1/periodic-arena-sessions',
  special: '/api/v1/special-arena-sessions',
};
const COMMON = [
  ['get', '/current'],
  ['get', '/{sessionId}'],
  ['post', '/{sessionId}/pause'],
  ['post', '/{sessionId}/exit'],
  ['post', '/{sessionId}/exercises/{exerciseId}/answer'],
  ['post', '/{sessionId}/exercises/{exerciseId}/hint'],
  ['post', '/{sessionId}/exercises/{exerciseId}/solution'],
  ['post', '/{sessionId}/exercises/{exerciseId}/skip'],
] as const;
const SESSION_FIELDS = ['sessionId', 'status', 'endedReason', 'paused', 'pausedAt', 'resumed', 'startedAt', 'completedAt', 'languageId', 'nextExerciseId', 'nextPosition', 'xpEarned', 'timeSpentSeconds', 'timeSpent', 'progress'];

describe('the exercise flows in Swagger', () => {
  let doc: any;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [LessonController, PuzzleMixController, TrainingArenaController, WeeklyChallengeController, PeriodicArenaController, SpecialArenaController],
      providers: [
        { provide: LessonService, useValue: {} },
        { provide: PuzzleMixService, useValue: {} },
        { provide: TrainingArenaService, useValue: {} },
        { provide: WeeklyChallengeService, useValue: {} },
        { provide: CampaignArenaService, useValue: {} },
      ],
    })
      .overrideGuard(AppAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = mod.createNestApplication();
    await app.init();
    doc = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().build()));
    await app.close();
  });
  const op = (path: string, method: string) => doc.paths[path]?.[method];
  const ok = (o: any) => Object.entries(o.responses).find(([code]) => code.startsWith('2'))![1] as any;
  const data = (o: any) => ok(o).content['application/json'].schema.properties.data;

  it('the common routes exist in every flow, with the same summary and parameters', () => {
    for (const [method, suffix] of COMMON) {
      const ops = Object.values(FLOWS).map((base) => op(base + suffix, method));
      expect([suffix, ops.every(Boolean)]).toEqual([suffix, true]);
      // The same wording, naming each flow (Pause the Lesson / Pause the Puzzle Mix / ... / Pause the Weekly Challenge).
      expect([suffix, new Set(ops.map((o) => o.summary.replace(/Lesson|Puzzle Mix|Training Arena|Weekly Challenge|Periodic Arena|Special Arena/, 'FLOW'))).size]).toEqual([suffix, 1]);
      expect([suffix, new Set(ops.map((o) => JSON.stringify((o.parameters ?? []).map((p: any) => p.name).sort()))).size]).toEqual([suffix, 1]);
    }
  });

  it('the exercise actions take the same body and answer the same exercise schema', () => {
    for (const [, suffix] of COMMON.filter(([, s]) => s.includes('/exercises/'))) {
      const ops = Object.values(FLOWS).map((base) => op(base + suffix, 'post'));
      expect(new Set(ops.map((o) => JSON.stringify(o.requestBody))).size).toBe(1);
      expect(new Set(ops.map((o) => JSON.stringify(data(o).properties.exercise))).size).toBe(1);
      for (const o of ops) expect(Object.keys(data(o).properties)).toEqual(expect.arrayContaining(['result', 'exercise', 'xpAwarded', 'xpCredited', 'session']));
    }
  });

  it('every session has the common fields; every exercise list item the common exercise fields', () => {
    for (const base of Object.values(FLOWS)) {
      const view = data(op(base + '/{sessionId}', 'get'));
      expect(Object.keys(view.properties.session.properties)).toEqual(expect.arrayContaining(SESSION_FIELDS));
      const list = view.properties.exercises ?? view.properties.microLessons.items.properties.exercises;
      expect(Object.keys(list.items.properties)).toEqual(
        expect.arrayContaining(['exerciseId', 'position', 'state', 'attempts', 'retryCount', 'hintUsed', 'xpAwarded', 'timeSpentSeconds', 'steps', 'microLessonId', 'template', 'gradable', 'content', 'result']),
      );
      expect(JSON.stringify(view)).not.toMatch(/"questions"|questionCount|remainingQuestions/);
    }
  });

  it('every success answer of the flows has an example', () => {
    const missing: string[] = [];
    for (const [path, item] of Object.entries<any>(doc.paths)) {
      for (const [method, o] of Object.entries<any>(item)) {
        const res = ok(o);
        const json = res.content?.['application/json'];
        if (!json?.example && !json?.examples) missing.push(`${method.toUpperCase()} ${path}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
