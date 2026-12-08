import { Body, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { ANSWER_SCHEMAS } from '../lesson/grading';
import { PracticeService } from './practice.service';

const id = z.number().int().positive();
export const challengeSchema = z
  .object({
    lessonId: id.optional().meta({ example: 42 }),
    microLessonId: id.optional(),
    unitId: id.optional(),
  })
  .refine((b) => b.lessonId || b.microLessonId || b.unitId, { message: 'Give lessonId, microLessonId or unitId' });
const attemptToken = z.string().min(10).meta({ description: 'From the exercise response (or the last answer response of this attempt)' });
export const attemptSchema = z.object({ attemptToken });
export const attemptAnswerSchema = z.object({
  attemptToken,
  answer: z.union(Object.values(ANSWER_SCHEMAS) as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]).meta({ description: 'Same answer forms as the lesson flow, with the opaque keys of `exercise`' }),
});

const servedSchema = z.object({
  source: z.enum(['challenge', 'aha']),
  mode: z.enum(['regular', 'template']).meta({ description: 'template: new values for every new attempt; regular: always the same' }),
  gradable: z.boolean().meta({ description: 'false: memory card (ask for the solution to see the back)' }),
  exercise: z.record(z.string(), z.unknown()).meta({ description: 'Same `content` shape as the lesson flow (opaque option keys, never answers)' }),
  attemptToken: z.string(),
});
const answeredSchema = z.object({
  result: z.enum(['correct', 'wrong', 'step_correct']),
  steps: z.record(z.string(), z.unknown()).nullable(),
  attemptToken: z.string().meta({ description: 'Use this one for the next answer of the same attempt' }),
  correctAnswer: z.unknown().optional(),
});

const INVALID: [number, 'ATTEMPT_INVALID', string] = [400, 'ATTEMPT_INVALID', 'The token is wrong, of another user or older than 24 hours: get the exercise again'];

/**
 * Challenge and AHA exercises, served like lesson exercises: Regular exactly as saved, Template with
 * new values for every new attempt and the same values while retrying it. Graded by the server.
 */
@AppApiController('', APP_TAGS.practice)
@AppAuth()
export class PracticeController {
  constructor(private readonly practice: PracticeService) {}

  @Get('aha')
  @ApiOperation({ summary: 'The AHA exercise of the current unit', description: 'The newest AHA exercise of the unit from GET /me/unit (any grade). Each call starts a new attempt.' })
  @ApiData(200, 'The exercise and its attempt', servedSchema)
  @ApiErrors([[404, 'NO_EXERCISE', 'No unit selected, or the unit has no AHA exercise']], { validation: false })
  async aha(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.practice.aha(me.accountId) };
  }

  @Post('challenges')
  @HttpCode(200)
  @ApiOperation({ summary: 'A challenge exercise', description: 'A random Challenge exercise of the lesson, micro lesson or unit (as Rails). Each call starts a new attempt.' })
  @ApiJsonBody(challengeSchema)
  @ApiData(200, 'The exercise and its attempt', servedSchema)
  @ApiErrors([[404, 'NO_EXERCISE', 'No challenge exercise here']])
  async challenge(@Body(new ZodPipe(challengeSchema)) body: z.output<typeof challengeSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.practice.challenge(me.accountId, body) };
  }

  @Post('exercise-attempts/answer')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check an answer (Challenge or AHA)', description: 'Graded on the server against the attempt. Tap and Pair / Find the Mistake: send the new attemptToken with the next step.' })
  @ApiJsonBody(attemptAnswerSchema)
  @ApiData(200, 'Checked', answeredSchema)
  @ApiErrors([INVALID, [422, 'NOT_GRADABLE', 'A memory card: ask for the solution']])
  async answer(@Body(new ZodPipe(attemptAnswerSchema)) body: z.output<typeof attemptAnswerSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.practice.answer(me.accountId, body.attemptToken, body.answer) };
  }

  @Post('exercise-attempts/hint')
  @HttpCode(200)
  @ApiOperation({ summary: 'The hint of the attempt', description: 'With the values of this attempt.' })
  @ApiJsonBody(attemptSchema)
  @ApiData(200, 'The hint', z.object({ hint: z.string().nullable() }))
  @ApiErrors([INVALID])
  async hint(@Body(new ZodPipe(attemptSchema)) body: z.output<typeof attemptSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.practice.hint(me.accountId, body.attemptToken) };
  }

  @Post('exercise-attempts/solution')
  @HttpCode(200)
  @ApiOperation({ summary: 'The solution and correct answer of the attempt', description: 'With the values of this attempt. A memory card also returns `back`.' })
  @ApiJsonBody(attemptSchema)
  @ApiData(200, 'The solution', z.object({ solution: z.string().nullable(), correctAnswer: z.unknown(), back: z.string().optional() }))
  @ApiErrors([INVALID])
  async solution(@Body(new ZodPipe(attemptSchema)) body: z.output<typeof attemptSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.practice.solution(me.accountId, body.attemptToken) };
  }
}
