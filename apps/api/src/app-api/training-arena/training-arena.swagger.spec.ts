import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { tidyDocument } from '../../swagger';
import { AppAuthGuard } from '../common/app-auth.guard';
import { TrainingArenaController } from './training-arena.controller';
import { TrainingArenaService } from './training-arena.service';

/** Every Training Arena route is in the Swagger document, in its own group, with its body, response and errors. */
describe('Training Arena in Swagger', () => {
  it('documents the whole flow', async () => {
    const mod = await Test.createTestingModule({ controllers: [TrainingArenaController], providers: [{ provide: TrainingArenaService, useValue: {} }] })
      .overrideGuard(AppAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = mod.createNestApplication();
    await app.init();
    const doc = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().build()));
    const ops = Object.entries(doc.paths).flatMap(([path, item]) => Object.entries(item as Record<string, any>).map(([m, op]) => ({ route: `${m.toUpperCase()} ${path}`, op })));
    expect(ops.map((o) => o.route).sort()).toEqual(
      [
        'GET /api/v1/training-arena/units',
        'POST /api/v1/training-arena/{unitId}/sessions',
        'GET /api/v1/training-arena-sessions/current',
        'GET /api/v1/training-arena-sessions/{sessionId}',
        'POST /api/v1/training-arena-sessions/{sessionId}/exit',
        'POST /api/v1/training-arena-sessions/{sessionId}/pause',
        'POST /api/v1/training-arena-sessions/{sessionId}/shadow',
        'POST /api/v1/training-arena-sessions/{sessionId}/exercises/{exerciseId}/answer',
        'POST /api/v1/training-arena-sessions/{sessionId}/exercises/{exerciseId}/hint',
        'POST /api/v1/training-arena-sessions/{sessionId}/exercises/{exerciseId}/solution',
        'POST /api/v1/training-arena-sessions/{sessionId}/exercises/{exerciseId}/skip',
      ].sort(),
    );
    for (const { route, op } of ops) {
      expect([route, op.tags]).toEqual([route, ['App - Training Arena']]);
      expect([route, !!op.summary]).toEqual([route, true]);
      expect([route, Object.keys(op.responses).some((c) => c.startsWith('2'))]).toEqual([route, true]);
    }
    const answer = ops.find((o) => o.route.endsWith('/answer'))!.op;
    expect(answer.requestBody).toBeDefined();
    expect(JSON.stringify(answer.responses['409'])).toMatch(/NOT_CURRENT_EXERCISE/);
    expect(answer.parameters.map((p: any) => p.name).sort()).toEqual(['exerciseId', 'sessionId']);
    const start = ops.find((o) => o.route === 'POST /api/v1/training-arena/{unitId}/sessions')!.op;
    expect(start.parameters.map((p: any) => p.name)).toEqual(['unitId']);
    expect(JSON.stringify(start.responses)).not.toMatch(/TRAINING_NOT_AVAILABLE/);
    expect(JSON.stringify(start.responses['201'])).toMatch(/CHALLENGE_EXERCISES_NOT_AVAILABLE/);
    const shadow = ops.find((o) => o.route.endsWith('/shadow'))!.op;
    expect(JSON.stringify(shadow.responses['409'])).toMatch(/SHADOW_NOT_EARNED/);
    const units = ops.find((o) => o.route === 'GET /api/v1/training-arena/units')!.op;
    expect(units.parameters.map((p: any) => p.name)).toEqual(['mainId']);
    expect(JSON.stringify(units.responses['200'])).toMatch(/available/);
    expect(JSON.stringify(units.responses['200'])).toMatch(/NOT_ENOUGH_EXERCISES/);
    await app.close();
  });
});
