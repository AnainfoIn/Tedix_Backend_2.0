import { Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { parseId } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { ALERT_GROUPS } from './alerts.rules';
import { AlertsService } from './alerts.service';

/**
 * The bell and the Notifications page of the panel: the work that waits for this admin. No permission of its own: every signed-in admin may ask,
 * and gets only the work that their role may do (alerts.rules.ts), checked on every call.
 */
@AdminController('alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get()
  @ApiOperation({ summary: 'Work that waits for this admin (or is done), newest first', description: '`action.to` is the page of the panel where it is done. `ready` false: database change 038 is not applied.' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'group', required: false, enum: [...ALERT_GROUPS] })
  @ApiQuery({ name: 'view', required: false, enum: ['open', 'done'] })
  async list(@Query() q: Record<string, string>, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.alerts.list(admin, { page: Math.max(1, Math.trunc(Number(q.page)) || 1), group: q.group, view: q.view }) };
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'The number on the bell' })
  async unread(@CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: { unread: await this.alerts.unread(admin) } };
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all as read, for this admin only' })
  async readAll(@CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.alerts.read(admin) };
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark one as read, for this admin only' })
  async read(@Param('id') id: string, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.alerts.read(admin, parseId(id)) };
  }

  @Post(':id/done')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark done, for everybody', description: 'Only contact messages and declined prizes (`canMarkDone`): everything else closes by itself when the work is done.' })
  async done(@Param('id') id: string, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.alerts.done(admin, parseId(id)) };
  }
}
