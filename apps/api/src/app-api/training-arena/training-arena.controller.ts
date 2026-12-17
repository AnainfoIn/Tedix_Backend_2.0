import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { EXERCISE_DOCS, EXERCISE_ERRORS, exerciseActionErrors } from '../common/exercise-session.docs';
import { ApiData, ApiDataExamples, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { TRAINING_EXAMPLES as EX } from './training-arena.examples';
import {
  actionResultSchema,
  actionSchema,
  answerSchema,
  ApiTrainingIds,
  exerciseParam,
  unitsQuery,
  unitsSchema,
  unitParam,
  sessionParam,
  shadowSchema,
  startResultSchema,
  startSchema,
  summarySchema,
  viewSchema,
} from './training-arena.schemas';
import { TrainingAction, TrainingArenaService } from './training-arena.service';

type E = [number, ErrorCode, string];
const NOT_READY: E = [503, 'NEEDS_DB_CHANGE', 'Database changes 007 and 012 are not applied'];
const { notFound: NOT_FOUND, closed: CLOSED, afterRetry: AFTER_RETRY } = EXERCISE_ERRORS;
const ACTION = exerciseActionErrors(NOT_READY, EXERCISE_ERRORS.notCurrent);

/**
 * Training Arena: 15 Challenge exercises from all the lessons of one unit, asked one after another; with at least 10
 * correct answers a Shadow is claimed, once per unit. 5 minutes of active time, counted by the server (no live window).
 * Its session, pause, exit and exercise routes have the same names, payloads and answers as the Lesson flow and
 * Puzzle Mix (common/exercise-session.*); its own: the unit list, the 5-minute clock (`remainingSeconds`, `time_up`),
 * the joining XP, the Shadow, `current`.
 *
 * Flow: GET /training-arena/units?mainId= → POST /training-arena/{unitId}/sessions → act on `session.nextExerciseId` at
 * /training-arena-sessions/{sessionId}/exercises/{exerciseId}/answer → completes with the 15th exercise →
 * POST .../shadow when `shadow.canClaim`. Leaving: .../pause (keeps the time left) or .../exit. Coming back: start
 * the same unit again (it resumes with the time it had left).
 */
@AppApiController('', APP_TAGS.trainingArena)
@AppAuth()
@GuestAccess()
export class TrainingArenaController {
  constructor(private readonly training: TrainingArenaService) {}

  @Get('training-arena/units')
  @ApiQuery({ name: 'mainId', type: 'integer', required: true, description: 'Main id from the curriculum', example: 5 })
  @ApiOperation({
    summary: 'Units of a main for Training Arena',
    description:
      'Each unit of the main with its `availability` for a run of 15 (Challenge exercises of all its lessons and micro lessons, Templates making up the rest; ' +
      '`CHALLENGE_EXERCISES_NOT_AVAILABLE` or `NOT_ENOUGH_EXERCISES` otherwise), whether its Shadow was already earned, and its run in progress (`activeSessionId`). Mains of any grade of the user\'s country.',
  })
  @ApiData(200, 'The list', unitsSchema, EX.units)
  @ApiErrors([[404, 'NOT_FOUND', 'No such main in your country']])
  async units(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { mainId } = parseOrThrow(unitsQuery, query);
    return { data: await this.training.units(me.accountId, mainId) };
  }

  // ---------------------------------------------------------------- the session

  @Post('training-arena/:unitId/sessions')
  @GuestAccess({ start: true })
  @ApiTrainingIds('unitId')
  @ApiOperation({
    summary: EXERCISE_DOCS.start('Training Arena', 'unit').summary,
    description:
      EXERCISE_DOCS.start('Training Arena', 'unit').description +
      'Training Arena: 15 exercises from the Challenge exercises of all the micro lessons of all the unit\'s lessons, shuffled (a random 15 when there are more); when there are fewer, Templates make up the rest. ' +
      'Gives the joining XP (20, at most twice a day, as Rails). 5 minutes of active time (`remainingSeconds`; no live window): a run whose time is used up is never resumed (a new one starts). ' +
      'The Shadow needs 10 correct answers (`targetCorrect: 10`). One open run per unit; runs of other units stay, each resumable. ' +
      'A unit where no run can be made is not an error: HTTP 200 with `availability.availability`, `session: null`, and nothing changed.',
  })
  @ApiJsonBody(startSchema)
  @ApiData(201, 'Started (200 when resumed, or when the unit is not available: see `availability`)', startResultSchema, EX.start)
  @ApiErrors([[404, 'NOT_FOUND', 'No such unit in your country'], NOT_READY])
  async start(
    @Param() params: Record<string, string>,
    @Body(new ZodPipe(startSchema)) body: z.output<typeof startSchema>,
    @CurrentPrincipal() me: AppPrincipal,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { unitId } = parseOrThrow(unitParam, params);
    const data = await this.training.start(me.accountId, BigInt(unitId), body.restart);
    res.status(data.session && !data.session.resumed ? 201 : 200);
    return { data };
  }

  @Get('training-arena-sessions/current')
  @ApiOperation(EXERCISE_DOCS.current('Training Arena'))
  @ApiData(200, 'The latest Training Arena or null', viewSchema.nullable(), EX.view)
  @ApiErrors([NOT_READY])
  async current(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.training.current(me.accountId) };
  }

  @Get('training-arena-sessions/:sessionId')
  @ApiTrainingIds('sessionId')
  @ApiOperation(EXERCISE_DOCS.get('Training Arena'))
  @ApiData(200, 'The session', viewSchema, EX.view)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.training.view(me.accountId, BigInt(sessionId)) };
  }

  @Post('training-arena-sessions/:sessionId/pause')
  @GuestAccess({ pause: true })
  @ApiTrainingIds('sessionId')
  @HttpCode(200)
  @ApiOperation({ summary: EXERCISE_DOCS.pause('Training Arena').summary, description: EXERCISE_DOCS.pause('Training Arena').description + 'Training Arena: the stretch is counted to the current exercise and `remainingSeconds` is kept; when it uses up the 5 minutes, the run ends as timeout instead.' })
  @ApiData(200, 'Paused (or unchanged, or timed out)', summarySchema, EX.pause)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async pause(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.training.pause(me.accountId, BigInt(sessionId)) };
  }

  @Post('training-arena-sessions/:sessionId/exit')
  @ApiTrainingIds('sessionId')
  @HttpCode(200)
  @ApiOperation({ summary: EXERCISE_DOCS.exit('Training Arena').summary, description: EXERCISE_DOCS.exit('Training Arena').description + 'No Shadow. When the stretch since the last call uses up the 5 minutes, the run ends as timeout.' })
  @ApiData(200, 'Ended', summarySchema, EX.exit)
  @ApiErrors([NOT_FOUND, CLOSED, NOT_READY])
  async exit(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.training.exit(me.accountId, BigInt(sessionId)) };
  }

  @Post('training-arena-sessions/:sessionId/shadow')
  @ApiTrainingIds('sessionId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Claim the Shadow',
    description:
      'After a completed run with at least 10 correct answers: unlocks the next Shadow (or gives 50 XP when every Shadow is already unlocked), as Rails. ' +
      'Once per unit: a later run of the same unit answers SHADOW_ALREADY_UNLOCKED (`errors.reason`: `session` or `unit`).',
  })
  @ApiData(200, 'Unlocked', shadowSchema, EX.shadow)
  @ApiErrors([
    NOT_FOUND,
    [409, 'SESSION_NOT_COMPLETED', 'The run is not completed'],
    [409, 'SHADOW_NOT_EARNED', 'Fewer than 10 correct answers in the run'],
    [409, 'SHADOW_ALREADY_UNLOCKED', 'Already earned for this run or this unit'],
    NOT_READY,
  ])
  async shadow(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.training.claimShadow(me.accountId, BigInt(sessionId)) };
  }

  // ---------------------------------------------------------------- exercises

  private act(params: Record<string, string>, me: AppPrincipal, action: TrainingAction, body: z.output<typeof actionSchema> & { answer?: unknown }) {
    const { sessionId, exerciseId } = parseOrThrow(exerciseParam, params);
    return this.training.act(me.accountId, BigInt(sessionId), exerciseId, action, body);
  }

  @Post('training-arena-sessions/:sessionId/exercises/:exerciseId/answer')
  @ApiTrainingIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: EXERCISE_DOCS.answer.summary, description: EXERCISE_DOCS.answer.description + ' Training Arena: the 15th finished exercise completes the run; when the 5 minutes ran out first, `result: time_up` (the action is not taken; the run is ended as timeout).' })
  @ApiJsonBody(answerSchema)
  @ApiDataExamples(200, 'Checked', actionResultSchema, {
    correct: { summary: 'Correct, the run goes on', value: EX.answer },
    timeUp: { summary: 'The 5 minutes ran out first: time_up, the run is ended', value: EX.timeUp },
  })
  @ApiErrors(ACTION)
  async answer(@Param() params: Record<string, string>, @Body(new ZodPipe(answerSchema)) body: z.output<typeof answerSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'answer', body) };
  }

  @Post('training-arena-sessions/:sessionId/exercises/:exerciseId/hint')
  @ApiTrainingIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.hint)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The hint', actionResultSchema, EX.hint)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'hint', body) };
  }

  @Post('training-arena-sessions/:sessionId/exercises/:exerciseId/solution')
  @ApiTrainingIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.solution)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The solution', actionResultSchema, EX.solution)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'solution', body) };
  }

  @Post('training-arena-sessions/:sessionId/exercises/:exerciseId/skip')
  @ApiTrainingIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.skip)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Skipped', actionResultSchema, EX.skip)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'skip', body) };
  }
}
