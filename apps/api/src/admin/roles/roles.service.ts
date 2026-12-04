import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { ListQuery } from '../../common/list-query';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * The fixed roles. They are read-only in the admin: the app and both backends look roles up
 * by name, so renaming or deleting one would break sign-up and sign-in.
 */
export const ROLE_INFO: Record<string, { kind: 'admin' | 'app'; description: string }> = {
  admin: { kind: 'admin', description: 'Signs in to this admin panel and manages content, settings and other admins.' },
  teacher: { kind: 'app', description: 'Uses the Tedix app as a teacher.' },
  student: { kind: 'app', description: 'Uses the Tedix app as a student.' },
};

@Injectable()
export class RolesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListQuery) {
    const where: Prisma.RoleWhereInput = query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {};
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.role.findMany({ where, skip: query.skip, take: query.take, orderBy: { [query.sortField]: query.sortOrder } }),
      this.prisma.role.count({ where }),
    ]);
    return { data: await this.withUsage(rows), total };
  }

  async get(id: bigint) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException('Role not found');
    return (await this.withUsage([role]))[0];
  }

  /** Adds what the role is for and how many admins and app accounts have it. */
  private async withUsage(roles: Role[]) {
    if (!roles.length) return [];
    const ids = roles.map((r) => r.id);
    const [admins, accounts] = await Promise.all([
      this.prisma.adminUser.groupBy({ by: ['roleId'], where: { roleId: { in: ids } }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ role_id: bigint | number; n: number }[]>`SELECT role_id, COUNT(*)::int AS n FROM accounts WHERE role_id = ANY(${ids}::bigint[]) GROUP BY role_id`,
    ]);
    return roles.map((role) => {
      const info = ROLE_INFO[role.name.trim().toLowerCase()];
      return {
        ...role,
        kind: info?.kind ?? 'other',
        description: info?.description ?? 'Not used by the admin panel or the app.',
        adminUsersCount: admins.find((a) => a.roleId === role.id)?._count._all ?? 0,
        // accounts.role_id may be an integer column: compare as text.
        accountsCount: accounts.find((a) => String(a.role_id) === String(role.id))?.n ?? 0,
      };
    });
  }
}
