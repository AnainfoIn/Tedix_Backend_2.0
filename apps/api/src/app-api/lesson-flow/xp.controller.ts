import { HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, parseOrThrow } from '../common/validation';
import { ApiIds, microLessonParam, summaryViewedSchema } from './lesson-flow.schemas';
import { LessonSessionsService } from './lesson-sessions.service';

/**
 * XP the app reports an event for. There is no endpoint that adds XP directly: exercise XP comes from
 * App - Exercises, and this one only pays when the server's own checks pass.
 */
@AppApiController('lesson-sessions/:sessionId/micro-lessons/:microLessonId', APP_TAGS.xp)
@AppAuth()
@ApiIds('sessionId', 'microLessonId')
export class XpController {
  constructor(private readonly sessions: LessonSessionsService) {}

  @Post('summary-viewed')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Summary video watched to the end',
    description:
      '50 XP the first time ever for this micro lesson (also counts summaries viewed in the old app). The micro lesson must belong to the ' +
      'session and have a summary video. Calling again answers `alreadyViewed: true` and 0 XP.',
  })
  @ApiData(200, 'Recorded', summaryViewedSchema)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such session for this user, or the micro lesson is not in it'],
    [409, 'SESSION_CLOSED', 'The session is completed, exited or expired'],
    [422, 'NO_SUMMARY_VIDEO', 'This micro lesson has no summary video'],
    [503, 'NEEDS_DB_CHANGE', 'Database change 007 is not applied'],
  ])
  async summaryViewed(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, microLessonId } = parseOrThrow(microLessonParam, params);
    return { data: await this.sessions.summaryViewed(me.accountId, BigInt(sessionId), microLessonId) };
  }
}
