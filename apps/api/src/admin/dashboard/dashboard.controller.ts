import { Get, Query } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { ContentStatsService } from './content-stats.service';

/** Headline numbers for the admin home page. Grows as modules are migrated. */
@AdminController('dashboard')
export class DashboardController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contentStats: ContentStatsService,
  ) {}

  @Get()
  @RequirePermission('read', 'dashboard')
  async summary() {
    const [adminUsers, roles, accounts] = await Promise.all([
      this.prisma.adminUser.count(),
      this.prisma.role.count(),
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*)::bigint AS n FROM accounts`,
    ]);
    return { data: { adminUsers, roles, appAccounts: Number(accounts[0]?.n ?? 0) } };
  }

  /**
   * GET /admin/api/dashboard/content?countryId=: lessons, micro lessons and exercises, with
   * generated (template) and regular exercises, in total and per country, grade and subject.
   */
  @Get('content')
  @RequirePermission('read', 'lessons')
  @ApiQuery({ name: 'countryId', required: false, type: Number, description: 'Only this country (all countries when left out)' })
  async content(@Query('countryId') countryId?: string) {
    const id = Number(countryId);
    return { data: await this.contentStats.stats(Number.isSafeInteger(id) && id > 0 ? id : undefined) };
  }
}
