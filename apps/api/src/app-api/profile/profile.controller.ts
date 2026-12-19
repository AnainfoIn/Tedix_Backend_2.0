import { Body, Get, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { currentUnitSchema, meSchema, selectUnitSchema } from './profile.schemas';
import { ProfileService } from './profile.service';

/**
 * After sign-in: the student's profile and current unit. The unit opens the curriculum (App - Curriculum)
 * at the right place; lessons start from there (App - Lesson).
 */
@AppApiController('me', APP_TAGS.profile)
@AppAuth()
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Get()
  @GuestAccess()
  @ApiOperation({
    summary: 'The signed-in student (or guest)',
    description:
      'Identity, role, language, country, grade, city, school, avatar, XP, goals, sign-in times, onboarding flags and the current unit. ' +
      'No `displayName`: use `userName`. When the saved unit is missing or not in the student\'s grade, the default unit is assigned and saved. ' +
      'Guests may call it too (`isGuest: true`, a placeholder email; GET /guest/me has their 3 minutes); it never starts their 3 minutes.',
  })
  @ApiData(200, 'The student', meSchema)
  @ApiErrors([], { validation: false })
  async me(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.profile.me(me.accountId, !!me.guest) };
  }

  @Get('unit')
  @GuestAccess()
  @ApiOperation({
    summary: 'The current unit (assigns the default one when needed)',
    description:
      'The saved unit, from any grade of the student\'s country (`unit.grade` is the grade of that unit; the account grade is in `GET /me`). ' +
      'With none saved: the default of the account grade, among its lessons that have exercises, Mathematics first, then the most recently created. ' +
      '`unit: null` (`source: "none"`) when that grade has none: let the student choose in the curriculum.',
  })
  @ApiData(200, 'The current unit', currentUnitSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'The account has no profile']], { validation: false })
  async unit(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.profile.currentUnit(me.accountId) };
  }

  @Put('unit')
  @ApiOperation({
    summary: 'Select a unit',
    description: 'Any unit of the student\'s country, of any grade: it becomes the current unit with its own grade and names (filled by the server). The account grade does not change.',
  })
  @ApiJsonBody(selectUnitSchema)
  @ApiData(200, 'Selected', currentUnitSchema)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such unit, or the account has no profile'],
    [422, 'UNIT_NOT_IN_GRADE', 'The unit belongs to another country'],
  ])
  async select(@Body(new ZodPipe(selectUnitSchema)) body: z.output<typeof selectUnitSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.profile.selectUnit(me.accountId, body.unitId) };
  }
}
