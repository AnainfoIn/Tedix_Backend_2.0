import { Body, Delete, Get, Param, Post } from '@nestjs/common';
import { parseId } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { WeeklyChallengeExercisesService } from './weekly-challenge-exercises.service';

/** Exercises picked for weekly challenges. /admin/api/weekly-challenge-exercises */
@AdminController('weekly-challenge-exercises')
export class WeeklyChallengeExercisesController {
  constructor(private readonly service: WeeklyChallengeExercisesService) {}

  /** Draft weekly challenges the Export dialog can add to. */
  @Get('drafts')
  @RequirePermission('read', 'weekly_challenges')
  drafts() {
    return this.service.drafts();
  }

  /** Body: { exerciseIds: number[], weeklyChallengeId?: number } — none means a new Draft. */
  @Post('export')
  @RequirePermission('manage', 'weekly_challenges')
  export(@Body() body: Record<string, any>) {
    return this.service.export(body ?? {});
  }

  @Get(':id')
  @RequirePermission('read', 'weekly_challenges')
  list(@Param('id') id: string) {
    return this.service.list(Number(parseId(id)));
  }

  @Delete(':id/:exerciseId')
  @RequirePermission('manage', 'weekly_challenges')
  remove(@Param('id') id: string, @Param('exerciseId') exerciseId: string) {
    return this.service.remove(Number(parseId(id)), Number(parseId(exerciseId)));
  }
}
