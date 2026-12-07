import { Body, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import {
  completeSchema,
  ApiIds,
  exitSchema,
  historySchema,
  lessonParam,
  microLessonParam,
  openedSchema,
  sessionParam,
  sessionViewSchema,
  startSessionSchema,
} from './lesson-flow.schemas';
import { LessonSessionsService } from './lesson-sessions.service';

const NOT_READY: [number, 'NEEDS_DB_CHANGE', string] = [503, 'NEEDS_DB_CHANGE', 'Database change 007 is not applied'];
const NOT_FOUND: [number, 'NOT_FOUND', string] = [404, 'NOT_FOUND', 'No such lesson or session for this user'];
const CLOSED: [number, 'SESSION_CLOSED', string] = [409, 'SESSION_CLOSED', 'The session is completed, exited or expired (24 hours without activity)'];

/**
 * A lesson run. Start (or resume) freezes the lesson's content for the session: admin edits made later
 * do not change it. Then, per micro lesson: `opened`, the summary video (`summary-viewed`, App - XP) and
 * its exercises (App - Exercises). Finish with `complete`, or `exit` to leave early.
 */
@AppApiController('', APP_TAGS.lessonSessions)
@AppAuth()
export class LessonSessionsController {
  constructor(private readonly sessions: LessonSessionsService) {}

  @Post('lessons/:lessonId/sessions')
  @ApiIds('lessonId')
  @ApiOperation({
    summary: 'Start or resume a lesson',
    description:
      'Resumes the open session of this lesson when it was active in the last 24 hours (`session.resumed: true`, HTTP 200). ' +
      'Otherwise ends old ones and starts a new session (HTTP 201) with the lesson\'s micro lessons and exercises frozen: the same content, ' +
      'option order and generated numbers come back after an app restart. Exercise content never includes correct answers. ' +
      'Continue at `session.nextExerciseId`.',
  })
  @ApiJsonBody(startSessionSchema)
  @ApiData(201, 'Started (200 when resumed)', sessionViewSchema)
  @ApiErrors([NOT_FOUND, [422, 'LESSON_NOT_AVAILABLE', 'The lesson has no micro lessons yet'], NOT_READY])
  async start(@Param() params: Record<string, string>, @Body(new ZodPipe(startSessionSchema)) body: z.output<typeof startSessionSchema>, @CurrentPrincipal() me: AppPrincipal, @Res({ passthrough: true }) res: Response) {
    const { lessonId } = parseOrThrow(lessonParam, params);
    const data = await this.sessions.start(me.accountId, BigInt(lessonId), body.restart);
    res.status(data.session.resumed ? 200 : 201);
    return { data };
  }

  @Get('lesson-sessions/:sessionId')
  @ApiIds('sessionId')
  @ApiOperation({ summary: 'A session with its frozen content and progress', description: 'The same data as start, e.g. after an app restart.' })
  @ApiData(200, 'The session', sessionViewSchema)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.sessions.view(me.accountId, BigInt(sessionId)) };
  }

  @Get('lesson-sessions/:sessionId/history')
  @ApiIds('sessionId')
  @ApiOperation({ summary: 'What was answered', description: 'Per exercise: the question as the user saw it, the final answer, result, retries, hint and XP. Any status.' })
  @ApiData(200, 'History', historySchema)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async history(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.sessions.history(me.accountId, BigInt(sessionId)) };
  }

  @Post('lesson-sessions/:sessionId/micro-lessons/:microLessonId/opened')
  @ApiIds('sessionId', 'microLessonId')
  @HttpCode(200)
  @ApiOperation({ summary: 'A micro lesson was opened', description: 'Records the first opening in this session (curriculum progress). Repeats are ignored.' })
  @ApiData(200, 'Recorded', openedSchema)
  @ApiErrors([NOT_FOUND, CLOSED, NOT_READY])
  async opened(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, microLessonId } = parseOrThrow(microLessonParam, params);
    return { data: await this.sessions.opened(me.accountId, BigInt(sessionId), microLessonId) };
  }

  @Post('lesson-sessions/:sessionId/complete')
  @ApiIds('sessionId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Finish the lesson',
    description: 'Every exercise must be finished (correct, Solution, Skip, or revealed for memory cards). Completing again returns the same summary. Counts for daily goals.',
  })
  @ApiData(200, 'Result screen data', completeSchema)
  @ApiErrors([NOT_FOUND, [409, 'SESSION_INCOMPLETE', 'Some exercises are not finished; `errors.exercises` lists them'], [409, 'SESSION_CLOSED', 'The session was exited or expired'], NOT_READY])
  async complete(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.sessions.complete(me.accountId, BigInt(sessionId)) };
  }

  @Post('lesson-sessions/:sessionId/exit')
  @ApiIds('sessionId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Leave the lesson early', description: 'XP already earned stays. Starting the lesson again begins a new session.' })
  @ApiData(200, 'Exited', exitSchema)
  @ApiErrors([NOT_FOUND, CLOSED, NOT_READY])
  async exit(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.sessions.exit(me.accountId, BigInt(sessionId)) };
  }
}
