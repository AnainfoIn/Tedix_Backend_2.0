import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { parseId, parseListQuery } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { AdminUserInput, AdminUsersService } from './admin-users.service';

/**
 * Admin users. Admins manage each other here; their own email, password and 2FA are in
 * My Account (/admin/api/account). Nobody sees another admin's 2FA secret.
 */
@AdminController('admin_users')
export class AdminUsersController {
  constructor(private readonly adminUsers: AdminUsersService) {}

  @Get()
  @RequirePermission('read', 'admin_users')
  @ApiOperation({ summary: 'List admin users (search by email, filter by twoFactorEnabled=true|false)' })
  list(@Query() query: Record<string, unknown>) {
    const twoFactor = query.twoFactorEnabled;
    return this.adminUsers.list(parseListQuery(query, ['id', 'email', 'createdAt', 'updatedAt']), {
      twoFactorEnabled: twoFactor === 'true' ? true : twoFactor === 'false' ? false : undefined,
    });
  }

  @Get(':id')
  @RequirePermission('read', 'admin_users')
  @ApiOperation({ summary: 'One admin user (no password or 2FA secret)' })
  async get(@Param('id') id: string) {
    return { data: await this.adminUsers.get(parseId(id)) };
  }

  @Post()
  @RequirePermission('manage', 'admin_users')
  @ApiOperation({ summary: 'Create an admin: { email, password, passwordConfirmation }. The role is always Admin.' })
  async create(@Body() body: AdminUserInput) {
    return { data: await this.adminUsers.create(body ?? {}) };
  }

  @Put(':id')
  @RequirePermission('manage', 'admin_users')
  @ApiOperation({ summary: "Change another admin's email: { email }" })
  async update(@Param('id') id: string, @Body() body: AdminUserInput, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.adminUsers.update(parseId(id), body ?? {}, admin.id) };
  }

  @Delete(':id')
  @RequirePermission('manage', 'admin_users')
  @ApiOperation({ summary: 'Delete another admin (the last admin and your own account cannot be deleted)' })
  async remove(@Param('id') id: string, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.adminUsers.remove(parseId(id), admin.id) };
  }

  @Post(':id/reset_password')
  @HttpCode(200)
  @RequirePermission('manage', 'admin_users')
  @ApiOperation({ summary: "Set a new password for another admin: { password, passwordConfirmation }. Signs them out everywhere." })
  async resetPassword(@Param('id') id: string, @Body() body: AdminUserInput, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.adminUsers.resetPassword(parseId(id), body ?? {}, admin.id) };
  }

  @Post(':id/reset_2fa')
  @HttpCode(200)
  @RequirePermission('manage', 'admin_users')
  @ApiOperation({ summary: "Turn off another admin's two-factor authentication (e.g. lost phone); they set it up again in My Account" })
  async resetTwoFactor(@Param('id') id: string, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.adminUsers.resetTwoFactor(parseId(id), admin.id) };
  }
}
