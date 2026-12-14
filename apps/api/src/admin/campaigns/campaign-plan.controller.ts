import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { parseId } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { CampaignPlanService } from './campaign-plan.service';

/** Questions of Periodic / Special Arena campaigns. /admin/api/campaign-plan */
@AdminController('campaign-plan')
export class CampaignPlanController {
  constructor(private readonly service: CampaignPlanService) {}

  /**
   * Lessons with their Challenge exercise count (0 = not eligible) and the automatic selection (`auto`): ?countryIds=
   * &gradeIds=&subjectIds= (lists), optionally &masterIds=&mainIds=&unitIds=; or ?unitIds= alone; or ?ids=.
   */
  @Get('lessons')
  @RequirePermission('read', 'campaigns')
  lessons(@Query() query: Record<string, string>) {
    return this.service.lessons(query);
  }

  /** ?level=grades|subjects|masters|mains|units with the parent lists (countryIds, gradeIds, subjectIds, masterIds, mainIds). */
  @Get('levels')
  @RequirePermission('read', 'campaigns')
  levels(@Query() query: Record<string, string>) {
    return this.service.levels(String(query.level ?? ''), query);
  }

  /** Body { lessonIds } — the 20 questions these lessons make, by lesson and Template, and why not when they can't. */
  @Post('preview')
  @HttpCode(200)
  @RequirePermission('read', 'campaigns')
  preview(@Body() body: Record<string, unknown>) {
    return this.service.preview(body ?? {});
  }

  /** The questions a campaign has frozen (null when none yet). */
  @Get(':id')
  @RequirePermission('read', 'campaigns')
  stored(@Param('id') id: string) {
    return this.service.stored(Number(parseId(id)));
  }
}
