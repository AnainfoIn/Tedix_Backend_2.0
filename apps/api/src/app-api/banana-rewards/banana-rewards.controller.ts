import { Body, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiProduces, ApiResponse } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { BASE_AVATAR_SVG } from './base-avatar';
import { BANANA_EXAMPLES as EX } from './banana-rewards.examples';
import { accessoriesSchema, bananaParam, claimAccessorySchema, claimResultSchema, wearResultSchema, wearSchema } from './banana-rewards.schemas';
import { BananaRewardsService } from './banana-rewards.service';

const NOT_READY: [number, 'NEEDS_DB_CHANGE', string] = [503, 'NEEDS_DB_CHANGE', 'Database change 027 is not applied yet'];

/**
 * Banana Rewards: a Lesson's result screen may show a banana (`session.bananaReward`); it opens the accessories and gives the
 * student one of them. In the Profile they are put on the avatar. Not for guests (403 ACCOUNT_REQUIRED).
 */
@AppApiController('', APP_TAGS.bananaRewards)
@AppAuth()
export class BananaRewardsController {
  constructor(private readonly bananas: BananaRewardsService) {}

  @Get('accessories')
  @ApiOperation({
    summary: 'The avatar accessories, claimed or not',
    description:
      'For the screen the banana opens (pick one with `claimed: false`) and for the Profile (wear one with `claimed: true`). ' +
      'What an admin switched off is listed only for students who have it. Show an accessory on the avatar with `baseAvatar` and its `overlay`.',
  })
  @ApiData(200, 'The accessories', accessoriesSchema, EX.accessories)
  @ApiErrors([NOT_READY], { validation: false })
  async list(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.bananas.accessories(me.accountId) };
  }

  @Post('banana-rewards/:rewardId/claim')
  @HttpCode(200)
  @ApiParam({ name: 'rewardId', type: 'integer', required: true, description: '`session.bananaReward.id` of the completed Lesson', example: 51 })
  @ApiOperation({
    summary: 'Claim one accessory with a banana',
    description:
      'One banana, one accessory, kept for good. Open until the student completes their next Lesson. It is not put on the avatar: that is PUT /me/avatar/accessory. ' +
      'Safe to repeat: the same banana and accessory answer 200 with `newlyClaimed: false`.',
  })
  @ApiJsonBody(claimAccessorySchema)
  @ApiData(200, 'Claimed (or already claimed with this banana)', claimResultSchema, EX.claim)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such banana of this student, or the accessory does not exist or is no longer offered'],
    [409, 'BANANA_ALREADY_USED', 'This banana already gave another accessory'],
    [409, 'BANANA_EXPIRED', 'A Lesson was completed since: this banana is gone'],
    [409, 'ACCESSORY_ALREADY_CLAIMED', 'The student has it from an earlier banana: pick another one'],
    NOT_READY,
  ])
  async claim(@Param() params: Record<string, string>, @Body(new ZodPipe(claimAccessorySchema)) body: z.output<typeof claimAccessorySchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { rewardId } = parseOrThrow(bananaParam, params);
    return { data: await this.bananas.claim(me.accountId, BigInt(rewardId), body.accessoryId) };
  }

  @Put('me/avatar/accessory')
  @ApiOperation({ summary: 'Wear an accessory, or take it off', description: 'A claimed one replaces the one worn; `null` takes it off. `GET /me` has it in `avatar.accessory`.' })
  @ApiJsonBody(wearSchema)
  @ApiData(200, 'Saved', wearResultSchema, EX.wear)
  @ApiErrors([[409, 'ACCESSORY_NOT_CLAIMED', 'The student does not have it'], NOT_READY])
  async wear(@Body(new ZodPipe(wearSchema)) body: z.output<typeof wearSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.bananas.wear(me.accountId, body.accessoryId) };
  }
}

/** The base avatar as a picture, for the app and the admin panel. Public: an <img> sends no token. */
@AppApiController('avatar', APP_TAGS.bananaRewards)
export class BaseAvatarController {
  @Get('base.svg')
  @Header('Content-Type', 'image/svg+xml; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=86400')
  // The web app is on another domain (helmet's default allows only this one to show it).
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  @ApiOperation({ summary: 'The base avatar (SVG)', description: 'Default blue. As an <img> it is blue; put inline, its colours follow the CSS variables in `baseAvatar.colors`. No token. Use the address in `baseAvatar.url`.' })
  @ApiProduces('image/svg+xml')
  @ApiResponse({ status: 200, description: 'The SVG', schema: { type: 'string' } })
  svg() {
    return BASE_AVATAR_SVG;
  }
}
