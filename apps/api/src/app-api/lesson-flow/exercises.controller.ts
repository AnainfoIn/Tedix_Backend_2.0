import { Body, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { actionResultSchema, actionSchema, answerSchema, ApiIds, exerciseParam } from './lesson-flow.schemas';
import { LessonSessionsService } from './lesson-sessions.service';

const COMMON: Array<[number, ErrorCode, string]> = [
  [404, 'NOT_FOUND', 'No such session for this user, or the exercise is not in it'],
  [409, 'SESSION_CLOSED', 'The session is completed, exited or expired'],
  [409, 'EXERCISE_CLOSED', 'The exercise is already finished'],
  [409, 'REQUEST_ID_REUSED', 'This requestId was used for a different action'],
  [503, 'NEEDS_DB_CHANGE', 'Database change 007 is not applied'],
];
const AFTER_RETRY: [number, ErrorCode, string] = [409, 'RETRY_REQUIRED', 'Only after a wrong answer (the Retry screen)'];

/**
 * Exercises are graded by the server: send what the user chose, never whether it is right.
 * Wrong: the app shows Retry, then Hint, Solution and Skip. XP: 10 when the first answer is right,
 * 5 when right after a wrong answer (with or without Hint), 0 for Solution and Skip.
 */
@AppApiController('lesson-sessions/:sessionId/exercises/:exerciseId', APP_TAGS.exercises)
@AppAuth()
@ApiIds('sessionId', 'exerciseId')
export class ExercisesController {
  constructor(private readonly sessions: LessonSessionsService) {}

  private ids(params: Record<string, string>) {
    const p = parseOrThrow(exerciseParam, params);
    return { sessionId: BigInt(p.sessionId), exerciseId: p.exerciseId };
  }

  @Post('answer')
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

  @Post('hint')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the hint', description: 'After a wrong answer. The next right answer still gives 5 XP.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The hint', actionResultSchema)
  @ApiErrors([...COMMON, AFTER_RETRY])
  async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'hint', body) };
  }

  @Post('solution')
  @HttpCode(200)
  @ApiOperation({ summary: 'Show the solution', description: 'After a wrong answer. Finishes the exercise with 0 XP and returns the solution and the correct answer; Continue just moves on.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The solution', actionResultSchema)
  @ApiErrors([...COMMON, AFTER_RETRY])
  async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'solution', body) };
  }

  @Post('skip')
  @HttpCode(200)
  @ApiOperation({ summary: 'Skip the exercise', description: 'After a wrong answer. Finishes the exercise with 0 XP.' })
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Skipped', actionResultSchema)
  @ApiErrors([...COMMON, AFTER_RETRY])
  async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId, exerciseId } = this.ids(params);
    return { data: await this.sessions.act(me.accountId, sessionId, exerciseId, 'skip', body) };
  }

  @Post('reveal')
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
