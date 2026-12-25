import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { BillingPriceChangesService } from './billing-price-changes.service';

/** Admin > Subscriptions > Price changes. The Admin role only. */
@AdminController('billing/price-changes')
export class BillingPriceChangesController {
  constructor(private readonly service: BillingPriceChangesService) {}

  @Get()
  @RequirePermission('read', 'billing')
  @ApiOperation({ summary: 'The price changes with their answers, and which could be started: two prices of one product, the new one on sale, with subscribers on the old one' })
  async overview() {
    return { data: await this.service.overview() };
  }

  @Get(':id/answers')
  @RequirePermission('read', 'billing')
  @ApiQuery({ name: 'page', required: false })
  @ApiOperation({ summary: 'Every subscriber asked: what was sent and when, the answer and the sentence agreed to, and what Stripe still has to do' })
  async answers(@Param('id') id: string, @Query('page') page?: string) {
    return { data: await this.service.answers(parseId(id), Math.max(1, Math.min(100_000, Number.parseInt(page ?? '1', 10) || 1))) };
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({
    summary: 'Start: { fromPriceId, toPriceId, noticeDays: 30 to 90, noAnswer: "end" | "keep", seen: { from, to }, code | currentPassword }',
    description: 'Changes nothing in Stripe. Each subscriber gets the notice noticeDays to noticeDays + 7 days before the renewal, reminders 14 and 3 days before, and pays the new price only after accepting it. noAnswer "end": without a yes the renewal goes off; "keep": the old price stays. 409: other amounts than shown, or already running.',
  })
  async start(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.service.start(admin.id, body ?? {}) };
  }

  @Post(':id/stop')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Stop asking. Who has not answered keeps the old price; a yes already given stays' })
  async stop(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string) {
    return { data: await this.service.stop(admin.id, parseId(id)) };
  }
}
