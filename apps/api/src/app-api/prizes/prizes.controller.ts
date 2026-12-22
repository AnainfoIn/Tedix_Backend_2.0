import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam } from '@nestjs/swagger';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { ApiData, ApiErrors, jsonSchema, parseOrThrow } from '../common/validation';
import { CompetitionPrizesService } from './competition-prizes.service';
import { MonthlyPrizesService } from './monthly-prizes.service';
import { PRIZE_EXAMPLES as EX } from './prizes.examples';
import {
  claimSchema,
  competitionClaimedSchema,
  competitionListSchema,
  competitionPrizeParam,
  competitionPrizeSchema,
  competitionQuery,
  monthlyClaimedSchema,
  monthlyListSchema,
  monthlyPrizeParam,
  monthlyPrizeSchema,
  monthlyQuery,
} from './prizes.schemas';

type E = [number, ErrorCode, string];
const CLAIM_BODY = ApiBody({
  required: false,
  description: 'Physical prize: the delivery details (required). XP prize: no body',
  schema: jsonSchema(claimSchema, 'input'),
});
const CLAIM_ERRORS = (db: string): E[] => [
  [409, 'ALREADY_CLAIMED', 'Already claimed or credited (a second claim adds nothing)'],
  [409, 'REWARD_NOT_CLAIMABLE', 'An XP prize with nothing to claim (`not_claimable`)'],
  [503, 'NEEDS_DB_CHANGE', `Database change ${db} is not applied: nothing is credited`],
];
const LIST_DESCRIPTION =
  'Prizes waiting to be claimed come first, then the newest. `summary` counts every prize waiting (for a badge), whatever the filter. ' +
  'Paged: Profile › Achievements can show the first few (`perPage=3`) with a "View all" link when `hasMore`, then load the full list page by page.';

/**
 * Competition Prizes (Profile › Achievements): the student's Periodic Arena, Special Arena and TIP prizes, one list,
 * one claim. XP prizes: claim → the XP is added once (an XP history row, never multiplied by a Shield). Physical prizes:
 * claim with the delivery details → an admin ships it after a parent's consent (PUT /me/parent-consent).
 * Monthly title prizes are a separate list: /me/monthly-prizes.
 */
@AppApiController('me/competition-prizes', APP_TAGS.achievements)
@AppAuth()
export class CompetitionPrizesController {
  constructor(private readonly prizes: CompetitionPrizesService) {}

  @Get()
  @ApiOperation({ summary: 'My competition prizes', description: `Periodic Arena, Special Arena and TIP prizes (once the results are out). ${LIST_DESCRIPTION}` })
  @ApiData(200, 'The prizes', competitionListSchema, EX.competitionList)
  async list(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.prizes.list(me.accountId, parseOrThrow(competitionQuery, query)) };
  }

  @Get(':prizeId')
  @ApiParam({ name: 'prizeId', type: String, example: 'periodic-55' })
  @ApiOperation({ summary: 'One competition prize' })
  @ApiData(200, 'The prize', competitionPrizeSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No such prize of this student']])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { prizeId } = parseOrThrow(competitionPrizeParam, params);
    return { data: await this.prizes.get(me.accountId, prizeId) };
  }

  @Post(':prizeId/claim')
  @HttpCode(200)
  @ApiParam({ name: 'prizeId', type: String, example: 'periodic-55' })
  @ApiOperation({
    summary: 'Claim a competition prize',
    description:
      'XP (no body): added to the total once, with an XP history row (`campaign_reward_xp` / `tip_reward_xp`); a Shield never multiplies it. ' +
      'Physical prize (the delivery details): becomes `claimed`; an admin ships it (`shipped`, tracking number) and marks it `delivered`. Answers the prize.',
  })
  @CLAIM_BODY
  @ApiData(200, 'Claimed', competitionClaimedSchema, EX.competitionClaimed)
  @ApiErrors([[404, 'NOT_FOUND', 'No such prize of this student'], ...CLAIM_ERRORS('026')])
  async claim(@Param() params: Record<string, string>, @Body() body: unknown, @CurrentPrincipal() me: AppPrincipal) {
    const { prizeId } = parseOrThrow(competitionPrizeParam, params);
    return { data: await this.prizes.claim(me.accountId, prizeId, body) };
  }
}

/**
 * Monthly Prizes (Profile › Achievements): the prizes of the student's monthly titles, claimed with the same rules as
 * competition prizes. The Monthly Titles list (GET /me/achievements/monthly) only shows which titles were won; a prize's
 * claim does not change it.
 */
@AppApiController('me/monthly-prizes', APP_TAGS.achievements)
@AppAuth()
export class MonthlyPrizesController {
  constructor(private readonly prizes: MonthlyPrizesService) {}

  @Get()
  @ApiOperation({ summary: 'My monthly prizes', description: `The prizes won with monthly titles. ${LIST_DESCRIPTION}` })
  @ApiData(200, 'The prizes', monthlyListSchema, EX.monthlyList)
  async list(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.prizes.list(me.accountId, parseOrThrow(monthlyQuery, query)) };
  }

  @Get(':prizeId')
  @ApiParam({ name: 'prizeId', type: Number, example: 812 })
  @ApiOperation({ summary: 'One monthly prize' })
  @ApiData(200, 'The prize', monthlyPrizeSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No such prize of this student']])
  async get(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { prizeId } = parseOrThrow(monthlyPrizeParam, params);
    return { data: await this.prizes.get(me.accountId, prizeId) };
  }

  @Post(':prizeId/claim')
  @HttpCode(200)
  @ApiParam({ name: 'prizeId', type: Number, example: 812 })
  @ApiOperation({
    summary: 'Claim a monthly prize',
    description:
      'XP (no body): added to the total once, with an XP history row (`monthly_reward_xp`); a Shield never multiplies it. ' +
      'Physical prize (the delivery details): becomes `claimed`, then shipped after a parent\'s consent. Answers the prize.',
  })
  @CLAIM_BODY
  @ApiData(200, 'Claimed', monthlyClaimedSchema, EX.monthlyClaimed)
  @ApiErrors([[404, 'NOT_FOUND', 'No such prize of this student'], ...CLAIM_ERRORS('024')])
  async claim(@Param() params: Record<string, string>, @Body() body: unknown, @CurrentPrincipal() me: AppPrincipal) {
    const { prizeId } = parseOrThrow(monthlyPrizeParam, params);
    return { data: await this.prizes.claim(me.accountId, prizeId, body) };
  }
}
