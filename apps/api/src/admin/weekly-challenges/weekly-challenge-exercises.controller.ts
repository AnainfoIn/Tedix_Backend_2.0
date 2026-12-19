import { Get, Param, Query } from '@nestjs/common';
import { parseId } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { WeeklyChallengeExercisesService } from './weekly-challenge-exercises.service';

/** The AHA exercise of weekly challenges. /admin/api/weekly-challenge-exercises */
@AdminController('weekly-challenge-exercises')
export class WeeklyChallengeExercisesController {
  constructor(private readonly service: WeeklyChallengeExercisesService) {}

  /** A grade's units with AHA exercises: ?gradeId= (required). */
  @Get('units')
  @RequirePermission('read', 'weekly_challenges')
  units(@Query('gradeId') gradeId?: string) {
    return this.service.ahaUnits(Number(parseId(gradeId ?? '')));
  }

  /** A unit's AHA exercises for the weekly challenge form (Grade › Unit › exercise). ?exclude= leaves out the challenge being edited. */
  @Get('unit/:unitId')
  @RequirePermission('read', 'weekly_challenges')
  unitAha(@Param('unitId') unitId: string, @Query('exclude') exclude?: string) {
    return this.service.unitAha(Number(parseId(unitId)), exclude ? Number(parseId(exclude)) : undefined);
  }

  @Get(':id')
  @RequirePermission('read', 'weekly_challenges')
  list(@Param('id') id: string) {
    return this.service.list(Number(parseId(id)));
  }
}
