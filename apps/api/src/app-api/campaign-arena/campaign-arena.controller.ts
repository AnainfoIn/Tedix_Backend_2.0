import { Body, Get, HttpCode, Param, Post, Query, Res, Type } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { EXERCISE_DOCS, EXERCISE_ERRORS, exerciseActionErrors } from '../common/exercise-session.docs';
import { ApiData, ApiDataExamples, ApiErrors, ApiJsonBody, jsonSchema, parseOrThrow, ZodPipe } from '../common/validation';
import { ARENA_EXAMPLES as EX } from './campaign-arena.examples';
import { LEARNING_PREMIUM_XP } from '../entitlements/entitlements.rules';
import { ARENAS, ArenaKind, MAX_ATTEMPTS, PERIODIC_FREE_ENTRIES, SPECIAL_ARENA_SHADOWS } from './campaign-arena.rules';
import {
  accessSchema,
  actionResultSchema,
  actionSchema,
  answerSchema,
  ApiArenaIds,
  campaignParam,
  campaignSchema,
  claimSchema,
  exerciseParam,
  leaderboardSchema,
  listSchema,
  resultsQuery,
  resultsSchema,
  sessionParam,
  startResultSchema,
  startSchema,
  summarySchema,
  viewSchema,
} from './campaign-arena.schemas';
import { ArenaAction, CampaignArenaService } from './campaign-arena.service';

type E = [number, ErrorCode, string];
const NOT_READY: E = [503, 'NEEDS_DB_CHANGE', 'Database changes 007, 012, 014 and 018 are not applied'];
const { notFound: NOT_FOUND, closed: CLOSED, afterRetry: AFTER_RETRY } = EXERCISE_ERRORS;
const ACTION = exerciseActionErrors(NOT_READY, EXERCISE_ERRORS.notCurrent);
const SUBSCRIPTION = `Premium: the Paid Premium or the Learning Premium (${LEARNING_PREMIUM_XP} XP); both count the same`;
const PROFILE = 'First name, last name, city and school must be set in the profile (checked for every new attempt). ';
const ENTRY: Record<ArenaKind, string> = {
  periodic: `${PROFILE}Entry: ${PERIODIC_FREE_ENTRIES} free competitions per account for life (one per competition, whatever the attempts); after them ${SUBSCRIPTION}. A Premium student never uses a free entry. `,
  special: `${PROFILE}Entry: ${SUBSCRIPTION}, AND ${SPECIAL_ARENA_SHADOWS} unlocked Shadows; there are no free entries. `,
};
const ATTEMPTS =
  `Up to ${MAX_ATTEMPTS} attempts per competition while it is live, one after the other; the BEST one counts (highest score, then lowest time). Starting uses the attempt, however it ends. `;
const CLOCKS =
  'Two clocks, both counted by the server: 5 minutes of active time per attempt (paused time never counts; opened again without a pause call, 60 s of the time ' +
  'away at most), and the competition\'s end (`campaignEndsAt`, real time: the student can resume while it is live). The session ends at the first of them ' +
  '(`time_limit`, `campaign_ended`), or at once when an admin closes the competition (`campaign_closed`); every call checks them first. Ranking time is the active time. ';

/**
 * Periodic Arena and Special Arena: the same routes and the same flow (one controller class per arena, so each has its own
 * Swagger group and paths: /periodic-arena..., /special-arena...); only the entry differs. Their session, pause, exit and
 * exercise routes have the same names, payloads and answers as the other exercise flows (common/exercise-session.*).
 */
