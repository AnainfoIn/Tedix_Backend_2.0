import { Get, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, parseOrThrow } from '../common/validation';
import { streakQuerySchema, streakSchema } from './streak.schemas';
import { StreakService } from './streak.service';

/** The profile's "Your streak" screen: the streak, the daily and streak goals, and the month's active days. */
@AppApiController('me', APP_TAGS.streak)
@AppAuth()
export class StreakController {
  constructor(private readonly streaks: StreakService) {}

  @Get('streak')
  @GuestAccess()
  @ApiOperation({
    summary: 'My streak, goals and calendar',
    description:
      'A day counts once it has at least one completed learning session (Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic or Special ' +
      'Arena), India time; signing in does not count. A whole day without one resets the streak to 0. The daily goal counts different Lessons ' +
      'completed today. XP: the matching daily goal event once a day and the streak goal event once per streak, given when the session that reaches ' +
      'them is completed. Change the goals with PATCH /me (`dailyGoal`, `streakGoal`).',
  })
  @ApiData(200, 'The streak', streakSchema)
  @ApiErrors([[422, 'VALIDATION_FAILED', '`month` is not YYYY-MM']], { validation: false })
  async streak(@CurrentPrincipal() me: AppPrincipal, @Query() query: Record<string, string>) {
    return { data: await this.streaks.view(me.accountId, parseOrThrow(streakQuerySchema, query).month) };
  }
}
