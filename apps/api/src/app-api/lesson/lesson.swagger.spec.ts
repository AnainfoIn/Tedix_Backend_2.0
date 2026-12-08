import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { tidyDocument } from '../../swagger';
import { AppAuthGuard } from '../common/app-auth.guard';
import { LessonController } from './lesson.controller';
import { LessonService } from './lesson.service';

/** The lesson flow is one controller and one Swagger group; its routes did not change. */
describe('Lesson flow in Swagger', () => {
  it('documents every route under App - Lesson', async () => {
    const mod = await Test.createTestingModule({ controllers: [LessonController], providers: [{ provide: LessonService, useValue: {} }] })
      .overrideGuard(AppAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = mod.createNestApplication();
    await app.init();
    const doc = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().build()));
    const ops = Object.entries(doc.paths).flatMap(([path, item]) => Object.entries(item as Record<string, any>).map(([m, op]) => ({ route: `${m.toUpperCase()} ${path}`, op })));
    expect(ops.map((o) => o.route).sort()).toEqual(
      [
        'POST /api/v1/lessons/{lessonId}/sessions',
        'GET /api/v1/lesson-sessions/{sessionId}',
        'GET /api/v1/lesson-sessions/{sessionId}/history',
        'POST /api/v1/lesson-sessions/{sessionId}/micro-lessons/{microLessonId}/opened',
        'POST /api/v1/lesson-sessions/{sessionId}/micro-lessons/{microLessonId}/summary-viewed',
        'POST /api/v1/lesson-sessions/{sessionId}/complete',
        'POST /api/v1/lesson-sessions/{sessionId}/exit',
        'POST /api/v1/lesson-sessions/{sessionId}/exercises/{exerciseId}/answer',
        'POST /api/v1/lesson-sessions/{sessionId}/exercises/{exerciseId}/hint',
        'POST /api/v1/lesson-sessions/{sessionId}/exercises/{exerciseId}/solution',
        'POST /api/v1/lesson-sessions/{sessionId}/exercises/{exerciseId}/skip',
        'POST /api/v1/lesson-sessions/{sessionId}/exercises/{exerciseId}/reveal',
      ].sort(),
    );
    for (const { route, op } of ops) {
      expect([route, op.tags]).toEqual([route, ['App - Lesson']]);
      expect([route, !!op.summary]).toEqual([route, true]);
    }
    const answer = ops.find((o) => o.route.endsWith('/answer'))!.op;
    expect(answer.parameters.map((p: any) => p.name).sort()).toEqual(['exerciseId', 'sessionId']);
    const viewed = ops.find((o) => o.route.endsWith('/summary-viewed'))!.op;
    expect(viewed.parameters.map((p: any) => p.name).sort()).toEqual(['microLessonId', 'sessionId']);
    await app.close();
  });
});
