import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { tidyDocument } from '../../swagger';
import { AppAuthGuard } from '../common/app-auth.guard';
import { PuzzleMixController } from './puzzle-mix.controller';
import { PuzzleMixService } from './puzzle-mix.service';

/** Every Puzzle Mix route is in the Swagger document, in its own group, with its body, response and errors. */
describe('Puzzle Mix in Swagger', () => {
  it('documents the whole flow', async () => {
    const mod = await Test.createTestingModule({ controllers: [PuzzleMixController], providers: [{ provide: PuzzleMixService, useValue: {} }] })
      .overrideGuard(AppAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = mod.createNestApplication();
    await app.init();
    const doc = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().build()));
    const ops = Object.entries(doc.paths).flatMap(([path, item]) => Object.entries(item as Record<string, any>).map(([m, op]) => ({ route: `${m.toUpperCase()} ${path}`, op })));
    expect(ops.map((o) => o.route).sort()).toEqual(
      [
        'GET /api/v1/puzzle-mix/lessons',
        'POST /api/v1/puzzle-mix/sessions',
        'POST /api/v1/puzzle-mix/{lessonId}/sessions',
        'GET /api/v1/puzzle-mix-sessions/current',
        'GET /api/v1/puzzle-mix-sessions/{sessionId}',
        'POST /api/v1/puzzle-mix-sessions/{sessionId}/exit',
        'POST /api/v1/puzzle-mix-sessions/{sessionId}/pause',
        'POST /api/v1/puzzle-mix-sessions/{sessionId}/shadow',
        'POST /api/v1/puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/answer',
        'POST /api/v1/puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/hint',
        'POST /api/v1/puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/solution',
        'POST /api/v1/puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/skip',
      ].sort(),
    );
    for (const { route, op } of ops) {
      expect([route, op.tags]).toEqual([route, ['App - Puzzle Mix']]);
      expect([route, !!op.summary]).toEqual([route, true]);
      expect([route, Object.keys(op.responses).some((c) => c.startsWith('2'))]).toEqual([route, true]);
    }
    const answer = ops.find((o) => o.route.endsWith('/answer'))!.op;
    expect(answer.requestBody).toBeDefined();
    expect(Object.keys(answer.responses)).toEqual(expect.arrayContaining(['200', '404', '409']));
    expect(JSON.stringify(answer.responses['409'])).toMatch(/NOT_CURRENT_EXERCISE/);
    expect(answer.parameters.map((p: any) => p.name).sort()).toEqual(['exerciseId', 'sessionId']);
    const start = ops.find((o) => o.route === 'POST /api/v1/puzzle-mix/{lessonId}/sessions')!.op;
    expect(start.parameters.map((p: any) => p.name)).toEqual(['lessonId']);
    expect(JSON.stringify(start.requestBody)).not.toMatch(/lessonId/);
    const mix = ops.find((o) => o.route === 'POST /api/v1/puzzle-mix/sessions')!.op;
    expect(JSON.stringify(mix.requestBody)).toMatch(/lessonIds/);
    expect(Object.keys(mix.responses)).toEqual(expect.arrayContaining(['201', '404', '422', '503']));
    expect(JSON.stringify(doc)).not.toMatch(/\{position\}|itemId/);
    expect(JSON.stringify(start.responses)).not.toMatch(/PUZZLE_NOT_AVAILABLE/);
    expect(JSON.stringify(start.responses['201'])).toMatch(/CHALLENGE_EXERCISES_NOT_AVAILABLE/);
    await app.close();
  });
});
