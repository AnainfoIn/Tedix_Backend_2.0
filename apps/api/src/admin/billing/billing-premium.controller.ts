import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { GRANT_SOURCES } from '../../app-api/entitlements/entitlements.rules';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { BillingPremiumService } from './billing-premium.service';

const pageOf = (page?: string) => Math.max(1, Math.min(100_000, Number.parseInt(page ?? '1', 10) || 1));

/** Admin > Subscriptions > Premium access, History, Previous app. The Admin role only. */
@AdminController('billing')
export class BillingPremiumController {
  constructor(private readonly service: BillingPremiumService) {}

  @Get('premium')
  @RequirePermission('read', 'billing')
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'view', required: false, enum: ['active', 'all'] })
  @ApiQuery({ name: 'source', required: false, enum: GRANT_SOURCES })
  @ApiQuery({ name: 'search', required: false })
  @ApiOperation({ summary: 'Who has Paid Premium and why: subscriptions, gifts, prizes, and Premium from before (legacy). legacyWithoutRecord: accounts with Premium from before that have no row yet' })
  async list(@Query('page') page?: string, @Query('view') view?: string, @Query('source') source?: string, @Query('search') search?: string) {
    return { data: await this.service.list({ page: pageOf(page), view, source, search }) };
  }

  @Post('premium')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Give Premium as a gift: { account: exact email or user name, until: "YYYY-MM-DD" | null, reason, another?: true }. The student gets an email. 409: a gift already runs' })
  async give(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.service.give(admin.id, body ?? {}) };
  }

  @Post('premium/:id/end')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'End a gift or a prize now: { reason }. The student keeps Premium that comes from elsewhere. 409: a subscription or legacy Premium' })
  async end(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { data: await this.service.end(admin.id, parseId(id), body ?? {}) };
  }

  @Get('history')
  @RequirePermission('read', 'billing')
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'search', required: false, description: "A part of the student's or the admin's email, or the account number" })
  @ApiQuery({ name: 'action', required: false, description: 'The first part of the action: price, subscription, premium_grant, price_change...' })
  @ApiOperation({ summary: 'Every change to Premium, prices and subscriptions: who, when, before and after. Read only, and the database refuses to change it' })
  async history(@Query('page') page?: string, @Query('search') search?: string, @Query('action') action?: string) {
    return { data: await this.service.history({ page: pageOf(page), search, action }) };
  }

  @Get('previous-app')
  @RequirePermission('read', 'billing')
  @ApiOperation({ summary: 'The subscriptions that the previous app still calls running (at most 200), from the database only' })
  async previousApp() {
    return { data: await this.service.previousApp() };
  }

  @Post('previous-app/compare')
  @HttpCode(200)
  @RequirePermission('read', 'billing')
  @ApiOperation({ summary: 'The same, each one compared with Stripe. Read only: differences are shown, nothing is corrected' })
  async compare() {
    return { data: await this.service.compare() };
  }
}
