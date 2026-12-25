import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { BillingSubscribersService } from './billing-subscribers.service';

/** Admin > Subscriptions > Subscribers and Test accounts. The Admin role only. */
@AdminController('billing')
export class BillingSubscribersController {
  constructor(private readonly service: BillingSubscribersService) {}

  @Get('subscribers')
  @RequirePermission('read', 'billing')
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'view', required: false, enum: ['all', 'review'], description: 'review: only those an admin should look at' })
  @ApiOperation({ summary: 'The subscriptions bought in Tedix 2.0, the latest first (read-only)' })
  async subscribers(@Query('page') page?: string, @Query('view') view?: string) {
    return { data: await this.service.subscribers({ page, view }) };
  }

  @Post('subscribers/:id/renewal-off')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Turn the renewal of a subscriber off, in Stripe too. Paid time stays; the student gets an email. done false: Stripe did not answer, it is tried again every 5 minutes' })
  async renewalOff(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string) {
    return { data: await this.service.turnRenewalOff(admin.id, parseId(id)) };
  }

  @Get('settings')
  @RequirePermission('read', 'billing')
  @ApiOperation({ summary: 'The settings of the subscriptions' })
  async settings() {
    return { data: await this.service.settings() };
  }

  @Post('settings')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Change them: { graceDays: 0 to 30 }, the days paid Premium stays after a refused renewal. Running grace periods keep their date' })
  async saveSettings(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.service.saveSettings(admin.id, body ?? {}) };
  }

  @Get('test-accounts')
  @RequirePermission('read', 'billing')
  @ApiOperation({ summary: 'The accounts that see the prices for test accounts (ZeroTest)' })
  async testAccounts() {
    return { data: await this.service.testAccounts() };
  }

  @Post('test-accounts')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Add an app account to the test list: { account: its exact email or user name }' })
  async add(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.service.addTestAccount(admin.id, body ?? {}) };
  }

  @Post('test-accounts/:accountId/remove')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Take an account off the test list. A subscription it has goes on until it ends' })
  async remove(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('accountId') accountId: string) {
    return { data: await this.service.removeTestAccount(admin.id, parseId(accountId)) };
  }
}
