import { Body, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { AccountService } from './account.service';

/**
 * My Account: the signed-in admin's own email, password and two-factor authentication.
 * Open to every signed-in admin (no extra permission); each change needs the current password
 * or a code from the authenticator app.
 */
@AdminController('account')
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @Get()
  @ApiOperation({ summary: 'My account: email, role and whether 2FA is on' })
  async get(@CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.account.get(admin.id) };
  }

  @Put('email')
  @ApiOperation({ summary: 'Change my email: { email, currentPassword }' })
  async changeEmail(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.account.changeEmail(admin.id, body ?? {}) };
  }

  @Put('password')
  @ApiOperation({ summary: 'Change my password: { currentPassword, password, passwordConfirmation }. Returns a new session; other devices are signed out.' })
  async changePassword(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.account.changePassword(admin.id, body ?? {}) };
  }

  @Post('2fa/setup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start 2FA setup: returns the QR code, the secret and a setupToken (valid 10 minutes). Nothing is saved yet.' })
  async startTwoFactor(@CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.account.startTwoFactor(admin.id) };
  }

  @Post('2fa/enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Turn 2FA on: { setupToken, code } with a code from the authenticator app' })
  async enableTwoFactor(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.account.enableTwoFactor(admin.id, body ?? {}) };
  }

  @Post('2fa/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Turn 2FA off: { currentPassword, code }' })
  async disableTwoFactor(@CurrentAdmin() admin: AuthenticatedAdmin, @Body() body: Record<string, unknown>) {
    return { data: await this.account.disableTwoFactor(admin.id, body ?? {}) };
  }
}
