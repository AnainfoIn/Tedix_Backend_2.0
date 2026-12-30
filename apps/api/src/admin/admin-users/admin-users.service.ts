import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ListQuery } from '../../common/list-query';
import { baseError, throwIfErrors } from '../../common/validation-error';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { PrismaService } from '../../prisma/prisma.service';
import { hashPassword, passwordErrors } from '../auth/password';

/** Admin users always get this role; the app roles (Student, Teacher) are never offered. */
export const ADMIN_ROLE_NAME = 'Admin';
/** Same limit as the Rails AdminUser model. */
export const EMAIL_MAX = 60;
/** name@domain.tld: no spaces, one @, a dot in the domain and a 2+ letter ending. */
const EMAIL_FORMAT = /^[^\s@]+@([^\s@.]+\.)+[A-Za-z]{2,}$/;
/** Serialises "is another admin left?" checks so two deletes can't remove the last two admins. */
const LAST_ADMIN_LOCK = 482_901;

export interface AdminUserInput {
  email?: unknown;
  password?: unknown;
  passwordConfirmation?: unknown;
}

const select = {
  id: true,
  email: true,
  roleId: true,
  twoFactorEnabled: true,
  googleSecret: true,
  createdAt: true,
  updatedAt: true,
  role: { select: { id: true, name: true } },
} satisfies Prisma.AdminUserSelect;

type Row = Prisma.AdminUserGetPayload<{ select: typeof select }>;

/** What the panel sees: never the password hash or the 2FA secret. 2FA counts as on only with a secret, as in Rails. */
function toPublic({ googleSecret, ...row }: Row) {
  return { ...row, twoFactorEnabled: Boolean(row.twoFactorEnabled && googleSecret) };
}

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** Email rules shared by Admin Users and My Account. */
export async function emailErrors(prisma: PrismaService, email: string, exceptId: bigint | null): Promise<string[]> {
  if (!email) return ["Email can't be blank"];
  const errors: string[] = [];
  if (email.length > EMAIL_MAX) errors.push(`Email is too long (maximum is ${EMAIL_MAX} characters)`);
  if (!EMAIL_FORMAT.test(email)) errors.push('Email must be a valid email address');
  if (!errors.length) {
    const clash = await prisma.adminUser.findFirst({
      where: { email: { equals: email, mode: 'insensitive' }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true },
    });
    if (clash) errors.push('Email is already used by another admin');
  }
  return errors;
}

/**
 * Admin users. Every admin has the Admin role. Each admin manages their own email, password
 * and 2FA in My Account; here admins create others, change their email, reset their password
 * or 2FA, and delete them. An admin can't do these to themselves, and the last admin stays.
 */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emails: NotificationEmailsService,
  ) {}

  async list(query: ListQuery, filters: { twoFactorEnabled?: boolean }) {
    const twoFactor: Prisma.AdminUserWhereInput | undefined =
      filters.twoFactorEnabled === undefined
        ? undefined
        : filters.twoFactorEnabled
          ? { twoFactorEnabled: true, googleSecret: { not: null } }
          : { OR: [{ twoFactorEnabled: { not: true } }, { googleSecret: null }] };
    const where: Prisma.AdminUserWhereInput = {
      AND: [query.q ? { email: { contains: query.q, mode: 'insensitive' } } : {}, twoFactor ?? {}],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.adminUser.findMany({ where, select, skip: query.skip, take: query.take, orderBy: { [query.sortField]: query.sortOrder } }),
      this.prisma.adminUser.count({ where }),
    ]);
    return { data: rows.map(toPublic), total };
  }

  async get(id: bigint) {
    const row = await this.prisma.adminUser.findUnique({ where: { id }, select });
    if (!row) throw new NotFoundException('Admin user not found');
    return toPublic(row);
  }

  async create(input: AdminUserInput) {
    const email = normalizeEmail(input.email);
    throwIfErrors({
      email: await emailErrors(this.prisma, email, null),
      password: passwordErrors(input.password, input.passwordConfirmation, { email }),
    });
    const role = await this.adminRole();
    const created = await this.prisma.adminUser.create({
      data: { email, roleId: role.id, encryptedPassword: await hashPassword(String(input.password)) },
      select: { id: true },
    });
    return this.get(created.id);
  }

  /** Only the email changes here; passwords and 2FA have their own actions. */
  async update(id: bigint, input: AdminUserInput, actorId: bigint) {
    this.notSelf(id, actorId, 'Change your own email in My Account.');
    const current = await this.get(id);
    if (input.email === undefined) return current;
    const email = normalizeEmail(input.email);
    if (email === current.email) return current;
    throwIfErrors({ email: await emailErrors(this.prisma, email, id) });
    await this.prisma.adminUser.update({ where: { id }, data: { email } });
    return this.get(id);
  }

  /** Sets a new password; the admin is signed out everywhere (sessions are tied to the password). */
  async resetPassword(id: bigint, input: AdminUserInput, actorId: bigint) {
    this.notSelf(id, actorId, 'Change your own password in My Account.');
    const current = await this.get(id);
    throwIfErrors({ password: passwordErrors(input.password, input.passwordConfirmation, { email: current.email }) });
    await this.prisma.adminUser.update({ where: { id }, data: { encryptedPassword: await hashPassword(String(input.password)) } });
    await this.tell(id, current.email, 'Your password was reset', 'Another admin set a new password for your Tedix Admin account, and you were signed out everywhere. Ask them for it, then change it in My Account.');
    return this.get(id);
  }

  /** Turns 2FA off (for a lost phone); the admin sets it up again in My Account. */
  async resetTwoFactor(id: bigint, actorId: bigint) {
    this.notSelf(id, actorId, 'Turn off your own two-factor authentication in My Account.');
    const current = await this.get(id);
    if (!current.twoFactorEnabled) baseError('Two-factor authentication is already off for this admin.');
    await this.prisma.adminUser.update({ where: { id }, data: { twoFactorEnabled: false, googleSecret: null } });
    await this.tell(id, current.email, 'Your two-factor authentication was turned off', 'Another admin turned off two-factor authentication for your Tedix Admin account. Turn it on again in My Account.');
    return this.get(id);
  }

  async remove(id: bigint, actorId: bigint) {
    this.notSelf(id, actorId, 'You cannot delete your own account.');
    const admin = await this.get(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1)', LAST_ADMIN_LOCK);
      const others = await tx.adminUser.count({
        where: { NOT: { id }, role: { name: { equals: ADMIN_ROLE_NAME, mode: 'insensitive' } } },
      });
      if (others === 0) baseError('This is the last admin. Add another admin before deleting this one.');
      await tx.adminUser.delete({ where: { id } });
    });
    return admin;
  }

  /** Security: the admin hears of it by email, whoever did it. Without db change 038 nothing is sent, as before. */
  private async tell(id: bigint, email: string, headline: string, detail: string) {
    if (await this.emails.ready()) await this.emails.deliver({ template: 'admin-security', adminUserId: id, to: email, values: { name: 'there', headline, detail } });
  }

  private notSelf(id: bigint, actorId: bigint, message: string) {
    if (id === actorId) baseError(message);
  }

  private async adminRole() {
    const role = await this.prisma.role.findFirst({ where: { name: { equals: ADMIN_ROLE_NAME, mode: 'insensitive' } } });
    if (!role) baseError('The Admin role is missing from Roles.');
    return role;
  }
}
