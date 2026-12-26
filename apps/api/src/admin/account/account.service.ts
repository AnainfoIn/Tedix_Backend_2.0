import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { baseError, throwIfErrors } from '../../common/validation-error';
import { PrismaService } from '../../prisma/prisma.service';
import { emailErrors, normalizeEmail } from '../admin-users/admin-users.service';
import { AdminAuthService } from '../auth/admin-auth.service';
import { AdminTokenService } from '../auth/admin-token.service';
import { LoginRateLimiter } from '../auth/login-rate-limiter';
import { hashPassword, passwordErrors, verifyPassword } from '../auth/password';
import { generateTotpSecret, provisioningUri, qrCodeSvg, verifyTotp } from '../auth/totp';

const WRONG_PASSWORD = 'Current password is incorrect';
const WRONG_CODE = 'The code is not correct. Check that the time on your phone is set automatically, then try again.';

/**
 * My Account: each admin changes their own email, password and 2FA. Every change asks for the
 * current password (or a code from the authenticator app), and failed attempts are limited.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: AdminTokenService,
    private readonly limiter: LoginRateLimiter,
    private readonly auth: AdminAuthService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async get(adminId: bigint) {
    const admin = await this.load(adminId);
    return {
      id: admin.id,
      email: admin.email,
      role: admin.role.name,
      twoFactorEnabled: Boolean(admin.twoFactorEnabled && admin.googleSecret),
      createdAt: admin.createdAt,
      updatedAt: admin.updatedAt,
    };
  }

  async changeEmail(adminId: bigint, body: { email?: unknown; currentPassword?: unknown }) {
    const admin = await this.load(adminId);
    await this.checkPassword(admin, body.currentPassword);
    const email = normalizeEmail(body.email);
    if (email !== admin.email) {
      throwIfErrors({ email: await emailErrors(this.prisma, email, admin.id) });
      await this.prisma.adminUser.update({ where: { id: admin.id }, data: { email } });
    }
    return this.get(adminId);
  }

  /** Changes the password and returns a new session for this device; other devices are signed out. */
  async changePassword(adminId: bigint, body: { currentPassword?: unknown; password?: unknown; passwordConfirmation?: unknown }) {
    const admin = await this.load(adminId);
    await this.checkPassword(admin, body.currentPassword);
    const errors = passwordErrors(body.password, body.passwordConfirmation, { email: admin.email });
    if (!errors.length && (await verifyPassword(String(body.password), admin.encryptedPassword))) {
      errors.push('The new password must be different from the current one');
    }
    throwIfErrors({ password: errors });
    const encryptedPassword = await hashPassword(String(body.password));
    await this.prisma.adminUser.update({ where: { id: admin.id }, data: { encryptedPassword } });
    return { ...this.tokens.issueSession(admin.id, encryptedPassword), admin: await this.auth.me(admin.id) };
  }

  /** Step 1: a new secret and QR code. Nothing is saved until a code from the app is confirmed. */
  async startTwoFactor(adminId: bigint) {
    const admin = await this.load(adminId);
    if (admin.twoFactorEnabled && admin.googleSecret) baseError('Two-factor authentication is already on.');
    const secret = generateTotpSecret();
    const uri = provisioningUri(this.env.admin2faIssuer, admin.email, secret);
    const setup = this.tokens.issueTwoFactorSetup(admin.id, admin.encryptedPassword, secret);
    return { secret, qrCodeSvg: await qrCodeSvg(uri), setupToken: setup.token, expiresAt: setup.expiresAt };
  }

  /** Step 2: turns 2FA on once the code from the app matches the new secret. */
  async enableTwoFactor(adminId: bigint, body: { setupToken?: unknown; code?: unknown }) {
    const admin = await this.load(adminId);
    if (admin.twoFactorEnabled && admin.googleSecret) baseError('Two-factor authentication is already on.');
    const claims = this.tokens.verify(typeof body.setupToken === 'string' ? body.setupToken : undefined, 'admin_2fa_setup');
    if (!claims || claims.sub !== admin.id.toString() || !claims.sec || AdminTokenService.passwordVersion(admin.encryptedPassword) !== claims.pv) {
      baseError('This setup has expired. Start the setup again.');
    }
    await this.checkCode(admin.id, body.code, claims.sec);
    await this.prisma.adminUser.update({ where: { id: admin.id }, data: { twoFactorEnabled: true, googleSecret: claims.sec } });
    return this.get(adminId);
  }

  async disableTwoFactor(adminId: bigint, body: { currentPassword?: unknown; code?: unknown }) {
    const admin = await this.load(adminId);
    if (!(admin.twoFactorEnabled && admin.googleSecret)) baseError('Two-factor authentication is already off.');
    await this.checkPassword(admin, body.currentPassword);
    await this.checkCode(admin.id, body.code, admin.googleSecret);
    await this.prisma.adminUser.update({ where: { id: admin.id }, data: { twoFactorEnabled: false, googleSecret: null } });
    return this.get(adminId);
  }

  /** Before a sensitive action: a code from the authenticator app when 2FA is on, else the current password. */
  async confirmIdentity(adminId: bigint, body: { currentPassword?: unknown; code?: unknown }): Promise<void> {
    const admin = await this.load(adminId);
    if (admin.twoFactorEnabled && admin.googleSecret) await this.checkCode(admin.id, body.code, admin.googleSecret);
    else await this.checkPassword(admin, body.currentPassword);
  }

  private async load(adminId: bigint) {
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId }, include: { role: true } });
    if (!admin) throw new NotFoundException('Admin user not found');
    return admin;
  }

  private async checkPassword(admin: { id: bigint; encryptedPassword: string }, password: unknown) {
    const key = `account-password:${admin.id}`;
    this.limiter.assertAllowed(key);
    if (typeof password !== 'string' || !password) throwIfErrors({ currentPassword: ['Enter your current password'] });
    if (!(await verifyPassword(String(password), admin.encryptedPassword))) {
      this.limiter.recordFailure(key);
      throwIfErrors({ currentPassword: [WRONG_PASSWORD] });
    }
    this.limiter.reset(key);
  }

  private async checkCode(adminId: bigint, code: unknown, secret: string | null | undefined) {
    const key = `account-otp:${adminId}`;
    this.limiter.assertAllowed(key);
    const value = String(code ?? '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(value)) throwIfErrors({ code: ['Enter the 6-digit code from your authenticator app'] });
    if (!verifyTotp(value, secret)) {
      this.limiter.recordFailure(key);
      throwIfErrors({ code: [WRONG_CODE] });
    }
    this.limiter.reset(key);
  }
}
