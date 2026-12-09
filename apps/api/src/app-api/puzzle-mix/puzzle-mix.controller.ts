import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { EXERCISE_DOCS, EXERCISE_ERRORS, exerciseActionErrors } from '../common/exercise-session.docs';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { PUZZLE_EXAMPLES as EX } from './puzzle-mix.examples';
import {
  actionResultSchema,
  actionSchema,
  answerSchema,
  ApiPuzzleIds,
  exerciseParam,
  lessonsQuery,
  lessonsSchema,
  lessonParam,
  sessionParam,
  shadowSchema,
  startResultSchema,
  startSchema,
  summarySchema,
  viewSchema,
} from './puzzle-mix.schemas';
import { PuzzleAction, PuzzleMixService } from './puzzle-mix.service';

type E = [number, ErrorCode, string];
const NOT_READY: E = [503, 'NEEDS_DB_CHANGE', 'Database changes 007, 008 and 011 are not applied'];
const { notFound: NOT_FOUND, closed: CLOSED, afterRetry: AFTER_RETRY } = EXERCISE_ERRORS;
const ACTION = exerciseActionErrors(NOT_READY, EXERCISE_ERRORS.notCurrent);

/**
 * Puzzle Mix: the Challenge exercises of one lesson, asked one after another until 5 are answered correctly; then a
 * Shadow is claimed (once per lesson). No time limit (count-up clock in the app; the server counts the time).
 * Its session, pause, exit and exercise routes have the same names, payloads and answers as the Lesson flow and
 * Training Arena (common/exercise-session.*); its own: the lesson list, `targetCorrect`, the Shadow, `current`.
 *
 * Flow: GET /puzzle-mix/lessons?unitId= (availability, Shadows, runs in progress) → POST /puzzle-mix/{lessonId}/sessions →
 * act on `session.nextExerciseId` at /puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/answer (Retry, then Hint,
 * Solution, Skip after a wrong answer) → completes by itself at 5 correct → POST .../shadow. Leaving: .../pause
 * (keeps it) or .../exit (ends it). Coming back: start the same lesson again (it resumes).
 */
@AppApiController('', APP_TAGS.puzzleMix)
@AppAuth()
export class PuzzleMixController {
  constructor(private readonly puzzle: PuzzleMixService) {}

  @Get('puzzle-mix/lessons')
  @ApiQuery({ name: 'unitId', type: 'integer', required: true, description: 'Unit id from the curriculum', example: 7 })
  @ApiOperation({
    summary: 'Lessons of a unit for Puzzle Mix',
    description:
      'Each lesson of the unit with its `availability` for a run of 10 (Challenge exercises of all its micro lessons, Templates making up the rest; ' +
      '`CHALLENGE_EXERCISES_NOT_AVAILABLE` or `NOT_ENOUGH_EXERCISES` otherwise), whether its Shadow was already earned, and its run in progress (`activeSessionId`). Units of any grade of the user\'s country.',
  })
  @ApiData(200, 'The list', lessonsSchema, EX.lessons)
  @ApiErrors([[404, 'NOT_FOUND', 'No such unit in your country']])
  async lessons(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { unitId } = parseOrThrow(lessonsQuery, query);
    return { data: await this.puzzle.lessons(me.accountId, unitId) };
  }

  // ---------------------------------------------------------------- the session

  @Post('puzzle-mix/:lessonId/sessions')
  @ApiPuzzleIds('lessonId')
  @ApiOperation({
    summary: EXERCISE_DOCS.start('Puzzle Mix', 'lesson').summary,
    description:
      EXERCISE_DOCS.start('Puzzle Mix', 'lesson').description +
      'Puzzle Mix: 10 exercises from the Challenge exercises of all the lesson\'s micro lessons, shuffled (a random 10 when there are more); when there are fewer, Templates make up the rest with other values. ' +
      'The run completes at 5 correct answers (`targetCorrect: 5`). One open run per lesson; runs of other lessons stay, each resumable. ' +
      'A lesson where no run can be made is not an error: HTTP 200 with `availability.availability` (`CHALLENGE_EXERCISES_NOT_AVAILABLE`, `NOT_ENOUGH_EXERCISES`), `session: null`, and nothing changed.',
  })
  @ApiJsonBody(startSchema)
  @ApiData(201, 'Started (200 when resumed, or when the lesson is not available: see `availability`)', startResultSchema, EX.start)
  @ApiErrors([[404, 'NOT_FOUND', 'No such lesson in your country'], NOT_READY])
  async start(
    @Param() params: Record<string, string>,
    @Body(new ZodPipe(startSchema)) body: z.output<typeof startSchema>,
    @CurrentPrincipal() me: AppPrincipal,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { lessonId } = parseOrThrow(lessonParam, params);
    const data = await this.puzzle.start(me.accountId, BigInt(lessonId), body.restart);
    res.status(data.session && !data.session.resumed ? 201 : 200);
    return { data };
  }

