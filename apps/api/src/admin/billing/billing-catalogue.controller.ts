import { Body, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { BillingCatalogueService } from './billing-catalogue.service';

/** Admin > Subscriptions > Products & prices. The Admin role only. Stripe is only read, except for a new price. */
@AdminController('billing')
export class BillingCatalogueController {
  constructor(private readonly catalogue: BillingCatalogueService) {}

  @Get('catalogue')
  @RequirePermission('read', 'billing')
  @ApiOperation({ summary: 'The Stripe products and prices as last read, active, archived, deleted and inline, what is on sale in the app, why a price cannot be sold, and the old plans' })
  async overview() {
    return { data: await this.catalogue.overview() };
  }

  @Post('catalogue/sync')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Read the catalogue from Stripe now (read-only in Stripe). 409: a reading is running; 422: Stripe refused, with the reason' })
  async sync(@CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.catalogue.readFromStripe(admin.id) };
  }

  @Post('prices/:id/new-amount')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({
    summary: 'Create a price IN STRIPE like this one with another amount: { amount: "25.00", code | currentPassword }',
    description: 'Same product, currency, period and tax setting. Not on sale until it is published; subscribers and other prices do not change. 409: this price already exists. 422: Stripe refused, with the reason. `read` false: created, but the catalogue could not be read again yet.',
  })
  async createPrice(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { data: await this.catalogue.createPrice(admin.id, parseId(id), body ?? {}) };
  }

  @Post('prices/:id/publish')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({
    summary: 'Put a price on sale in the app: { seen: { unitAmount, currency, interval, intervalCount }, code | currentPassword }',
    description: 'Changes Tedix only. The price is read from Stripe again and must be the one seen. `code`: the 2FA code when 2FA is on, else `currentPassword`. It is for every student; a free price gives them Premium without paying, and needs db change 036. 409: the price changed, or another price of the product for the same period is on sale.',
  })
  async publish(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { data: await this.catalogue.publish(admin.id, parseId(id), body ?? {}) };
  }

  @Post('prices/:id/take-off-sale')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Stop new sales of a price. Subscribers are not affected; nothing changes in Stripe' })
  async takeOffSale(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string) {
    return { data: await this.catalogue.takeOffSale(admin.id, parseId(id)) };
  }

  @Post('prices/:id/archive')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Archive a price IN STRIPE: { code | currentPassword }. Nobody new can buy it, anywhere; its subscribers keep it. 422: on sale, or Stripe refused (the default price of a product); 409: a price change needs it' })
  async archive(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { data: await this.catalogue.setArchived(admin.id, parseId(id), true, body ?? {}) };
  }

  @Post('prices/:id/activate')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Make an archived price active again IN STRIPE: { code | currentPassword }. It does not go on sale by itself' })
  async activate(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { data: await this.catalogue.setArchived(admin.id, parseId(id), false, body ?? {}) };
  }

  @Post('products/:id/seen')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Clear the "changed in Stripe" mark of a product' })
  async productSeen(@Param('id') id: string) {
    return { data: await this.catalogue.markSeen('products', parseId(id)) };
  }

  @Post('prices/:id/seen')
  @HttpCode(200)
  @RequirePermission('manage', 'billing')
  @ApiOperation({ summary: 'Clear the "changed in Stripe" mark of a price' })
  async priceSeen(@Param('id') id: string) {
    return { data: await this.catalogue.markSeen('prices', parseId(id)) };
  }
}
