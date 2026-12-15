import { Body, Get, HttpCode, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { UploadedFile as StoredFile } from '../../storage/storage.service';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { DESCRIPTION_MAX, MAX_VIDEO_BYTES } from './tip-competitions.rules';
import {
  claimSchema,
  competitionParam,
  detailSchema,
  listQuery,
  listSchema,
  myResultSchema,
  pageQuery,
  resultsSchema,
  submissionsSchema,
  submitSchema,
} from './tip-competitions.schemas';
import { TipCompetitionsService } from './tip-competitions.service';

type E = [number, ErrorCode, string];
const NOT_FOUND: E = [404, 'NOT_FOUND', 'No such competition shown to students (a draft, not started yet, or unknown)'];
const ID = ApiParam({ name: 'competitionId', type: Number, example: 7 });

/**
 * TIP competitions: an admin publishes content (text, image or video) with a live window; while it is live each
 * student sends ONE entry (an image or a video with a description). When the window ends, or an admin ends it early,
 * submissions stop at once and the admin chooses the winners (a gift or XP each) and their order; once the admin
 * finalizes, the results are public, XP is credited and gifts can be claimed with an address.
 *
 * Flow: GET /tip-competitions → GET /tip-competitions/{id} (content, my entry, my result) →
 * POST /tip-competitions/{id}/submission (multipart) → GET /tip-competitions/{id}/submissions (the others' entries) →
 * after finalize: GET /tip-competitions/{id}/results; a gift: POST /tip-competitions/{id}/reward/claim.
 */
@AppApiController('tip-competitions', APP_TAGS.tipCompetitions)
@AppAuth()
export class TipCompetitionsController {
  constructor(private readonly tips: TipCompetitionsService) {}

  @Get()
  @ApiOperation({
    summary: 'TIP competitions',
    description:
      'The competitions shown to students: live ones (open for entries) and past ones (in review or with results). Drafts and ones that have not started are not shown. ' +
      '`state` and `remainingSeconds` come from the server clock. Paged (`page`, `perPage` up to 50).',
  })
  @ApiData(200, 'The list', listSchema)
  async list(@Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.tips.list(me.accountId, parseOrThrow(listQuery, query)) };
  }

  @Get(':competitionId')
  @ID
  @ApiOperation({
    summary: 'A TIP competition',
    description:
      'The content to show (HTML text, or a link to the image or video), the window, the user\'s entry (`mySubmission`) and, once results are final, the user\'s reward (`myResult`). ' +
      '`canSubmit`: live and not sent yet. `othersVisible`: the other entries can be listed.',
  })
  @ApiData(200, 'The competition', detailSchema)
  @ApiErrors([NOT_FOUND])
  async detail(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    return { data: await this.tips.detail(me.accountId, BigInt(competitionId)) };
  }

  @Post(':competitionId/submission')
  @ID
  @HttpCode(201)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_VIDEO_BYTES, files: 1, fields: 5 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    required: true,
    schema: {
      type: 'object',
      required: ['file', 'description'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'ONE image (JPEG or PNG, up to 5 MB) or video (MP4, MOV or WebM, up to 50 MB)' },
        description: { type: 'string', minLength: 1, maxLength: DESCRIPTION_MAX, description: `What the entry shows (1–${DESCRIPTION_MAX} characters)` },
      },
    },
  })
  @ApiOperation({
    summary: 'Send my entry',
    description:
      'Multipart form: `file` (an image or a video) and `description`. One entry per student and competition, only while it is live; it cannot be changed afterwards. ' +
      'The file is checked by type, size and content (a renamed file is refused). The window is checked when the entry is saved: if it ended, or an admin ended the competition, ' +
      'while the file was uploading, the entry is refused (TIP_COMPETITION_NOT_OPEN) and nothing is kept. Answers the competition with `mySubmission`.',
  })
  @ApiData(201, 'Sent: the competition with mySubmission', detailSchema)
  @ApiErrors([
    NOT_FOUND,
    [409, 'TIP_COMPETITION_NOT_OPEN', 'Not open for entries: `errors.reason` not_started, ended or closed (an admin ended it)'],
    [409, 'ALREADY_SUBMITTED', 'The user already sent an entry (from this or another device)'],
    [413, 'INVALID_REQUEST', 'The file is larger than 50 MB'],
    [503, 'SERVICE_NOT_CONFIGURED', 'File storage is not configured on the server'],
  ])
  async submit(
    @Param() params: Record<string, string>,
    @Body() body: Record<string, unknown>,
    @UploadedFile() file: StoredFile | undefined,
    @CurrentPrincipal() me: AppPrincipal,
  ) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    const input = parseOrThrow(submitSchema, body);
    await this.tips.submit(me.accountId, BigInt(competitionId), input, file);
    return { data: await this.tips.detail(me.accountId, BigInt(competitionId)) };
  }

  @Get(':competitionId/submissions')
  @ID
  @ApiOperation({
    summary: 'The other students\' entries',
    description:
      'Newest first, without the user\'s own. Shown once the user has sent an entry, or once submissions are over (so ideas are not copied while it is live): otherwise TIP_ENTRIES_HIDDEN. Paged (`page`, `perPage` up to 50).',
  })
  @ApiData(200, 'The entries', submissionsSchema)
  @ApiErrors([NOT_FOUND, [403, 'TIP_ENTRIES_HIDDEN', 'Live and the user has not sent an entry yet']])
  async others(@Param() params: Record<string, string>, @Query() query: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    return { data: await this.tips.others(me.accountId, BigInt(competitionId), parseOrThrow(pageQuery, query)) };
  }

  @Get(':competitionId/results')
  @ID
  @ApiOperation({
    summary: 'The results',
    description:
      'Once an admin finalized the rewards (`state` results, `final` true): the rewarded entries by rank with their prize, and the user\'s own result (`me`). ' +
      'Before that (`final` false) nothing is ranked publicly: the admin may still change the order.',
  })
  @ApiData(200, 'The results', resultsSchema)
  @ApiErrors([NOT_FOUND])
  async results(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    return { data: await this.tips.results(me.accountId, BigInt(competitionId)) };
  }

  @Post(':competitionId/reward/claim')
  @ID
  @HttpCode(200)
  @ApiOperation({
    summary: 'Claim my gift (delivery address)',
    description:
      'For a gift reward, once the results are final: the delivery details. The reward becomes `claimed`; an admin then ships it (`shipped`, with a tracking number) and marks it `delivered`. ' +
      'XP rewards need no claim (credited at finalize). Answers the user\'s result.',
  })
  @ApiJsonBody(claimSchema)
  @ApiData(200, 'Claimed', myResultSchema)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such competition, or the user has no reward in it'],
    [409, 'REWARD_NOT_CLAIMABLE', 'Results not final yet, an XP reward, or already claimed'],
  ])
  async claim(@Param() params: Record<string, string>, @Body(new ZodPipe(claimSchema)) body: z.output<typeof claimSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    return { data: await this.tips.claim(me.accountId, BigInt(competitionId), body) };
  }
}
