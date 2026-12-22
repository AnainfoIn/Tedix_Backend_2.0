import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { MonthlyJobAdminService } from './monthly-job-admin.service';

/** `{ data }` answers, as the other admin APIs. Admin › Monthly Rewards › Job & thresholds (db change 025): thresholds and order of the titles, Preview, runs, Process now. */
@AdminController('monthly_reward_job')
export class MonthlyJobAdminController {
  constructor(private readonly job: MonthlyJobAdminService) {}

  @Get()
  @RequirePermission('read', 'monthly_reward_configs')
  async overview() {
    return { data: await this.job.overview() };
  }

  @Get('preview')
  @RequirePermission('read', 'monthly_reward_configs')
  async preview(@Query('year') year?: string, @Query('month') month?: string) {
    return { data: await this.job.preview({ year, month }) };
  }

  @Put('configs/:id/criteria')
  @RequirePermission('manage', 'monthly_reward_configs')
  async saveCriteria(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { data: await this.job.saveCriteria(parseId(id), body ?? {}) };
  }

  @Put('order')
  @RequirePermission('manage', 'monthly_reward_configs')
  async saveOrder(@Body() body: Record<string, unknown>) {
    return { data: await this.job.saveOrder(body ?? {}) };
  }

  @Post('apply-proposed')
  @HttpCode(200)
  @RequirePermission('manage', 'monthly_reward_configs')
  async applyProposed() {
    return { data: await this.job.applyProposed() };
  }

  @Post('process')
  @HttpCode(200)
  @RequirePermission('manage', 'monthly_reward_configs')
  async processNow() {
    return { data: await this.job.processNow() };
  }
}
