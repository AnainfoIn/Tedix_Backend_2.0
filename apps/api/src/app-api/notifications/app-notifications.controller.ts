import { Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam } from '@nestjs/swagger';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, parseOrThrow } from '../common/validation';
import { idParam, LIST_EXAMPLE, listQuery, listSchema, unreadSchema } from './app-notifications.schemas';
import { AppNotificationsService } from './app-notifications.service';

/**
 * The bell of the app and its list. Guests have none (403 ACCOUNT_REQUIRED): hide the bell. The Notifications switch in Settings is
 * `notificationsAllowed` of GET and PATCH /me: it stops new competitions, reminders and news, never prizes, account and Premium.
 */
@AppApiController('notifications', APP_TAGS.notifications)
@AppAuth()
@ApiErrors([[403, 'ACCOUNT_REQUIRED', 'A guest: there is no bell']], { validation: false })
export class AppNotificationsController {
  constructor(private readonly notifications: AppNotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'My notifications, newest first', description: '`title` and `body` are ready English text. Open `action.screen` with `action.params` when the row is tapped, and mark it as read. Load the next page while `hasMore`.' })
  @ApiData(200, 'A page of the list', listSchema, LIST_EXAMPLE)
  async list(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.notifications.list(me.accountId, parseOrThrow(listQuery, query)) };
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'The number on the bell', description: 'Ask when the app opens, when the student comes back to it, and every 2 minutes while it is open.' })
  @ApiData(200, 'How many are unread', unreadSchema, { unread: 3 })
  async unread(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.notifications.unread(me.accountId) };
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all as read' })
  @ApiData(200, 'Done', unreadSchema, { unread: 0 })
  async readAll(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.notifications.readAll(me.accountId) };
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiParam({ name: 'id', type: Number, example: 812 })
  @ApiOperation({ summary: 'Mark one as read', description: 'Calling it again changes nothing.' })
  @ApiData(200, 'How many are still unread', unreadSchema, { unread: 2 })
  @ApiErrors([[404, 'NOT_FOUND', 'No such notification of this student']])
  async read(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.notifications.read(me.accountId, BigInt(parseOrThrow(idParam, params).id)) };
  }
}
