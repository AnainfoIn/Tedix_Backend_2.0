import { Body, Get, Param, Post, Query } from '@nestjs/common';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { RewardClaimsService } from './reward-claims.service';

/** Winners and gift claims of one campaign, shown on the campaign's page. */
@AdminController('campaigns/:id/rewards')
export class CampaignRewardsController {
  constructor(private readonly claims: RewardClaimsService) {}

  @Get()
  @RequirePermission('read', 'campaigns')
  overview(@Param('id') id: string) {
    return this.claims.campaign(parseId(id));
  }

  @Post(':allocationId/ship')
  @RequirePermission('manage', 'campaigns')
  async ship(@Param('id') id: string, @Param('allocationId') allocationId: string, @Body() body: Record<string, unknown>) {
    await this.claims.claimStep('campaign', parseId(allocationId), 'ship', body ?? {}, { campaignId: parseId(id) });
    return this.claims.campaign(parseId(id));
  }

  @Post(':allocationId/deliver')
  @RequirePermission('manage', 'campaigns')
  async deliver(@Param('id') id: string, @Param('allocationId') allocationId: string) {
    await this.claims.claimStep('campaign', parseId(allocationId), 'deliver', {}, { campaignId: parseId(id) });
    return this.claims.campaign(parseId(id));
  }
}

/**
 * Monthly winners and gift claims, one month at a time, shown under Monthly Reward Configs
 * (all metrics) and on each config's page (?configId=).
 */
@AdminController('monthly_reward_winners')
export class MonthlyRewardWinnersController {
  constructor(private readonly claims: RewardClaimsService) {}

  @Get()
  @RequirePermission('read', 'monthly_reward_configs')
  overview(@Query('month') month?: string, @Query('year') year?: string, @Query('configId') configId?: string) {
    return this.claims.monthly({ month, year, configId: configId ? parseId(configId).toString() : undefined });
  }

  @Post(':allocationId/ship')
  @RequirePermission('manage', 'monthly_reward_configs')
  async ship(@Param('allocationId') allocationId: string, @Body() body: Record<string, unknown>) {
    return this.step(allocationId, 'ship', body ?? {});
  }

  @Post(':allocationId/deliver')
  @RequirePermission('manage', 'monthly_reward_configs')
  async deliver(@Param('allocationId') allocationId: string, @Body() body: Record<string, unknown>) {
    return this.step(allocationId, 'deliver', body ?? {});
  }

  /** Runs the step, then returns the month of that reward with the filter the admin had (`configId` in the body). */
  private async step(allocationId: string, step: 'ship' | 'deliver', body: Record<string, unknown>) {
    const id = parseId(allocationId);
    await this.claims.claimStep('monthly', id, step, body);
    const period = await this.claims.monthlyPeriodOf(id);
    const configId = body.configId != null && body.configId !== '' ? parseId(String(body.configId)).toString() : undefined;
    return this.claims.monthly({ ...period, configId });
  }
}
