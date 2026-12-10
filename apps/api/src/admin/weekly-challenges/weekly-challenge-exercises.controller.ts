import { Body, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { parseId } from '../../common/list-query';
import { AdminController } from '../admin-controller.decorator';
import { RequirePermission } from '../ability/require-permission.decorator';
import { WeeklyChallengeExercisesService } from './weekly-challenge-exercises.service';

/** Exercises picked for weekly challenges. /admin/api/weekly-challenge-exercises */
@AdminController('weekly-challenge-exercises')
export class WeeklyChallengeExercisesController {
  constructor(private readonly service: WeeklyChallengeExercisesService) {}

  /** Draft weekly challenges exercises can be added to. ?lessonId= keeps only that lesson's. */
  @Get('drafts')
  @RequirePermission('read', 'weekly_challenges')
  drafts(@Query('lessonId') lessonId?: string) {
    return this.service.drafts(lessonId ? Number(parseId(lessonId)) : undefined);
  }

  /** A lesson's exercises with their Challenge tick, question / review state and the other weekly challenges using them. ?exclude= leaves out the challenge being edited. */
  @Get('lesson/:lessonId')
  @RequirePermission('read', 'weekly_challenges')
  lessonExercises(@Param('lessonId') lessonId: string, @Query('exclude') exclude?: string) {
    return this.service.lessonExercises(Number(parseId(lessonId)), exclude ? Number(parseId(exclude)) : undefined);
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
