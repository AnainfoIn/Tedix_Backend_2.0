import { Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { idName } from '../common/schemas';
import { ApiData, ApiErrors, parseOrThrow } from '../common/validation';
import { curriculumSearchExample, curriculumSearchQuery, curriculumSearchSchema, RESULTS_PER_LEVEL, SEARCH_LEVELS } from './curriculum-search.schemas';
import { CurriculumSearchService } from './curriculum-search.service';
import { CurriculumService } from './curriculum.service';

const querySchema = z.object({
  gradeId: z.coerce.number({ error: 'gradeId must be a number' }).int().positive('gradeId must be a number').optional(),
  includeMaterials: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
});

const materials = z.object({ cheatsheetPdf: z.string().nullable(), summaryPdf: z.string().nullable(), summaryVideo: z.string().nullable() }).optional().meta({ description: 'Only with includeMaterials=true' });
const level = idName.extend({ position: z.number().int().nullable().optional(), image: z.string().nullable(), materials });
const progress = z.object({
  opened: z.number().int().meta({ description: 'Micro lessons opened, in percent (Rails first_progress)' }),
  completion: z.number().int().meta({ description: 'Exercises finished in the latest session (any result), in percent' }),
  accuracy: z.number().int().meta({ description: 'Exercises right on the first attempt in the latest session, in percent' }),
  status: z.enum(['not_started', 'in_progress', 'completed']),
  activeSessionId: z.number().int().nullable().meta({ description: 'A session to resume (POST /lessons/{lessonId}/sessions continues it)' }),
  lastCompletedAt: z.string().nullable(),
});
const curriculumSchema = z.object({
  grade: level,
  selected: z
    .object({ subjectId: z.number().int().nullable(), masterId: z.number().int().nullable(), mainId: z.number().int().nullable(), unitId: z.number().int().nullable() })
    .nullable()
    .meta({ description: 'Where the current unit sits (open the curriculum there); null when it is not in this grade' }),
  subjects: z.array(
    level.extend({
      masters: z.array(
        level.extend({
          mains: z.array(
            level.extend({
              units: z.array(
                level.extend({
                  backgroundImage: z.string().nullable().meta({ description: 'Portrait picture (9:16) for behind the lesson list of this unit; null: keep the normal background' }),
                  lessons: z.array(
                    level.extend({
                      microLessonCount: z.number().int(),
                      playable: z.boolean().meta({ description: 'Has exercises: can be started' }),
                      progress,
                    }),
                  ),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
});

/**
 * The curriculum tree, for navigating from grade to unit and for the Materials section. Starting a
 * lesson: POST /lessons/{lessonId}/sessions (App - Lesson).
 */
@AppApiController('curriculum', APP_TAGS.curriculum)
@AppAuth()
@GuestAccess()
export class CurriculumController {
  constructor(
    private readonly curriculum: CurriculumService,
    private readonly searches: CurriculumSearchService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'The curriculum of a grade',
    description:
      'Grade > subjects > masters > mains > units > lessons, each level in position order (subjects by name), with an image (a unit also with an optional `backgroundImage`), and with ' +
      '`includeMaterials=true` its cheatsheet, summary PDF and summary video (Materials section). Each lesson has its progress and whether it can ' +
      'be played. `selected` points at the current unit (GET /me/unit). Default grade: the student\'s; another grade must be of the same country.',
  })
  @ApiQuery({ name: 'gradeId', required: false, type: 'integer', description: 'Any grade of the student\'s country. Default: the grade of the selected unit (PUT /me/unit), else the account grade' })
  @ApiQuery({ name: 'includeMaterials', required: false, enum: ['true', 'false'], description: 'Add each level\'s materials (default false)' })
  @ApiData(200, 'The curriculum', curriculumSchema)
  @ApiErrors([[404, 'NOT_FOUND', 'No grade on the profile, or the grade is not in the student\'s country']])
  async get(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const q = parseOrThrow(querySchema, query);
    return { data: await this.curriculum.get(me.accountId, q.gradeId, q.includeMaterials) };
  }

  @Get('search')
  @ApiOperation({
    summary: 'Search the curriculum, from grade to lesson',
    description:
      'Every grade, subject, master, main, unit and lesson of the student\'s country whose name has all the words of `q` (capital letters, accents and ' +
      `word order do not matter). Without \`type\`: the ${RESULTS_PER_LEVEL} best matches of each level and its total. With \`type\`: that level only, in pages. Best ` +
      'match first, then the grade the student is on (as `GET /curriculum` opens), then the curriculum\'s order. Nothing found: `groups` is empty. ' +
      'Micro lessons are not searched.',
  })
  @ApiQuery({ name: 'q', description: '1 to 100 characters', example: 'mat' })
  @ApiQuery({ name: 'type', required: false, enum: SEARCH_LEVELS, description: 'Only this level ("see all")' })
  @ApiQuery({ name: 'page', required: false, type: 'integer', description: 'With `type`: from 1 (default)' })
  @ApiQuery({ name: 'perPage', required: false, type: 'integer', description: 'With `type`: 1 to 50, default 10' })
  @ApiData(200, 'What was found', curriculumSearchSchema, curriculumSearchExample)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No country on the profile'],
    [422, 'VALIDATION_FAILED', '`q` empty or too long, an unknown `type`, a wrong page'],
  ])
  async search(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.searches.search(me.accountId, parseOrThrow(curriculumSearchQuery, query)) };
  }
}
