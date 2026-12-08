import { Body, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import {
  actionResultSchema,
  actionSchema,
  answerSchema,
  ApiIds,
  completeSchema,
  exerciseParam,
  exitSchema,
  historySchema,
  lessonParam,
  microLessonParam,
  openedSchema,
  sessionParam,
  sessionViewSchema,
  startSessionSchema,
  summaryViewedSchema,
} from './lesson.schemas';
import { LessonService } from './lesson.service';

const NOT_READY: [number, 'NEEDS_DB_CHANGE', string] = [503, 'NEEDS_DB_CHANGE', 'Database change 007 is not applied'];
const NOT_FOUND: [number, 'NOT_FOUND', string] = [404, 'NOT_FOUND', 'No such lesson or session for this user'];
const CLOSED: [number, 'SESSION_CLOSED', string] = [409, 'SESSION_CLOSED', 'The session is completed, exited or expired (24 hours without activity)'];
const COMMON: Array<[number, ErrorCode, string]> = [
  [404, 'NOT_FOUND', 'No such session for this user, or the exercise is not in it'],
  [409, 'SESSION_CLOSED', 'The session is completed, exited or expired'],
  [409, 'EXERCISE_CLOSED', 'The exercise is already finished'],
  [409, 'REQUEST_ID_REUSED', 'This requestId was used for a different action'],
  [503, 'NEEDS_DB_CHANGE', 'Database change 007 is not applied'],
];
const AFTER_RETRY: [number, ErrorCode, string] = [409, 'RETRY_REQUIRED', 'Only after a wrong answer (the Retry screen)'];

/**
 * The lesson flow, in one Swagger group (App - Lesson):
 * - the session: start (or resume) freezes the lesson's content for the session, so admin edits made
 *   later do not change it; then `complete`, or `exit` to leave early;
 * - per micro lesson: `opened` and the summary video (`summary-viewed`, 50 XP once);
 * - its exercises, graded by the server: send what the user chose, never whether it is right. Wrong:
 *   the app shows Retry, then Hint, Solution and Skip. XP: 10 when the first answer is right, 5 when
 *   right after a wrong answer (with or without Hint), 0 for Solution and Skip. There is no endpoint
 *   that adds XP directly.
 */
@AppApiController('', APP_TAGS.lesson)
@AppAuth()
export class LessonController {
  constructor(private readonly sessions: LessonService) {}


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

  // ---------------------------------------------------------------- micro lessons


  @Post('lesson-sessions/:sessionId/micro-lessons/:microLessonId/summary-viewed')
  @ApiIds('sessionId', 'microLessonId')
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

  // ---------------------------------------------------------------- exercises


  private ids(params: Record<string, string>) {
    const p = parseOrThrow(exerciseParam, params);
    return { sessionId: BigInt(p.sessionId), exerciseId: p.exerciseId };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/answer')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Check an answer',
    description:
      'Send every Check, wrong answers included. `result`: `correct` (finished, XP awarded), `wrong` (retry count +1: show Retry), or ' +
      '`step_correct` (Tap and Pair, Find the Mistake: one step right, keep going). The answer\'s form depends on `content.type.kind`.',
  })
  @ApiJsonBody(answerSchema)
  @ApiData(200, 'Checked', actionResultSchema)
  @ApiErrors([...COMMON, [422, 'NOT_GRADABLE', 'A memory card: use reveal']])
  async answer(@Param() params: Record<string, string>, @Body(new ZodPipe(answerSchema)) body: z.output<typeof answerSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'answer', body) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/hint')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the hint', description: 'After a wrong answer. The next right answer still gives 5 XP.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The hint', actionResultSchema)
  @ApiErrors([...COMMON, AFTER_RETRY])
  async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'hint', body) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/solution')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Show the solution', description: 'After a wrong answer. Finishes the exercise with 0 XP and returns the solution and the correct answer; Continue just moves on.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The solution', actionResultSchema)
  @ApiErrors([...COMMON, AFTER_RETRY])
  async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'solution', body) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/skip')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Skip the exercise', description: 'After a wrong answer. Finishes the exercise with 0 XP.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Skipped', actionResultSchema)
  @ApiErrors([...COMMON, AFTER_RETRY])
  async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'skip', body) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/reveal')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reveal a memory card', description: 'Memory cards only: returns the back of the card and finishes it with 0 XP (not graded).' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Revealed', actionResultSchema)
  @ApiErrors(COMMON)
  async reveal(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'reveal', body) };
  }
}
