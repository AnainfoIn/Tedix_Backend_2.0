import { Get, Param, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { parseId, parseListQuery } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { RolesService } from './roles.service';

/** The fixed roles (Admin, Teacher, Student): read-only, with what each is for and how many use it. */
@AdminController('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermission('read', 'roles')
  @ApiOperation({ summary: 'List the roles with their purpose and number of admins and app accounts' })
  list(@Query() query: Record<string, unknown>) {
    return this.roles.list(parseListQuery(query, ['id', 'name', 'createdAt', 'updatedAt']));
  }

  @Get(':id')
  @RequirePermission('read', 'roles')
  @ApiOperation({ summary: 'One role with its purpose and usage' })
  async get(@Param('id') id: string) {
    return { data: await this.roles.get(parseId(id)) };
  }
}
