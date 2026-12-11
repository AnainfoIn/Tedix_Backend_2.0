import { Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, parseOrThrow } from '../common/validation';
import { ARENA_EXAMPLES } from '../campaign-arena/campaign-arena.examples';
import { sponsorListSchema } from '../campaign-arena/campaign-arena.schemas';
import { SPONSOR_PLACEMENTS, SponsorPlacement, SponsorsService } from './sponsors.service';

const PLACEMENTS = Object.keys(SPONSOR_PLACEMENTS) as [SponsorPlacement, ...SponsorPlacement[]];
const query = z.object({ placement: z.enum(PLACEMENTS).optional(), type: z.enum(['sponsor', 'partner']).optional() });

/** Sponsors shown in the app (Rails BxBlockLeaderBoard::SponsorsController and Monetization::SponsorPlacementService). */
@AppApiController('', APP_TAGS.sponsors)
@AppAuth()
export class SponsorsController {
  constructor(private readonly sponsors: SponsorsService) {}

  @Get('sponsors')
  @ApiOperation({
    summary: 'Active sponsors',
    description:
      'Sponsors shown in the app: only ACTIVE ones, that is the admin\'s Active switch on AND today inside the contract dates (checked on every call: a sponsor switched off ' +
      'disappears at once). `placement` keeps the sponsors placed there (e.g. periodic_arena, global); `type` sponsor (SMB, Corporate, Others) or partner (NonProfit, GOV). ' +
      'The student\'s city first, then their country, then the newest.',
  })
  @ApiQuery({ name: 'placement', required: false, enum: PLACEMENTS })
  @ApiQuery({ name: 'type', required: false, enum: ['sponsor', 'partner'] })
  @ApiData(200, 'The sponsors', sponsorListSchema, ARENA_EXAMPLES.sponsors)
  async list(@Query() q: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.sponsors.list(me.accountId, parseOrThrow(query, q)) };
  }
}
