import { Body, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { EXERCISE_DOCS, EXERCISE_ERRORS, exerciseActionErrors } from '../common/exercise-session.docs';
import { ApiData, ApiDataExamples, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { LESSON_EXAMPLES as EX } from './lesson.examples';
import {
  actionResultSchema,
  actionSchema,
  answerSchema,
  ApiIds,
  exerciseParam,
  exitSchema,
  lessonParam,
  microLessonParam,
  openedSchema,
  pauseSchema,
  sessionParam,
  sessionSummarySchema,
  sessionViewSchema,
  shownSchema,
  startSessionSchema,
  summaryViewedSchema,
} from './lesson.schemas';
import { ExerciseAction, LessonService } from './lesson.service';

type E = [number, ErrorCode, string];
const NOT_READY: E = [503, 'NEEDS_DB_CHANGE', 'Database changes 007 and 011 are not applied'];
const NOT_FOUND: E = [404, 'NOT_FOUND', 'No such lesson, or no such Lesson session for this user'];
const ML_NOT_FOUND: E = [404, 'NOT_FOUND', 'No such session for this user, or the micro lesson is not in it'];
const { closed: CLOSED, paused: PAUSED, afterRetry: AFTER_RETRY } = EXERCISE_ERRORS;
const ACTION = exerciseActionErrors(NOT_READY);

/**
 * The Lesson, in one Swagger group (App - Lesson). Its session, pause, exit and exercise routes have the same names,
 * payloads and answers as Puzzle Mix and Training Arena (common/exercise-session.*); the Lesson's own: its micro
 * lessons (`opened`, `summary-viewed`, exercises grouped by micro lesson) and `shown`. A memory card is answered
 * with `{ reveal: true }`; the Lesson completes by itself when its last exercise is finished.
 * - time: the server's clock (no seconds from the app), exercises only: `shown` when an exercise appears on screen
 *   starts its clock; theory and videos are not timed. `pause` when the app goes to the background or the Lesson
 *   screen is left; only `start` (the student opens the Lesson again) resumes. Sessions never expire.
 * - exercises are graded by the server: send what the user chose, never whether it is right. Wrong: the app
 *   shows Retry, then Hint, Solution and Skip. XP: 10 when the first answer is right, 5 when right after a wrong
 *   answer (with or without Hint), 0 for Solution and Skip. There is no endpoint that adds XP directly.
 */
@AppApiController('', APP_TAGS.lesson)
@AppAuth()
@GuestAccess()
export class LessonController {
  constructor(private readonly sessions: LessonService) {}

  // ---------------------------------------------------------------- the session

  @Post('lessons/:lessonId/sessions')
  @GuestAccess({ start: true })
  @ApiIds('lessonId')
  @ApiOperation({
    summary: EXERCISE_DOCS.start('Lesson', 'lesson').summary,
    description:
      EXERCISE_DOCS.start('Lesson', 'lesson').description +
      'The Lesson\'s micro lessons and exercises are frozen for the session: the same content, option order and generated numbers come back after an app restart. ' +
      'Exercise content never includes correct answers. An open Lesson whose exercises were all finished before completion became automatic completes on start.',
  })
  @ApiJsonBody(startSessionSchema)
  @ApiData(201, 'Started (200 when resumed)', sessionViewSchema, EX.view)
  @ApiErrors([NOT_FOUND, [422, 'LESSON_NOT_AVAILABLE', 'The lesson has no micro lessons yet'], NOT_READY])
  async start(@Param() params: Record<string, string>, @Body(new ZodPipe(startSessionSchema)) body: z.output<typeof startSessionSchema>, @CurrentPrincipal() me: AppPrincipal, @Res({ passthrough: true }) res: Response) {
    const { lessonId } = parseOrThrow(lessonParam, params);
    const data = await this.sessions.start(me.accountId, BigInt(lessonId), body.restart);
    res.status(data.session.resumed ? 200 : 201);
    return { data };
  }

  @Get('lesson-sessions/current')
  @ApiOperation(EXERCISE_DOCS.current('Lesson'))
  @ApiData(200, 'The latest Lesson or null', sessionViewSchema.nullable(), EX.view)
  @ApiErrors([NOT_READY])
  async current(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.sessions.current(me.accountId) };
  }

  @Get('lesson-sessions/:sessionId')
  @ApiIds('sessionId')
  @ApiOperation(EXERCISE_DOCS.get('Lesson'))
  @ApiData(200, 'The session', sessionViewSchema, EX.view)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.sessions.view(me.accountId, BigInt(sessionId)) };
  }

  @Post('lesson-sessions/:sessionId/pause')
  @GuestAccess({ pause: true })
  @ApiIds('sessionId')
  @HttpCode(200)
  @ApiOperation({
    summary: EXERCISE_DOCS.pause('Lesson').summary,
    description: EXERCISE_DOCS.pause('Lesson').description + 'Lesson: on an exercise send its `exerciseId` (the stretch is counted to it); on theory, a video or the summary send nothing (not timed).',
  })
  @ApiJsonBody(pauseSchema)
  @ApiData(200, 'Paused (or unchanged)', sessionSummarySchema, EX.pause)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async pause(@Param() params: Record<string, string>, @Body(new ZodPipe(pauseSchema)) body: z.output<typeof pauseSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.sessions.pause(me.accountId, BigInt(sessionId), body) };
  }

  @Post('lesson-sessions/:sessionId/exit')
  @ApiIds('sessionId')
  @HttpCode(200)
  @ApiOperation({ summary: EXERCISE_DOCS.exit('Lesson').summary, description: EXERCISE_DOCS.exit('Lesson').description + 'Lesson: nothing is counted for the screen left.' })
  @ApiData(200, 'Exited', exitSchema, EX.exit)
  @ApiErrors([NOT_FOUND, CLOSED, NOT_READY])
  async exit(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.sessions.exit(me.accountId, BigInt(sessionId)) };
  }

  // ---------------------------------------------------------------- micro lessons (Lesson only)

  @Post('lesson-sessions/:sessionId/micro-lessons/:microLessonId/opened')
  @ApiIds('sessionId', 'microLessonId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'A micro lesson was opened (Lesson only)',
    description: 'Records the first opening in this session (curriculum progress). Repeats are ignored. Not timed. A Lesson without exercises completes when its last micro lesson is opened.',
  })
  @ApiData(200, 'Recorded', openedSchema, { microLessonId: 77, firstTime: true, goals: null, bananaReward: null })
  @ApiErrors([ML_NOT_FOUND, CLOSED, PAUSED, NOT_READY])
  async opened(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, microLessonId } = parseOrThrow(microLessonParam, params);
    return { data: await this.sessions.opened(me.accountId, BigInt(sessionId), microLessonId) };
  }

  @Post('lesson-sessions/:sessionId/micro-lessons/:microLessonId/summary-viewed')
  @ApiIds('sessionId', 'microLessonId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Summary video watched to the end (Lesson only)',
    description:
      '50 XP the first time ever for this micro lesson (also counts summaries viewed in the old app). The micro lesson must belong to the ' +
      'session and have a summary video; the Lesson may already be completed (the video can come after its last exercise). ' +
      'Calling again answers `alreadyViewed: true` and 0 XP. Not timed.',
  })
  @ApiData(200, 'Recorded', summaryViewedSchema, { microLessonId: 77, alreadyViewed: false, xpAwarded: 50, xpCredited: 50 })
  @ApiErrors([ML_NOT_FOUND, [409, 'SESSION_CLOSED', 'The Lesson was exited'], PAUSED, [422, 'NO_SUMMARY_VIDEO', 'This micro lesson has no summary video'], NOT_READY])
  async summaryViewed(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, microLessonId } = parseOrThrow(microLessonParam, params);
    return { data: await this.sessions.summaryViewed(me.accountId, BigInt(sessionId), microLessonId) };
  }

  // ---------------------------------------------------------------- exercises

  private act(params: Record<string, string>, me: AppPrincipal, action: ExerciseAction, body: z.output<typeof actionSchema> & { answer?: unknown }) {
    const { sessionId, exerciseId } = parseOrThrow(exerciseParam, params);
    return this.sessions.act(me.accountId, BigInt(sessionId), exerciseId, action, body);
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/shown')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'An exercise is on screen (Lesson only)',
    description:
      'Send when an exercise appears (first time, or again after going back to theory or a video): its clock starts. Nothing is counted for what was ' +
      'on screen before: only exercises are timed. Puzzle Mix and Training Arena need no such call (their exercises come one after another).',
  })
  @ApiData(200, 'Clock started', shownSchema, EX.shown)
  @ApiErrors([EXERCISE_ERRORS.notFound, CLOSED, PAUSED, NOT_READY])
  async shown(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = parseOrThrow(exerciseParam, params);
    return { data: await this.sessions.shown(me.accountId, BigInt(sessionId), exerciseId) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/answer')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({
    summary: EXERCISE_DOCS.answer.summary,
    description:
      EXERCISE_DOCS.answer.description +
      'Lesson: a memory card (`content.type.kind` memory) is answered with `{ "reveal": true }`: `result: revealed`, the back of the card in `back`, 0 XP. ' +
      'When the last exercise is finished the Lesson completes: `session.status` completed, with `grade` and `minutes` for the result screen, and `bananaReward` when a banana is shown there (Banana Rewards).',
  })
  @ApiJsonBody(answerSchema)
  @ApiDataExamples(200, 'Checked', actionResultSchema, {
    correct: { summary: 'Correct, the Lesson goes on', value: EX.answer },
    completes: { summary: 'The last exercise: the Lesson completes', value: EX.answerCompletes },
    memoryCard: { summary: 'A memory card turned over ({ reveal: true })', value: EX.answerMemoryCard },
  })
  @ApiErrors(ACTION)
  async answer(@Param() params: Record<string, string>, @Body(new ZodPipe(answerSchema)) body: z.output<typeof answerSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'answer', body) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/hint')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.hint)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The hint', actionResultSchema, EX.hint)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'hint', body) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/solution')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.solution)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The solution', actionResultSchema, EX.solution)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'solution', body) };
  }

  @Post('lesson-sessions/:sessionId/exercises/:exerciseId/skip')
  @ApiIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.skip)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Skipped', actionResultSchema, EX.skip)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'skip', body) };
  }
}
