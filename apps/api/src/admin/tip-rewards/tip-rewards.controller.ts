import { Body, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { TipRewardsService } from './tip-rewards.service';

/**
 * The reward flow of a TIP competition, kept together on the competition: review, assign, rank,
 * finalize, then ship and deliver claimed gifts. Same permission as the competition itself.
 */
@AdminController('tip_competitions/:id/rewards')
export class TipRewardsController {
  constructor(private readonly rewards: TipRewardsService) {}

  @Get()
  @RequirePermission('read', 'tip_competitions')
  overview(@Param('id') id: string) {
    return this.rewards.overview(parseId(id));
  }

  @Post()
  @RequirePermission('manage', 'tip_competitions')
  assign(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.rewards.assign(parseId(id), body ?? {});
  }

  @Post('close')
  @RequirePermission('manage', 'tip_competitions')
  close(@Param('id') id: string) {
    return this.rewards.close(parseId(id));
  }

  @Post('finalize')
  @RequirePermission('manage', 'tip_competitions')
  finalize(@Param('id') id: string, @Body() body: { expectedRewards?: unknown }) {
    return this.rewards.finalize(parseId(id), body?.expectedRewards);
  }

  @Put(':rewardId')
  @RequirePermission('manage', 'tip_competitions')
  change(@Param('id') id: string, @Param('rewardId') rewardId: string, @Body() body: Record<string, unknown>) {
    return this.rewards.change(parseId(id), parseId(rewardId), body ?? {});
  }

  @Delete(':rewardId')
  @RequirePermission('manage', 'tip_competitions')
  remove(@Param('id') id: string, @Param('rewardId') rewardId: string) {
    return this.rewards.remove(parseId(id), parseId(rewardId));
  }

  @Put(':rewardId/rank')
  @RequirePermission('manage', 'tip_competitions')
  move(@Param('id') id: string, @Param('rewardId') rewardId: string, @Body() body: { rank?: unknown }) {
    return this.rewards.move(parseId(id), parseId(rewardId), body?.rank);
  }

  @Post(':rewardId/ship')
  @RequirePermission('manage', 'tip_competitions')
  ship(@Param('id') id: string, @Param('rewardId') rewardId: string, @Body() body: Record<string, unknown>) {
    return this.rewards.claimStep(parseId(id), parseId(rewardId), 'ship', body ?? {});
  }

  @Post(':rewardId/deliver')
  @RequirePermission('manage', 'tip_competitions')
  deliver(@Param('id') id: string, @Param('rewardId') rewardId: string) {
    return this.rewards.claimStep(parseId(id), parseId(rewardId), 'deliver', {});
  }
}
