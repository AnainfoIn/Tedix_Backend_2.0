import { Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam } from '@nestjs/swagger';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, parseOrThrow } from '../common/validation';
import { COLLECTION_EXAMPLES as EX } from './collection.examples';
import { activateShieldSchema, claimShieldSchema, collectionSchema, shieldParam } from './collection.schemas';
import { CollectionService } from './collection.service';

/**
 * Profile > Collection: Shadows and Shields. Always the signed-in student's own; the app sends no account and no state.
 * Shadows are earned in Puzzle Mix, Training Arena and Weekly Challenge (their .../shadow routes).
 */
@AppApiController('', APP_TAGS.collection)
@AppAuth()
export class CollectionController {
  constructor(private readonly collections: CollectionService) {}

  @Get('collection')
  @ApiOperation({
    summary: 'The student\'s Shields, their categories and Shadows',
    description:
      'Everything of the Collection in one call: the counts (`summary`), the Shield in progress (`currentShieldId`), and every Shield with its status, its progress, its categories and their Shadows, all in sequence. ' +
      'Progress, claim and activation are separate: `currentShieldId`, `status` and `boost`. ' +
      '`activeBoost` is the Shield boosting XP now; each Shield has its `boost` (multiplier, duration, start, end, status). ' +
      'What is locked stays secret: a locked Shadow has only its `id` and `slot`, a Shield not claimed has no `content` and no `imageUrl`. ' +
      'An inactive Shield is listed only for a student who has it or one of its Shadows. Guests get 403 ACCOUNT_REQUIRED.',
  })
  @ApiData(200, 'The collection', collectionSchema, EX.collection)
  @ApiErrors([], { validation: false })
  async collection(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.collections.collection(me.accountId) };
  }

  @Post('shields/:shieldId/claim')
  @HttpCode(200)
  @ApiParam({ name: 'shieldId', type: 'integer', required: true, description: 'A Shield with `status: claimable`', example: 1 })
  @ApiOperation({
    summary: 'Claim a Shield',
    description:
      'Unlocks a Shield once all its Shadows are unlocked (the server checks). No body. Answers the Shield with its content and image, and the new counts. ' +
      'Safe to repeat: two taps or two devices unlock it once; a repeat answers 200 with `newlyUnlocked: false`. ' +
      'A claimed Shield is kept for good. Its XP boost does not start: that is `activate`.',
  })
  @ApiData(200, 'Unlocked (or already unlocked)', claimShieldSchema, EX.claim)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such Shield, or it is not active'],
    [409, 'SHIELD_NOT_COMPLETE', 'Some of its Shadows are still locked (`errors.shadows`: `4 of 6`), or it has none yet'],
  ])
  async claim(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { shieldId } = parseOrThrow(shieldParam, params);
    return { data: await this.collections.claimShield(me.accountId, BigInt(shieldId)) };
  }

  @Post('shields/:shieldId/activate')
  @HttpCode(200)
  @ApiParam({ name: 'shieldId', type: 'integer', required: true, description: 'A Shield with `boost.canActivate: true`', example: 1 })
  @ApiOperation({
    summary: 'Activate a Shield (start its XP boost)',
    description:
      'Starts the XP boost of a claimed Shield now, for its duration. No body: the multiplier and the times are the server\'s. Once per Shield, ever, and one Shield at a time. ' +
      'While it runs, the XP of Lessons, Puzzle Mix, Training Arena, Weekly Challenge and the Arenas is multiplied (`xpCredited` of each answer). ' +
      'It ends by itself at `activeUntil`. Safe to repeat while it is active: 200 with `newlyActivated: false`, same times.',
  })
  @ApiData(200, 'Active (or already active)', activateShieldSchema, EX.activate)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such Shield, or it is not active in the admin'],
    [409, 'SHIELD_NOT_CLAIMED', 'Claim it first'],
    [409, 'SHIELD_ALREADY_USED', 'Its boost has ended: a Shield is activated only once (`errors.activeUntil`)'],
    [409, 'SHIELD_BOOST_RUNNING', 'Another Shield is active (`errors.shieldId`, `errors.activeUntil`)'],
    [503, 'NEEDS_DB_CHANGE', 'Database change 016 is not applied yet'],
  ])
  async activate(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { shieldId } = parseOrThrow(shieldParam, params);
    return { data: await this.collections.activateShield(me.accountId, BigInt(shieldId)) };
  }
}