  @Get('puzzle-mix-sessions/current')
  @ApiOperation(EXERCISE_DOCS.current('Puzzle Mix'))
  @ApiData(200, 'The latest Puzzle Mix or null', viewSchema.nullable(), EX.view)
  @ApiErrors([NOT_READY])
  async current(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.puzzle.current(me.accountId) };
  }

  @Get('puzzle-mix-sessions/:sessionId')
  @ApiPuzzleIds('sessionId')
  @ApiOperation(EXERCISE_DOCS.get('Puzzle Mix'))
  @ApiData(200, 'The session', viewSchema, EX.view)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.puzzle.view(me.accountId, BigInt(sessionId)) };
  }

  @Post('puzzle-mix-sessions/:sessionId/pause')
  @ApiPuzzleIds('sessionId')
  @HttpCode(200)
  @ApiOperation({ summary: EXERCISE_DOCS.pause('Puzzle Mix').summary, description: EXERCISE_DOCS.pause('Puzzle Mix').description + 'Puzzle Mix: the stretch is counted to the current exercise.' })
  @ApiData(200, 'Paused (or unchanged)', summarySchema, EX.pause)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async pause(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.puzzle.pause(me.accountId, BigInt(sessionId)) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exit')
  @ApiPuzzleIds('sessionId')
  @HttpCode(200)
  @ApiOperation({ summary: EXERCISE_DOCS.exit('Puzzle Mix').summary, description: EXERCISE_DOCS.exit('Puzzle Mix').description + 'No Shadow.' })
  @ApiData(200, 'Ended', summarySchema, EX.exit)
  @ApiErrors([NOT_FOUND, CLOSED, NOT_READY])
  async exit(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.puzzle.exit(me.accountId, BigInt(sessionId)) };
  }

  @Post('puzzle-mix-sessions/:sessionId/shadow')
  @ApiPuzzleIds('sessionId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Claim the Shadow',
    description:
      'After a completed run: unlocks the next Shadow (or gives 50 XP when every Shadow is already unlocked), as Rails. ' +
      'Once per lesson: completing the same lesson again answers SHADOW_ALREADY_UNLOCKED (`errors.reason`: `session` or `lesson`).',
  })
  @ApiData(200, 'Unlocked', shadowSchema, EX.shadow)
  @ApiErrors([
    NOT_FOUND,
    [409, 'SESSION_NOT_COMPLETED', 'The run is not completed'],
    [409, 'SHADOW_ALREADY_UNLOCKED', 'Already earned for this run or this lesson'],
    NOT_READY,
  ])
  async shadow(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.puzzle.claimShadow(me.accountId, BigInt(sessionId)) };
  }

  // ---------------------------------------------------------------- exercises

  private act(params: Record<string, string>, me: AppPrincipal, action: PuzzleAction, body: z.output<typeof actionSchema> & { answer?: unknown }) {
    const { sessionId, exerciseId } = parseOrThrow(exerciseParam, params);
    return this.puzzle.act(me.accountId, BigInt(sessionId), exerciseId, action, body);
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/answer')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: EXERCISE_DOCS.answer.summary, description: EXERCISE_DOCS.answer.description + ' Puzzle Mix: the 5th correct answer completes the run; the 10th finished exercise without 5 ends it (`out_of_questions`).' })
  @ApiJsonBody(answerSchema)
  @ApiData(200, 'Checked', actionResultSchema, EX.answer)
  @ApiErrors(ACTION)
  async answer(@Param() params: Record<string, string>, @Body(new ZodPipe(answerSchema)) body: z.output<typeof answerSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'answer', body) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/hint')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.hint)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The hint', actionResultSchema, EX.hint)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'hint', body) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/solution')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.solution)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The solution', actionResultSchema, EX.solution)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'solution', body) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/skip')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.skip)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Skipped', actionResultSchema, EX.skip)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'skip', body) };
  }
}
