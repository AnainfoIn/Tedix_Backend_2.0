import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { tidyDocument } from '../../swagger';
import { AppAuthGuard } from '../common/app-auth.guard';
import { StatsController } from './stats.controller';
import { overviewSchema, periodStatsSchema, STATS_EXAMPLES, statsQuery } from './stats.schemas';
import { StatsService } from './stats.service';
import { STATS_SOURCES } from './stats.sources';

describe('Stats API', () => {
  it('the request: a week by default, only real dates', () => {
    expect(statsQuery.parse({})).toEqual({ period: 'week' });
    expect(statsQuery.parse({ period: 'year', date: '2028-02-29' })).toEqual({ period: 'year', date: '2028-02-29' });
    for (const q of [{ period: 'day' }, { date: '2026-02-29' }, { date: '18-11-2026' }, { date: '' }, { date: ['2026-01-01', '2026-01-02'] }]) expect(statsQuery.safeParse(q).success).toBe(false);
  });

  it('the Swagger examples match their schemas', () => {
    expect(overviewSchema.parse(STATS_EXAMPLES.overview)).toEqual(STATS_EXAMPLES.overview);
    expect(periodStatsSchema.parse(STATS_EXAMPLES.period)).toEqual(STATS_EXAMPLES.period);
  });

  it('every table of sessions is read once; Lessons are not challenges', () => {
    expect(STATS_SOURCES.map((s) => [s.sessions, s.beaten?.correct ?? null])).toEqual([
      ['lesson_sessions', null], ['puzzle_mix_sessions', 5], ['arena_sessions', 10], ['weekly_challenge_sessions', 'all'],
    ]);
  });

  it('documents the routes, with the token', async () => {
    const mod = await Test.createTestingModule({ controllers: [StatsController], providers: [{ provide: StatsService, useValue: {} }] })
      .overrideGuard(AppAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = mod.createNestApplication();
    await app.init();
    const doc = tidyDocument(SwaggerModule.createDocument(app, new DocumentBuilder().build()));
    await app.close();
    expect(Object.keys(doc.paths).sort()).toEqual(['/api/v1/me/stats', '/api/v1/me/stats/overview']);
    const [period, overview] = [doc.paths['/api/v1/me/stats'].get!, doc.paths['/api/v1/me/stats/overview'].get!];
    for (const op of [period, overview]) expect([op.tags, op.security, !!op.responses['200'], !!op.responses['401']]).toEqual([['App - Stats'], [{ app: [] }], true, true]);
    expect((period.parameters as Array<{ name: string; required?: boolean }>).map((p) => [p.name, p.required])).toEqual([['period', false], ['date', false]]);
    for (const code of ['PERIOD_OUT_OF_RANGE', 'VALIDATION_FAILED']) expect(JSON.stringify(period.responses['422'])).toContain(code);
  });
});
