import { Body, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { EXERCISE_DOCS, EXERCISE_ERRORS, exerciseActionErrors } from '../common/exercise-session.docs';
import { ApiData, ApiDataExamples, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { WEEKLY_EXAMPLES as EX } from './weekly-challenge.examples';
import {
  actionResultSchema,
  actionSchema,
  answerSchema,
  ApiWeeklyIds,
  challengeParam,
  claimSchema,
  exerciseParam,
  listSchema,
  progressResultSchema,
  sessionParam,
  startResultSchema,
  summarySchema,
  viewSchema,
} from './weekly-challenge.schemas';
import { WeeklyAction, WeeklyChallengeService } from './weekly-challenge.service';

type E = [number, ErrorCode, string];
const NOT_READY: E = [503, 'NEEDS_DB_CHANGE', 'Database changes 007, 010 and 013 are not applied'];
const { notFound: NOT_FOUND, closed: CLOSED, afterRetry: AFTER_RETRY } = EXERCISE_ERRORS;
const ACTION = exerciseActionErrors(NOT_READY, EXERCISE_ERRORS.notCurrent);
const CLOCKS =
  'Two clocks, both counted by the server: 5 minutes of active time (paused time never counts; opened again without a pause call, 60 s of the time away at most), ' +
  'and the challenge\'s live window (`windowEndsAt`, real time: the student can resume while it is open). The session ends at the first of them (`time_limit`, ' +
  '`window_ended`), or at once when an admin closes the challenge (`challenge_closed`); every call checks them first. ';

/**
 * Weekly Challenge: the exercises an admin picked for a challenge, asked in order, once per student, with 5 minutes of
 * active time (paused time never counts) and within the challenge's live window (real time). Two consecutive challenges
 * completed correctly give a Shadow to claim (a missed or incorrect one resets the progress). Its session, pause, exit and exercise routes have
 * the same names, payloads and answers as the Lesson flow, Puzzle Mix and Training Arena (common/exercise-session.*);
 * its own: the list, the two clocks (`remainingSeconds`, `time_up`, `challenge_ended`), the Shadow progress and claim.
 *
 * Flow: GET /weekly-challenges → POST /weekly-challenges/{challengeId}/sessions → act on `session.nextExerciseId` at
 * /weekly-challenge-sessions/{sessionId}/exercises/{exerciseId}/answer → completes with the last exercise →
 * GET /weekly-challenges/progress; POST /weekly-challenges/shadow when `canClaim`. Leaving: .../pause (the clocks go on)
 * or .../exit (final). Coming back: start the same challenge again (resumes while time is left).
 */
@AppApiController('', APP_TAGS.weeklyChallenge)
@AppAuth()
@GuestAccess()
export class WeeklyChallengeController {
  constructor(private readonly weekly: WeeklyChallengeService) {}

  @Get('weekly-challenges')
  @ApiOperation({
    summary: 'Weekly Challenges live now',
    description:
      'The published challenges of the user\'s country and grade (the grade of the profile) inside their live window (start ≤ now < end; one or several a week, several live at once; ending soonest first), each with its exercise count, ' +
      'the seconds left of its window, `availability`, and the user\'s one attempt (`attempt`, `canStart`, `canResume`). A challenge disappears at its end time or when closed. ' +
      'Sessions past a clock are ended before answering.',
  })
  @ApiData(200, 'The list (empty when none is live)', listSchema, EX.list)
  @ApiErrors([NOT_READY])
  async list(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.weekly.list(me.accountId) };
  }

  @Get('weekly-challenges/progress')
  @ApiOperation({
    summary: 'Weekly Shadow progress',
    description:
      'Two consecutive Weekly Challenges completed correctly (every exercise\'s final answer right; a right answer after a retry counts; Solution, Skip, time out, exit, window end or close do not) = 1 Shadow. ' +
      'The challenges are those of the student\'s country and grade, in week order (a week with no challenge for the grade is no gap); a missed or incorrect one resets the progress, the one live now and not done yet keeps it; after a Shadow the count starts again. ' +
      '`recent` lists the latest results. Shadows earned before (old monthly rule) and every Shadow earned and not claimed are kept.',
  })
  @ApiData(200, 'The progress', progressResultSchema, EX.progress)
  @ApiErrors([NOT_READY])
  async progress(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.weekly.progress(me.accountId) };
  }

  @Post('weekly-challenges/shadow')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Claim a Weekly Challenge Shadow',
    description:
      'Claims one Shadow earned (two consecutive challenges completed correctly) and not claimed yet: the next Shadow, or 50 XP when every Shadow is already unlocked (as Rails). ' +
      'Safe to repeat: two taps or two devices never claim the same Shadow twice; when nothing is left to claim, SHADOW_NOT_EARNED. Answers the progress after the claim.',
  })
  @ApiData(200, 'Claimed', claimSchema, EX.claim)
  @ApiErrors([[409, 'SHADOW_NOT_EARNED', 'No Shadow earned and not claimed (two consecutive challenges completed correctly make one)'], NOT_READY])
  async shadow(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.weekly.claimShadow(me.accountId) };
  }

  // ---------------------------------------------------------------- the session

  @Post('weekly-challenges/:challengeId/sessions')
  @GuestAccess({ start: true })
  @ApiWeeklyIds('challengeId')
  @ApiOperation({
    summary: EXERCISE_DOCS.start('Weekly Challenge', 'challenge').summary,
    description:
      EXERCISE_DOCS.start('Weekly Challenge', 'challenge').description +
      'Weekly Challenge: the exercises the admin picked, in that order (Templates with values drawn for the session). A challenge is attempted ONCE: the first call creates the ' +
      'session (201); later calls resume it (200) while its time is left; once it ended (completed, left, timed out, window ended, closed) ALREADY_ATTEMPTED. ' +
      CLOCKS +
      'Not live (not started yet, ended, closed): CHALLENGE_NOT_AVAILABLE and nothing is created. Exercises that cannot be asked: HTTP 200 with `availability` NO_EXERCISES, `session: null`.',
  })
  @ApiData(201, 'Created (200 when resumed, or when the challenge has no exercises: see `availability`)', startResultSchema, EX.start)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such published challenge for your country and grade'],
    [409, 'ALREADY_ATTEMPTED', 'The user already has a session of this challenge that ended (`errors.sessionId`, `errors.endedReason`): GET it to show the result'],
    [409, 'CHALLENGE_NOT_AVAILABLE', 'Not live: `errors.reason` not_started, ended or closed'],
    NOT_READY,
  ])
  async start(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal, @Res({ passthrough: true }) res: Response) {
    const { challengeId } = parseOrThrow(challengeParam, params);
    const data = await this.weekly.start(me.accountId, BigInt(challengeId));
    res.status(data.session && !data.session.resumed ? 201 : 200);
    return { data };
  }

  @Get('weekly-challenge-sessions/current')
  @ApiOperation(EXERCISE_DOCS.current('Weekly Challenge'))
  @ApiData(200, 'The latest Weekly Challenge or null', viewSchema.nullable(), EX.view)
  @ApiErrors([NOT_READY])
  async current(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.weekly.current(me.accountId) };
  }

  @Get('weekly-challenge-sessions/:sessionId')
  @ApiWeeklyIds('sessionId')
  @ApiOperation({ summary: EXERCISE_DOCS.get('Weekly Challenge').summary, description: EXERCISE_DOCS.get('Weekly Challenge').description + ' Weekly Challenge: a session past a clock, or of a closed challenge, is ended first (its result shows).' })
  @ApiData(200, 'The session', viewSchema, EX.view)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.weekly.view(me.accountId, BigInt(sessionId)) };
  }

  @Post('weekly-challenge-sessions/:sessionId/pause')
  @GuestAccess({ pause: true })
  @ApiWeeklyIds('sessionId')
  @HttpCode(200)
  @ApiOperation({
    summary: EXERCISE_DOCS.pause('Weekly Challenge').summary,
    description:
      EXERCISE_DOCS.pause('Weekly Challenge').description +
      'Weekly Challenge: the time is counted to the current exercise, but the two clocks do NOT stop (`remainingSeconds` keeps going down); a session past a clock is ended instead.',
  })
  @ApiData(200, 'Paused (or unchanged, or ended)', summarySchema, EX.pause)
  @ApiErrors([NOT_FOUND, NOT_READY])
  async pause(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.weekly.pause(me.accountId, BigInt(sessionId)) };
  }

  @Post('weekly-challenge-sessions/:sessionId/exit')
  @ApiWeeklyIds('sessionId')
  @HttpCode(200)
  @ApiOperation({
    summary: EXERCISE_DOCS.exit('Weekly Challenge').summary,
    description:
      EXERCISE_DOCS.exit('Weekly Challenge').description +
      'Weekly Challenge: final, the challenge cannot be attempted again and does not count for the progress. Past a clock it ends with that reason instead.',
  })
  @ApiData(200, 'Ended', summarySchema, EX.exit)
  @ApiErrors([NOT_FOUND, CLOSED, NOT_READY])
  async exit(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { sessionId } = parseOrThrow(sessionParam, params);
    return { data: await this.weekly.exit(me.accountId, BigInt(sessionId)) };
  }

  // ---------------------------------------------------------------- exercises

  private act(params: Record<string, string>, me: AppPrincipal, action: WeeklyAction, body: z.output<typeof actionSchema> & { answer?: unknown }) {
    const { sessionId, exerciseId } = parseOrThrow(exerciseParam, params);
    return this.weekly.act(me.accountId, BigInt(sessionId), exerciseId, action, body);
  }

  @Post('weekly-challenge-sessions/:sessionId/exercises/:exerciseId/answer')
  @ApiWeeklyIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation({
    summary: EXERCISE_DOCS.answer.summary,
    description:
      EXERCISE_DOCS.answer.description +
      ' Weekly Challenge: the last finished exercise completes the session (1 for the monthly progress). When a clock ran out first, the action is not taken: ' +
      '`result: time_up` (5 minutes of active time) or `challenge_ended` (live window, or closed), and the session is ended.',
  })
  @ApiJsonBody(answerSchema)
  @ApiDataExamples(200, 'Checked', actionResultSchema, {
    correct: { summary: 'Correct, the session goes on', value: EX.answer },
    completed: { summary: 'The last exercise: the session is completed', value: EX.completed },
    timeUp: { summary: 'The 5 minutes ran out first: time_up, the session is ended', value: EX.timeUp },
    challengeEnded: { summary: 'The live window ended (or the challenge was closed) first', value: EX.challengeEnded },
  })
  @ApiErrors(ACTION)
  async answer(@Param() params: Record<string, string>, @Body(new ZodPipe(answerSchema)) body: z.output<typeof answerSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'answer', body) };
  }

  @Post('weekly-challenge-sessions/:sessionId/exercises/:exerciseId/hint')
  @ApiWeeklyIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.hint)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The hint', actionResultSchema, EX.hint)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'hint', body) };
  }

  @Post('weekly-challenge-sessions/:sessionId/exercises/:exerciseId/solution')
  @ApiWeeklyIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.solution)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'The solution', actionResultSchema, EX.solution)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'solution', body) };
  }

  @Post('weekly-challenge-sessions/:sessionId/exercises/:exerciseId/skip')
  @ApiWeeklyIds('sessionId', 'exerciseId')
  @HttpCode(200)
  @ApiOperation(EXERCISE_DOCS.skip)
  @ApiJsonBody(actionSchema)
  @ApiData(200, 'Skipped', actionResultSchema, EX.skip)
  @ApiErrors([...ACTION, AFTER_RETRY])
  async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.act(params, me, 'skip', body) };
  }
}
