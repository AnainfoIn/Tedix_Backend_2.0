import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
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
  startMixSchema,
  startSchema,
  summarySchema,
  viewSchema,
} from './puzzle-mix.schemas';
import { PUZZLE_MAX_LESSONS } from './puzzle-mix.rules';
import { PuzzleAction, PuzzleMixService } from './puzzle-mix.service';

type E = [number, ErrorCode, string];
const NOT_READY: E = [503, 'NEEDS_DB_CHANGE', 'Database changes 007, 008, 011 and 017 are not applied'];
const { notFound: NOT_FOUND, closed: CLOSED, afterRetry: AFTER_RETRY } = EXERCISE_ERRORS;
const ACTION = exerciseActionErrors(NOT_READY, EXERCISE_ERRORS.notCurrent);

/**
 * Puzzle Mix: the Challenge exercises of 1 to 5 lessons of a unit, asked one after another until 5 are answered
 * correctly; then a Shadow is claimed (each lesson once a day, Romania time). No time limit (count-up clock in the app; the server counts the time).
 * Its session, pause, exit and exercise routes have the same names, payloads and answers as the Lesson flow and
 * Training Arena (common/exercise-session.*); its own: the lesson list, `targetCorrect`, the Shadow, `current`.
 *
 * Flow: GET /puzzle-mix/lessons?unitId= (availability, Shadows, runs in progress) → POST /puzzle-mix/sessions { lessonIds } →
 * act on `session.nextExerciseId` at /puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/answer (Retry, then Hint,
 * Solution, Skip after a wrong answer) → completes by itself at 5 correct → POST .../shadow. Leaving: .../pause
 * (keeps it) or .../exit (ends it). Coming back: start the same selection again (it resumes).
 * POST /puzzle-mix/{lessonId}/sessions is the same for one lesson.
 */
@AppApiController('', APP_TAGS.puzzleMix)
@AppAuth()
@GuestAccess()
export class PuzzleMixController {
  constructor(private readonly puzzle: PuzzleMixService) {}

  @Get('puzzle-mix/lessons')
  @ApiQuery({ name: 'unitId', type: 'integer', required: true, description: 'Unit id from the curriculum', example: 7 })
  @ApiOperation({
    summary: 'Lessons of a unit for Puzzle Mix',
    description:
      'Each lesson of the unit with its `availability` for a run of 10 (Challenge exercises of all its micro lessons, Templates making up the rest; ' +
      '`CHALLENGE_EXERCISES_NOT_AVAILABLE` or `NOT_ENOUGH_EXERCISES` otherwise), whether it can be picked in a mix (`selectable`), whether it gave its Shadow today, and the runs in progress (`activeSessionId`: of this lesson alone; `activeSessions`: every selection). Units of any grade of the user\'s country.',
  })
  @ApiData(200, 'The list', lessonsSchema, EX.lessons)
  @ApiErrors([[404, 'NOT_FOUND', 'No such unit in your country'], NOT_READY])
  async lessons(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { unitId } = parseOrThrow(lessonsQuery, query);
    return { data: await this.puzzle.lessons(me.accountId, unitId) };
  }

  // ---------------------------------------------------------------- the session

  @Post('puzzle-mix/sessions')
  @GuestAccess({ start: true })
  @ApiOperation({
    summary: 'Start or resume a Puzzle Mix of several lessons',
    description:
      `Body \`lessonIds\`: 1 to ${PUZZLE_MAX_LESSONS} lessons of one unit. Resumes the open run of the same selection (any order; \`session.resumed: true\`, HTTP 200) with its frozen exercises, or starts one; ` +
      '`restart: true` ends that run first. Runs of other selections stay, each resumable, even when they share lessons. ' +
      'The 10 exercises are split equally (3 lessons: 4, 3, 3); what a lesson cannot fill goes to the others (`availability.lessons[].planned`), and the lessons take turns. The run completes at 5 correct answers (`targetCorrect: 5`). ' +
      'A selection where 10 exercises cannot be made is not an error: HTTP 200 with `availability.availability`, `session: null`, and nothing changed. ' +
      'Then it is played with the same /puzzle-mix-sessions routes as a run of one lesson.',
  })
  @ApiJsonBody(startMixSchema)
  @ApiData(201, 'Started (200 when resumed, or when the selection is not available: see `availability`)', startResultSchema, EX.startMix)
  @ApiErrors([
    [404, 'NOT_FOUND', 'One of the lessons does not exist in your country'],
    [422, 'VALIDATION_FAILED', `No lesson, more than ${PUZZLE_MAX_LESSONS}, or lessons of different units (\`errors.lessonIds\`)`],
    NOT_READY,
  ])
  async startMix(@Body(new ZodPipe(startMixSchema)) body: z.output<typeof startMixSchema>, @CurrentPrincipal() me: AppPrincipal, @Res({ passthrough: true }) res: Response) {
    return this.started(await this.puzzle.startMix(me.accountId, body.lessonIds.map(BigInt), body.restart), res);
  }

  private started(data: Awaited<ReturnType<PuzzleMixService['startMix']>>, res: Response) {
    res.status(data.session && !data.session.resumed ? 201 : 200);
    return { data };
  }

  @Post('puzzle-mix/:lessonId/sessions')
  @GuestAccess({ start: true })
  @ApiPuzzleIds('lessonId')
  @ApiOperation({
    summary: EXERCISE_DOCS.start('Puzzle Mix', 'lesson').summary,
    description:
      EXERCISE_DOCS.start('Puzzle Mix', 'lesson').description +
      'The same as POST /puzzle-mix/sessions with this lesson alone. Puzzle Mix: 10 exercises from the Challenge exercises of all the lesson\'s micro lessons, shuffled (a random 10 when there are more); when there are fewer, Templates make up the rest with other values. ' +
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
    return this.started(await this.puzzle.start(me.accountId, BigInt(lessonId), body.restart), res);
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
  @GuestAccess({ pause: true })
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
      'Each lesson once a day: the day the run was completed, Romania time, however late it is claimed. A claim uses up every lesson of the run for that day; a run needs one lesson still unused, with a correct answer in it. ' +
      'Refused with `errors.reason` (the same as `session.shadow.blockedReason`): `session`, `lesson_today` (`errors.shadowAvailableAt`: when the lessons can give one again), `no_correct_answer`, `daily_xp` (the 50 XP: once a day per student).',
  })
  @ApiData(200, 'Unlocked', shadowSchema, EX.shadow)
  @ApiErrors([
    NOT_FOUND,
    [409, 'SESSION_NOT_COMPLETED', 'The run is not completed'],
    [409, 'SHADOW_ALREADY_UNLOCKED', 'Already claimed for this run, or its lessons already gave one that day (`errors.reason`: `session`, `lesson_today`, `daily_xp`)'],
    [409, 'SHADOW_NOT_EARNED', 'No correct answer in a lesson still unused that day (`errors.reason`: `no_correct_answer`)'],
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
