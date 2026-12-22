import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { MONTHLY_EXAMPLES as EX } from './monthly-achievements.examples';
import { allocationParam, claimSchema, collectedSchema, monthlySchema, periodQuery, popupSchema, titleDetailSchema, titleParam } from './monthly-achievements.schemas';
import { MonthlyAchievementsService } from './monthly-achievements.service';

type E = [number, ErrorCode, string];
const OUT_OF_RANGE: E = [
  422,
  'PERIOD_OUT_OF_RANGE',
  'A month or year before the month the account was created, or in the future. `errors.allowedFrom` / `errors.allowedTo` give the allowed range (YYYY-MM)',
];
const NO_REWARD: E = [404, 'NOT_FOUND', 'No such monthly reward of this student'];
const ALLOCATION = ApiParam({ name: 'allocationId', type: Number, example: 812 });

/**
 * Monthly titles ("Student of the Month") for Profile › Achievements. All 9 titles every time, by their unique metric key
 * (names, texts and images are in the app); a title won in the period has `highlight: true` (colour), the others are
 * shown in black and white. Only the student's own rewards; never a month before the account was created.
 *
 * Flow: GET /me/achievements/monthly (last month by default; `?year=&month=`, `?year=`) → tap a title:
 * GET /me/achievements/monthly/{year}/{month}/{metricKey} → an XP prize: POST /me/achievements/monthly/{allocationId}/collect;
 * a gift: POST /me/achievements/monthly/{allocationId}/claim (shipped after a parent's consent: PUT /me/parent-consent).
 * The "new reward" popup: `showPopup`, hidden with POST /me/achievements/monthly/popup/seen. Guests: an account is needed.
 */
@AppApiController('me/achievements/monthly', APP_TAGS.achievements)
@AppAuth()
export class MonthlyAchievementsController {
  constructor(private readonly monthly: MonthlyAchievementsService) {}

  @Get()
  @ApiQuery({ name: 'year', required: false, type: Number, example: 2026 })
  @ApiQuery({ name: 'month', required: false, type: Number, example: 11 })
  @ApiOperation({
    summary: 'My monthly titles',
    description:
      'All 9 titles with the student\'s rewards in a period. No filter: last month (India time), or the current month when the account is newer. ' +
      '`?year=&month=`: that month (the current month is `in_progress`, with today\'s active prizes). `?year=`: the whole year (`earnedCount`, `wins`). ' +
      'Past months show only the prizes actually won; titles not won have `prize: null`. `availableRange`: the months that can be asked for (from the account\'s month).',
  })
  @ApiData(200, 'The titles', monthlySchema, EX.month)
  @ApiErrors([OUT_OF_RANGE])
  async list(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.monthly.list(me.accountId, parseOrThrow(periodQuery, query)) };
  }

  @Post('popup/seen')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Hide the monthly reward popup',
    description: 'Sets `showPopup` to false. Nothing else changes: earned titles, highlights and rewards stay as they are.',
  })
  @ApiData(200, 'Hidden', popupSchema, { showPopup: false })
  async popupSeen(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.monthly.popupSeen(me.accountId) };
  }

  @Get(':year/:month/:metricKey')
  @ApiParam({ name: 'year', type: Number, example: 2026 })
  @ApiParam({ name: 'month', type: Number, example: 11 })
  @ApiParam({ name: 'metricKey', type: String, example: 'best_puzzle_mixer' })
  @ApiOperation({
    summary: 'One monthly title',
    description: 'A title in one month: that month\'s prize (as won; today\'s for the current month; null for a past title not won) and the student\'s reward.',
  })
  @ApiData(200, 'The title', titleDetailSchema, EX.title)
  @ApiErrors([OUT_OF_RANGE])
  async title(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const p = parseOrThrow(titleParam, params);
    return { data: await this.monthly.title(me.accountId, p.year, p.month, p.metricKey) };
  }

  @Post(':allocationId/collect')
  @ALLOCATION
  @HttpCode(200)
  @ApiOperation({
    summary: 'Collect a monthly XP prize',
    description:
      'Adds the prize\'s XP to the total once, with an XP history row (`monthly_reward_xp`); a Shield never multiplies it. ' +
      'Old XP prizes of the previous app (`credited_legacy`) have nothing to collect. Answers the title and the new total XP.',
  })
  @ApiData(200, 'Collected', collectedSchema, EX.collected)
  @ApiErrors([
    NO_REWARD,
    [409, 'ALREADY_COLLECTED', 'Already collected (a second tap credits nothing)'],
    [409, 'REWARD_NOT_CLAIMABLE', 'A gift (claim it instead), or an old XP prize with nothing to collect'],
    [503, 'NEEDS_DB_CHANGE', 'Database change 023 or 024 is not applied: nothing is credited'],
  ])
  async collect(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { allocationId } = parseOrThrow(allocationParam, params);
    return { data: await this.monthly.collect(me.accountId, BigInt(allocationId)) };
  }

  @Post(':allocationId/claim')
  @ALLOCATION
  @HttpCode(200)
  @ApiOperation({
    summary: 'Claim a monthly gift (delivery address)',
    description:
      'The delivery details of a gift (as TIP Competitions). The reward becomes `claimed`; an admin ships it (`shipped`, tracking number) and marks it `delivered`. ' +
      'Shipping waits for a parent\'s consent (`parentConsent`; ask with PUT /me/parent-consent); the claim can come first. Answers the title.',
  })
  @ApiJsonBody(claimSchema)
  @ApiData(200, 'Claimed', titleDetailSchema)
  @ApiErrors([NO_REWARD, [409, 'REWARD_NOT_CLAIMABLE', 'An XP prize (collect it instead), or a gift already claimed']])
  async claim(@Param() params: Record<string, string>, @Body(new ZodPipe(claimSchema)) body: z.output<typeof claimSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { allocationId } = parseOrThrow(allocationParam, params);
    return { data: await this.monthly.claim(me.accountId, BigInt(allocationId), body) };
  }
}
