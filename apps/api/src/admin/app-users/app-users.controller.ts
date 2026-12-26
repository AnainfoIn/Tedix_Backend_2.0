import { Body, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Client, ClientInfo } from '../../app-api/common/client-info';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { AppUsersService } from './app-users.service';

/**
 * App Users (students and teachers). The list, search and filters are the records resource (GET /admin/api/app_users);
 * this controller serves one user's page, editing and the account actions. Registered before the records controllers,
 * so it answers GET/PUT/DELETE /app_users/:id.
 */
@AdminController('app_users')
export class AppUsersController {
  constructor(private readonly users: AppUsersService) {}

  @Get(':id')
  @RequirePermission('read', 'accounts')
  @ApiOperation({ summary: 'One app user: account, profile, progress, state (active / not verified / suspended / deleted) and sign-in details' })
  async get(@Param('id') id: string) {
    return { data: await this.users.get(parseId(id)) };
  }

  @Put(':id')
  @RequirePermission('manage', 'accounts')
  @ApiOperation({
    summary: 'Edit an app user',
    description:
      'Fields: email, roleId (Student or Teacher), appLanguageId, userName, firstName, lastName, phone, parentPhone, parentEmail, teacherEmail, ' +
      'countryId, gradeId, cityId, schoolId. Only changed fields are checked, with the rules of the app\'s Edit account (PATCH /api/v1/me); ' +
      'other fields in the body are ignored. A new email ends every session of the user.',
  })
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return { data: await this.users.update(parseId(id), body ?? {}) };
  }

  @Delete(':id')
  @RequirePermission('manage', 'accounts')
  @ApiOperation({
    summary: 'Delete an app user (anonymise, as the app\'s Delete account)',
    description: 'Personal data is removed for good and the user can never sign in again; XP, results and leaderboards stay as "deleted_<id>". Refused while a paid subscription is active or a physical prize is on its way.',
  })
  async remove(@Param('id') id: string) {
    return { data: await this.users.remove(parseId(id)) };
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermission('manage', 'accounts')
  @ApiOperation({ summary: 'Suspend: { until: "YYYY-MM-DD" } (through that day, India time) or { until: null } (until reactivated). Signs the user out everywhere. `renewal`: "off" or "keep", required when the user has a subscription that renews (`renewal` of GET)' })
  async suspend(@CurrentAdmin() admin: AuthenticatedAdmin, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.users.suspend(parseId(id), body ?? {}, admin.id) };
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermission('manage', 'accounts')
  @ApiOperation({ summary: 'Lift a suspension (also the old admin\'s blacklist)' })
  async reactivate(@Param('id') id: string) {
    return { data: await this.users.reactivate(parseId(id)) };
  }

  @Post(':id/sign_out')
  @HttpCode(200)
  @RequirePermission('manage', 'accounts')
  @ApiOperation({ summary: 'Sign the user out of every device' })
  async signOut(@Param('id') id: string) {
    return { data: await this.users.signOutEverywhere(parseId(id)) };
  }

  @Post(':id/password_reset')
  @HttpCode(200)
  @RequirePermission('manage', 'accounts')
  @ApiOperation({ summary: 'Email the user a password reset link (verified, not suspended accounts)' })
  async passwordReset(@Param('id') id: string, @Client() client: ClientInfo) {
    return { data: await this.users.sendPasswordReset(parseId(id), client) };
  }

  @Post(':id/resend_verification')
  @HttpCode(200)
  @RequirePermission('manage', 'accounts')
  @ApiOperation({ summary: 'Email a new verification link (accounts whose email is not verified yet)' })
  async resendVerification(@Param('id') id: string, @Client() client: ClientInfo) {
    return { data: await this.users.resendVerification(parseId(id), client) };
  }
}
