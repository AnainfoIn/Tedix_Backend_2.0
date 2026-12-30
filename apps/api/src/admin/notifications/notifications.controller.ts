import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { parseId } from '../../common/list-query';
import { RequirePermission } from '../ability/require-permission.decorator';
import { AdminController } from '../admin-controller.decorator';
import { AuthenticatedAdmin } from '../auth/admin-auth.guard';
import { CurrentAdmin } from '../auth/current-admin.decorator';
import { parseIdList } from '../contents/contents.service';
import { AnnouncementsService } from './notifications.service';

const LIST_KEYS = new Set(['page', 'perPage', 'sort', 'order', 'q', 'ids']);
/** Repeated in the address (`country=A&country=B`): a school's name can hold a comma. */
const names = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).map((s) => String(s).trim()).filter(Boolean);
type Body_ = Record<string, unknown>;

/** Announcements (the old "Notifications" page): write, send or schedule, follow the delivery, withdraw. Needs database change 038. */
@AdminController('notifications')
export class NotificationsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get()
  @RequirePermission('read', 'notifications')
  @ApiOperation({ summary: 'Announcements, newest first', description: 'Filters: `status`, `type`, `problems=true` (an email failed), `q` (title).' })
  list(@Query() query: Body_) {
    if (query.ids !== undefined) return this.announcements.many(parseIdList(query.ids));
    const page = Math.max(1, Math.trunc(Number(query.page ?? 1)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(query.perPage ?? 25)) || 25));
    return this.announcements.list({
      skip: (page - 1) * perPage, take: perPage, q: typeof query.q === 'string' ? query.q.trim() : undefined, sortOrder: String(query.order ?? 'DESC').toLowerCase() === 'asc' ? 'asc' : 'desc',
      filters: Object.fromEntries(Object.entries(query).filter(([k]) => !LIST_KEYS.has(k))),
    });
  }

  @Get('targeting-options')
  @RequirePermission('read', 'notifications')
  @ApiOperation({ summary: 'Cities, schools or grades of students in the chosen countries' })
  async options(@Query() query: Body_) {
    return { data: await this.announcements.options(String(query.type ?? ''), names(query.country), names(query.city), names(query.school)) };
  }

  @Post('audience')
  @HttpCode(200)
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'How many students a form would reach now (nothing is saved)' })
  async count(@Body() body: Body_) {
    return { data: await this.announcements.count(body ?? {}) };
  }

  @Get(':id')
  @RequirePermission('read', 'notifications')
  @ApiOperation({ summary: 'One announcement with its delivery and the emails that failed' })
  async get(@Param('id') id: string) {
    return { data: await this.announcements.get(parseId(id)) };
  }

  @Post()
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Save a new draft (nothing is sent)' })
  async create(@Body() body: Body_, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.announcements.create(body ?? {}, admin) };
  }

  @Put(':id')
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Change a draft or a scheduled announcement' })
  async update(@Param('id') id: string, @Body() body: Body_) {
    return { data: await this.announcements.update(parseId(id), body ?? {}) };
  }

  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Send now, or at a time', description: '`at` (ISO) schedules it; without it, it is sent now. `students`: the number the admin confirmed; 409 when it is another one by now.' })
  async send(@Param('id') id: string, @Body() body: Body_) {
    return { data: await this.announcements.send(parseId(id), body ?? {}) };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Scheduled → draft' })
  async cancel(@Param('id') id: string) {
    return { data: await this.announcements.cancel(parseId(id)) };
  }

  @Post(':id/stop')
  @HttpCode(200)
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'While it is sent: nobody more gets it' })
  async stop(@Param('id') id: string) {
    return { data: await this.announcements.stop(parseId(id)) };
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Take it out of every student\'s list (emails already sent stay)' })
  async withdraw(@Param('id') id: string) {
    return { data: await this.announcements.withdraw(parseId(id)) };
  }

  @Post(':id/duplicate')
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'A new draft with the same content and choices' })
  async duplicate(@Param('id') id: string, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.announcements.duplicate(parseId(id), admin) };
  }

  @Post(':id/test')
  @HttpCode(200)
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Email it to the signed-in admin only' })
  async test(@Param('id') id: string, @CurrentAdmin() admin: AuthenticatedAdmin) {
    return { data: await this.announcements.test(parseId(id), admin) };
  }

  @Post(':id/retry-emails')
  @HttpCode(200)
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Try the failed emails again' })
  async retry(@Param('id') id: string) {
    return { data: await this.announcements.retryEmails(parseId(id)) };
  }

  @Delete(':id')
  @RequirePermission('manage', 'notifications')
  @ApiOperation({ summary: 'Delete a draft' })
  async remove(@Param('id') id: string) {
    return { data: await this.announcements.remove(parseId(id)) };
  }
}
