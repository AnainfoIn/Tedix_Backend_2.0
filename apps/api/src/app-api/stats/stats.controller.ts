import { Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, parseOrThrow } from '../common/validation';
import { PERIOD_TYPES } from './stats.rules';
import { overviewSchema, periodStatsSchema, STATS_EXAMPLES as EX, statsQuery } from './stats.schemas';
import { StatsService } from './stats.service';

/** Profile > Collection > Stats. Always the signed-in student's own; guests need an account (403 ACCOUNT_REQUIRED). Read only. */
@AppApiController('me/stats', APP_TAGS.stats)
@AppAuth()
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @Get('overview')
  @ApiOperation({
    summary: 'Overall average grade and totals',
    description: 'The Stats section of the Collection tab: the average grade of the whole history against a month ago, and the Lessons finished and challenges beaten so far. Guests get 403 ACCOUNT_REQUIRED.',
  })
  @ApiData(200, 'The overview', overviewSchema, EX.overview)
  @ApiErrors([], { validation: false })
  async overview(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.stats.overview(me.accountId) };
  }

  @Get()
  @ApiQuery({ name: 'date', required: false, type: String, example: '2026-11-18' })
  @ApiQuery({ name: 'period', required: false, enum: PERIOD_TYPES, example: 'week' })
  @ApiOperation({
    summary: 'Statistics of a week, month or year',
    description:
      'The "Detailed stats" screen. `date` is any day of the period (today by default); the arrows ask for `navigation.previous` / `navigation.next`. ' +
      'From the period of the student\'s first recorded activity to the current one, India time. Numbers and dates only: the app writes the texts. ' +
      'A Lesson repeated in two weeks counts in each, but once in their month, so weeks do not always add up to the month. Guests get 403 ACCOUNT_REQUIRED.',
  })
  @ApiData(200, 'The statistics', periodStatsSchema, EX.period)
  @ApiErrors([[422, 'PERIOD_OUT_OF_RANGE', 'A period before the first recorded activity, or in the future. `errors.allowedFrom` / `errors.allowedTo` give the allowed dates']])
  async period(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { period, date } = parseOrThrow(statsQuery, query);
    return { data: await this.stats.period(me.accountId, period, date) };
  }
}