function arenaController(kind: ArenaKind): Type<unknown> {
  const arena = ARENAS[kind];
  const base = `${kind}-arena`;
  const sessions = `${kind}-arena-sessions`;
  const label = arena.label;

  @AppApiController('', kind === 'periodic' ? APP_TAGS.periodicArena : APP_TAGS.specialArena)
  @AppAuth()
  class ArenaController {
    constructor(readonly service: CampaignArenaService) {}

    @Get(`${base}/access`)
    @ApiOperation({ summary: `${label}: can the student enter?`, description: `What the paywall needs: subscriptions (Paid, Learning and its progress) and free entries. ${ENTRY[kind]}` })
    @ApiData(200, 'The entry state', accessSchema, kind === 'periodic' ? EX.access : { ...EX.access, reason: 'SUBSCRIPTION_REQUIRED', canEnter: false, usesFreeEntry: false, freeEntries: { limit: 0, used: 0, left: 0 } })
    async access(@CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.service.access(kind, me.accountId) };
    }

    @Get(`${base}/campaigns`)
    @ApiOperation({
      summary: `${label} competitions`,
      description:
        `The ${label} competitions for the student (their country, grade, city and school, each only when the competition names some), every one in the same shape, by section: ` +
        '`liveNotAttempted`; `liveAttempted` with the latest and the best attempt and the league so far; `upcoming` (published, starting later) with the countdown (`startsInSeconds`); ' +
        '`closed`, the latest ended ones the student played, with their official result and prize. Drafts are never shown. `campaigns` is the old list (live, then upcoming). ' +
        `${ATTEMPTS}${ENTRY[kind]}Attempts past a clock are ended before answering.`,
    })
    @ApiData(200, 'The competitions (empty lists when none)', listSchema, EX.list)
    @ApiErrors([NOT_READY])
    async list(@CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.service.list(kind, me.accountId) };
    }

    @Get(`${base}/results`)
    @ApiOperation({ summary: `My ${label} results`, description: 'Every ended competition the student played, the latest first, in the shape of the list: attempts, league, official result and prize (`resultStatus` CALCULATING until they are built).' })
    @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
    @ApiQuery({ name: 'perPage', required: false, schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 } })
    @ApiData(200, 'The results', resultsSchema, EX.results)
    @ApiErrors([NOT_READY])
    async results(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.service.closedCampaigns(kind, me.accountId, parseOrThrow(resultsQuery, query)) };
    }

    @Get(`${base}/campaigns/:campaignId`)
    @ApiArenaIds('campaignId')
    @ApiOperation({ summary: `One ${label} competition`, description: 'The same shape as in the list: attempts, league, result and prize. For the student\'s audience, or a competition they played.' })
    @ApiData(200, 'The competition', campaignSchema, EX.campaign)
    @ApiErrors([[404, 'NOT_FOUND', 'No such competition for this student'], NOT_READY])
    async campaign(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
      const { campaignId } = parseOrThrow(campaignParam, params);
      return { data: await this.service.campaign(kind, me.accountId, BigInt(campaignId)) };
    }

    @Post(`${base}/campaigns/:campaignId/prize/claim`)
    @ApiArenaIds('campaignId')
    @HttpCode(200)
    @ApiOperation({
      summary: `Claim my ${label} gift (delivery address)`,
      description: 'For a gift won (`result.prize.canClaim`): the delivery details. The prize becomes `claimed`; an admin then ships it (`shipped`, with a tracking number) and marks it `delivered`. XP prizes need no claim. Answers the competition.',
    })
    @ApiJsonBody(claimSchema)
    @ApiData(200, 'Claimed', campaignSchema, EX.claimed)
    @ApiErrors([
      [404, 'NOT_FOUND', 'The student has no prize in this competition'],
      [409, 'REWARD_NOT_CLAIMABLE', 'An XP prize, or already claimed'],
      NOT_READY,
    ])
    async claim(@Param() params: Record<string, string>, @Body(new ZodPipe(claimSchema)) body: z.output<typeof claimSchema>, @CurrentPrincipal() me: AppPrincipal) {
      const { campaignId } = parseOrThrow(campaignParam, params);
      return { data: await this.service.claimPrize(kind, me.accountId, BigInt(campaignId), body) };
    }

    @Get(`${base}/campaigns/:campaignId/leaderboard`)
    @ApiArenaIds('campaignId')
    @ApiOperation({
      summary: `${label} leaderboard`,
      description:
        'Each student once, with their best attempt: score (the joining XP does not count), then time, lowest first. Shown only once the competition has ended or was closed: ' +
        'while it is live (or before it starts) LEADERBOARD_NOT_READY, and the student sees only their own score and league (in the competition). ' +
        'Final (`finalized`) once its results are built (a minute or so after the end). The top 50 and the student\'s own row.',
    })
    @ApiData(200, 'The leaderboard', leaderboardSchema, EX.leaderboard)
    @ApiErrors([
      [404, 'NOT_FOUND', 'No such competition for this student'],
      [409, 'LEADERBOARD_NOT_READY', 'Not ended yet: `errors.endsAt`'],
      NOT_READY,
    ])
    async leaderboard(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
      const { campaignId } = parseOrThrow(campaignParam, params);
      return { data: await this.service.leaderboard(kind, me.accountId, BigInt(campaignId)) };
    }

    // ---------------------------------------------------------------- the session

    @Post(`${base}/campaigns/:campaignId/sessions`)
    @ApiArenaIds('campaignId')
    @ApiOperation({
      summary: EXERCISE_DOCS.start(label, 'competition').summary,
      description:
        EXERCISE_DOCS.start(label, 'competition').description +
        `${label}: the competition's 20 questions, the same exercises for every student and every attempt, in the same order; a Template's values are drawn for the attempt, new ones each time while its ranges allow. ` +
        ATTEMPTS +
        'An attempt in progress is resumed (200) while its time is left, with or without a body. Otherwise: the first call starts attempt 1 (201) and takes the entry (the joining XP; a free entry when one is used); ' +
        '`{ "attemptNumber": 2 }` or 3 starts the next attempt (201), nothing else is charged. Without it, or with another number, ALREADY_ATTEMPTED (`errors.nextAttempt` when one is left): a repeated call never uses up an attempt. ' +
        ENTRY[kind] +
        CLOCKS +
        'Checked in this order, nothing created or used before all pass: the attempt asked for is the next one, live (CAMPAIGN_NOT_AVAILABLE, with the countdown when not started), questions available ' +
        '(HTTP 200 `availability` NO_QUESTIONS, `session: null`), the profile (PROFILE_REQUIRED), entry for attempt 1 (PAYMENT_REQUIRED' + (kind === 'special' ? ', SHADOWS_REQUIRED' : '') + ').',
    })
    @ApiBody({ required: false, schema: jsonSchema(startSchema) })
    @ApiData(201, 'Created (200 when resumed, or NO_QUESTIONS)', startResultSchema, EX.start)
    @ApiErrors([
      [402, 'PAYMENT_REQUIRED', `Premium is needed: \`errors.reason\` ${kind === 'periodic' ? 'FREE_ENTRIES_USED' : 'SUBSCRIPTION_REQUIRED'}; show the paywall (GET /${base}/access)`],
      [403, 'PROFILE_REQUIRED', 'First name, last name, city or school missing: `errors.missing` (firstName, lastName, city, school); show the profile form'],
      ...(kind === 'special' ? [[403, 'SHADOWS_REQUIRED', `Premium, but fewer than ${SPECIAL_ARENA_SHADOWS} Shadows: \`errors.shadows\`, \`errors.shadowsNeeded\``] as E] : []),
      [404, 'NOT_FOUND', 'No such published competition for this student'],
      [409, 'ALREADY_ATTEMPTED', 'Already played, and not the next attempt asked for, or none left: `errors.attemptsUsed`, `errors.attemptsLeft`, `errors.nextAttempt` (when one is left), `errors.sessionId` and `errors.endedReason` of the last one'],
      [409, 'CAMPAIGN_NOT_AVAILABLE', 'Not live: `errors.reason` not_started (with `errors.startsInSeconds`, `errors.startsAt`), ended or closed'],
      NOT_READY,
    ])
    async start(@Param() params: Record<string, string>, @Body(new ZodPipe(startSchema)) body: z.output<typeof startSchema>, @CurrentPrincipal() me: AppPrincipal, @Res({ passthrough: true }) res: Response) {
      const { campaignId } = parseOrThrow(campaignParam, params);
      const data = await this.service.start(kind, me.accountId, BigInt(campaignId), body.attemptNumber);
      res.status(data.session && !data.session.resumed ? 201 : 200);
      return { data };
    }

    @Get(`${sessions}/current`)
    @ApiOperation(EXERCISE_DOCS.current(label))
    @ApiData(200, `The latest ${label} session or null`, viewSchema.nullable(), EX.view)
    @ApiErrors([NOT_READY])
    async current(@CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.service.current(kind, me.accountId) };
    }

    @Get(`${sessions}/:sessionId`)
    @ApiArenaIds('sessionId')
    @ApiOperation({ summary: EXERCISE_DOCS.get(label).summary, description: EXERCISE_DOCS.get(label).description + ` ${label}: a session past a clock, or of a closed competition, is ended first.` })
    @ApiData(200, 'The session', viewSchema, EX.view)
    @ApiErrors([NOT_FOUND, NOT_READY])
    async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
      const { sessionId } = parseOrThrow(sessionParam, params);
      return { data: await this.service.view(kind, me.accountId, BigInt(sessionId)) };
    }

    @Post(`${sessions}/:sessionId/pause`)
    @ApiArenaIds('sessionId')
    @HttpCode(200)
    @ApiOperation({
      summary: EXERCISE_DOCS.pause(label).summary,
      description: EXERCISE_DOCS.pause(label).description + `${label}: the time is counted to the current question, but the two clocks do NOT stop; a session past a clock is ended instead.`,
    })
    @ApiData(200, 'Paused (or unchanged, or ended)', summarySchema, EX.pause)
    @ApiErrors([NOT_FOUND, NOT_READY])
    async pause(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
      const { sessionId } = parseOrThrow(sessionParam, params);
      return { data: await this.service.pause(kind, me.accountId, BigInt(sessionId)) };
    }

    @Post(`${sessions}/:sessionId/exit`)
    @ApiArenaIds('sessionId')
    @HttpCode(200)
    @ApiOperation({
      summary: EXERCISE_DOCS.exit(label).summary,
      description: EXERCISE_DOCS.exit(label).description + `${label}: the attempt is used (its score and XP stay; the entry is not given back); another one can be started while the competition is live and one is left. Past a clock it ends with that reason instead.`,
    })
    @ApiData(200, 'Ended', summarySchema, EX.exit)
    @ApiErrors([NOT_FOUND, CLOSED, NOT_READY])
    async exit(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
      const { sessionId } = parseOrThrow(sessionParam, params);
      return { data: await this.service.exit(kind, me.accountId, BigInt(sessionId)) };
    }

    // ---------------------------------------------------------------- exercises

    act(params: Record<string, string>, me: AppPrincipal, action: ArenaAction, body: z.output<typeof actionSchema> & { answer?: unknown }) {
      const { sessionId, exerciseId } = parseOrThrow(exerciseParam, params);
      return this.service.act(kind, me.accountId, BigInt(sessionId), exerciseId, action, body);
    }

    @Post(`${sessions}/:sessionId/exercises/:exerciseId/answer`)
    @ApiArenaIds('sessionId', 'exerciseId')
    @HttpCode(200)
    @ApiOperation({
      summary: EXERCISE_DOCS.answer.summary,
      description:
        EXERCISE_DOCS.answer.description +
        ` ${label}: the last finished question completes the session. When a clock ran out first, the action is not taken: \`result: time_up\` (5 minutes of active time) or \`campaign_ended\` ` +
        '(the competition ended or was closed), and the session is ended.',
    })
    @ApiJsonBody(answerSchema)
    @ApiDataExamples(200, 'Checked', actionResultSchema, {
      correct: { summary: 'Correct, the session goes on', value: EX.answer },
      completed: { summary: 'The last question: the session is completed', value: EX.completed },
      timeUp: { summary: 'The 5 minutes ran out first: time_up, the session is ended', value: EX.timeUp },
      campaignEnded: { summary: 'The competition ended (or was closed) first', value: EX.campaignEnded },
    })
    @ApiErrors(ACTION)
    async answer(@Param() params: Record<string, string>, @Body(new ZodPipe(answerSchema)) body: z.output<typeof answerSchema>, @CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.act(params, me, 'answer', body) };
    }

    @Post(`${sessions}/:sessionId/exercises/:exerciseId/hint`)
    @ApiArenaIds('sessionId', 'exerciseId')
    @HttpCode(200)
    @ApiOperation(EXERCISE_DOCS.hint)
    @ApiJsonBody(actionSchema)
    @ApiData(200, 'The hint', actionResultSchema, EX.hint)
    @ApiErrors([...ACTION, AFTER_RETRY])
    async hint(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.act(params, me, 'hint', body) };
    }

    @Post(`${sessions}/:sessionId/exercises/:exerciseId/solution`)
    @ApiArenaIds('sessionId', 'exerciseId')
    @HttpCode(200)
    @ApiOperation(EXERCISE_DOCS.solution)
    @ApiJsonBody(actionSchema)
    @ApiData(200, 'The solution', actionResultSchema, EX.solution)
    @ApiErrors([...ACTION, AFTER_RETRY])
    async solution(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.act(params, me, 'solution', body) };
    }

    @Post(`${sessions}/:sessionId/exercises/:exerciseId/skip`)
    @ApiArenaIds('sessionId', 'exerciseId')
    @HttpCode(200)
    @ApiOperation(EXERCISE_DOCS.skip)
    @ApiJsonBody(actionSchema)
    @ApiData(200, 'Skipped', actionResultSchema, EX.skip)
    @ApiErrors([...ACTION, AFTER_RETRY])
    async skip(@Param() params: Record<string, string>, @Body(new ZodPipe(actionSchema)) body: z.output<typeof actionSchema>, @CurrentPrincipal() me: AppPrincipal) {
      return { data: await this.act(params, me, 'skip', body) };
    }
  }
  Object.defineProperty(ArenaController, 'name', { value: kind === 'periodic' ? 'PeriodicArenaController' : 'SpecialArenaController' });
  return ArenaController;
}

/** Periodic Arena: 3 free entries, then a subscription. Swagger group "App - Periodic Arena". */
export const PeriodicArenaController = arenaController('periodic');
/** Special Arena: a subscription only. Swagger group "App - Special Arena". */
export const SpecialArenaController = arenaController('special');
