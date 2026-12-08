import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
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
  ApiPuzzleIds,
  lessonsQuery,
  lessonsSchema,
  exerciseParam,
  lessonParam,
  sessionParam,
  shadowSchema,
  startSchema,
  summarySchema,
  viewSchema,
} from './puzzle-mix.schemas';
import { PuzzleAction, PuzzleMixService } from './puzzle-mix.service';

type E = [number, ErrorCode, string];
const NOT_READY: E = [503, 'NEEDS_DB_CHANGE', 'Database changes 007 and 008 are not applied'];
const NOT_FOUND: E = [404, 'NOT_FOUND', 'No such Puzzle Mix for this user, or the exercise is not in it'];
const CLOSED: E = [409, 'SESSION_CLOSED', 'The run is completed or ended'];
const QUESTION: E[] = [
  NOT_FOUND,
  CLOSED,
  [409, 'NOT_CURRENT_QUESTION', 'Questions are asked in order: act on `session.nextExerciseId`'],
  [409, 'EXERCISE_CLOSED', 'This question is already finished'],
  [409, 'REQUEST_ID_REUSED', 'This requestId was used for a different action'],
  NOT_READY,
];
const AFTER_RETRY: E = [409, 'RETRY_REQUIRED', 'Only after a wrong answer (the Retry screen)'];

/**
 * Puzzle Mix: the Challenge exercises of one lesson, asked one after another until 5 are answered
 * correctly; then a Shadow is claimed (once per lesson). No time limit: the app shows a count-up clock
 * and sends the seconds spent per question.
 *
 * Flow (named like the lesson flow: `lessons/{lessonId}/sessions`, `lesson-sessions/{sessionId}/...`):
 * pick a lesson from the curriculum (GET /curriculum, or GET /puzzle-mix/lessons?unitId= for availability
 * and Shadows) → POST /puzzle-mix/{lessonId}/sessions → answer the exercise `session.nextExerciseId` at
 * /puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/... (Retry, then Hint, Solution, Skip after a wrong
 * answer) → the run completes by itself at 5 correct answers → POST /puzzle-mix-sessions/{sessionId}/shadow.
 * Leaving: .../exit. Coming back: GET /puzzle-mix-sessions/current, or start the same lesson again (it resumes).
 */
@AppApiController('', APP_TAGS.puzzleMix)
@AppAuth()
export class PuzzleMixController {
  constructor(private readonly puzzle: PuzzleMixService) {}

  @Get('puzzle-mix/lessons')
  @ApiQuery({ name: 'unitId', type: 'integer', required: true, description: 'Unit id from the curriculum', example: 7 })
  @ApiOperation({
    summary: 'Lessons of a unit for Puzzle Mix',
    description: 'Each lesson of the unit with its Challenge exercises (`available`), whether its Shadow was already earned, and the run in progress. Units of any grade of the user\'s country.',
  })
  @ApiData(200, 'Lessons', lessonsSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No such unit in your country']])
  async lessons(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { unitId } = parseOrThrow(lessonsQuery, query);
    return { data: await this.puzzle.lessons(me.accountId, unitId) };
  }

  @Post('puzzle-mix/:lessonId/sessions')
  @ApiPuzzleIds('lessonId')
  @ApiOperation({
    summary: 'Start or resume a Puzzle Mix',
    description:
      'Resumes the run of this lesson in progress (`session.resumed: true`, HTTP 200), whenever it was left. Otherwise starts a new run (HTTP 201): up to 10 questions ' +
      'from the lesson\'s exercises with the Challenge tick, each exercise once, shuffled and frozen. A Template exercise gets new values for this run; a Regular one is asked exactly as saved. ' +
      'One run at a time: a run of another lesson in progress is ended (`replaced`). Continue at `session.nextExerciseId`.',
  })
  @ApiJsonBody(startSchema)
  @ApiData(201, 'Started (200 when resumed)', viewSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No such lesson in your country'], [422, 'PUZZLE_NOT_AVAILABLE', 'The lesson has no Challenge exercise'], NOT_READY])
  async start(
    @Param() params: Record<string, string>,
    @Body(new ZodPipe(startSchema)) body: z.output<typeof startSchema>,
    @CurrentPrincipal() me: AppPrincipal,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { lessonId } = parseOrThrow(lessonParam, params);
    const data = await this.puzzle.start(me.accountId, BigInt(lessonId), body.restart);
    res.status(data.session.resumed ? 200 : 201);
    return { data };
  }

  @Get('puzzle-mix-sessions/current')
  @ApiOperation({ summary: 'The latest Puzzle Mix', description: 'The user\'s latest run of any status (as Rails current_session), with its questions; `data: null` when there is none.' })
  @ApiData(200, 'The latest run or null', viewSchema.nullable())
  @ApiErrors([NOT_READY])
  async current(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.puzzle.current(me.accountId) };
  }

  @Get('puzzle-mix-sessions/:sessionId')
  @ApiPuzzleIds('sessionId')
  @ApiOperation({ summary: 'A Puzzle Mix with its questions and progress', description: 'Any status: for a finished run, each question also has its result.' })
  @ApiData(200, 'The run', viewSchema)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.puzzle.view(me.accountId, BigInt(sessionId)) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exit')
  @ApiPuzzleIds('sessionId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Leave the Puzzle Mix', description: 'XP already earned stays; no Shadow. Starting the lesson again begins a new run.' })
  @ApiData(200, 'Ended', summarySchema)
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
  @ApiData(200, 'Unlocked', shadowSchema)
  @ApiErrors([NOT_FOUND, [409, 'SESSION_NOT_COMPLETED', 'The run is not completed'], [409, 'SHADOW_ALREADY_UNLOCKED', 'Already earned for this run or this lesson'], NOT_READY])
  async shadow(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.puzzle.claimShadow(me.accountId, BigInt(sessionId)) };
  }

  private act(params: Record<string, string>, me: AppPrincipal, action: PuzzleAction, body: z.output<typeof actionSchema> & { answer?: unknown }) {
    const { sessionId, exerciseId } = parseOrThrow(exerciseParam, params);
    return this.puzzle.act(me.accountId, BigInt(sessionId), exerciseId, action, body);
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/answer')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Check an answer',
    description:
      'Send every Check, wrong answers included. `result`: `correct` (finished, XP: 10 first try, 5 after a wrong answer), `wrong` (retry count +1: show Retry), ' +
      '`step_correct` (Tap and Pair, Find the Mistake: keep going). The 5th correct answer completes the run (`session.status` completed).',
  })
  @ApiJsonBody(answerSchema)
  @ApiData(200, 'Checked', actionResultSchema)
  @ApiErrors(QUESTION)
  async answer(@Param() params: Record<string, string>, @Body(new ZodPipe(answerSchema)) body: z.output<typeof answerSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'answer', body) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/hint')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the hint', description: 'After a wrong answer. The next right answer gives 5 XP.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The hint', actionResultSchema)
  @ApiErrors([...QUESTION, AFTER_RETRY])
  async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'hint', body) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/solution')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: 'See the solution', description: 'After a wrong answer. Finishes the question with 0 XP; it does not count towards the 5.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The solution', actionResultSchema)
  @ApiErrors([...QUESTION, AFTER_RETRY])
  async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'solution', body) };
  }

  @Post('puzzle-mix-sessions/:sessionId/exercises/:exerciseId/skip')
  @ApiPuzzleIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Skip the question', description: 'After a wrong answer. Finishes it with 0 XP; the next question follows.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Skipped', actionResultSchema)
  @ApiErrors([...QUESTION, AFTER_RETRY])
  async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'skip', body) };
  }
}
