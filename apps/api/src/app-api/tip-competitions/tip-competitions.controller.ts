import { Body, Get, HttpCode, Param, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { UploadedFile as StoredFile } from '../../storage/storage.service';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ErrorCode } from '../common/app-error';
import { GuestAccess } from '../common/guest-access';
import { ApiData, ApiErrors, ApiJsonBody, parseOrThrow, ZodPipe } from '../common/validation';
import { DESCRIPTION_MAX, MAX_VIDEO_BYTES } from './tip-competitions.rules';
import {
  claimSchema,
  competitionParam,
  detailSchema,
  listQuery,
  listSchema,
  myResultSchema,
  myVotesSchema,
  pageQuery,
  replaceSchema,
  resultsSchema,
  submissionsSchema,
  submitSchema,
  votesSchema,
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
 * Voting competitions (every new one, db change 022): the entry can be replaced while submissions are open (3 uploads in
 * all); after submissions, during the voting window, every registered user votes for 3 entries (PUT .../votes, changeable
 * until voting ends); then the admin gives the prizes and finalizes: results by votes (equal votes: the earlier entry).
 * A gift is shipped after a parent's consent (PUT /me/parent-consent).
 *
 * Flow: GET /tip-competitions → GET /tip-competitions/{id} (content, my entry, my votes, my result) →
 * POST /tip-competitions/{id}/submission (multipart; PUT to replace) → GET /tip-competitions/{id}/submissions (the others'
 * entries) → PUT /tip-competitions/{id}/votes → after finalize: GET /tip-competitions/{id}/results, POST .../reward/open,
 * a gift: POST /tip-competitions/{id}/reward/claim. Guests can read the list and a competition; the rest needs an account.
 */
@AppApiController('tip-competitions', APP_TAGS.tipCompetitions)
@AppAuth()
export class TipCompetitionsController {
  constructor(private readonly tips: TipCompetitionsService) {}

  @Get()
  @GuestAccess()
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
  @GuestAccess()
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
      'Multipart form: `file` (an image or a video) and `description`. One entry per student and competition, only while it is live. ' +
      'Old competitions: it cannot be changed afterwards; voting competitions: PUT replaces it (3 uploads in all) and the profile must be complete (PROFILE_REQUIRED). ' +
      'The file is checked by type, size and content (a renamed file is refused). The window is checked when the entry is saved: if it ended, or an admin ended the competition, ' +
      'while the file was uploading, the entry is refused (TIP_COMPETITION_NOT_OPEN) and nothing is kept. Answers the competition with `mySubmission`.',
  })
  @ApiData(201, 'Sent: the competition with mySubmission', detailSchema)
  @ApiErrors([
    NOT_FOUND,
    [409, 'TIP_COMPETITION_NOT_OPEN', 'Not open for entries: `errors.reason` not_started, ended or closed (an admin ended it)'],
    [409, 'ALREADY_SUBMITTED', 'The user already sent an entry (from this or another device)'],
    [403, 'PROFILE_REQUIRED', 'Voting competitions: first name, last name, city or school missing (`errors.missing`)'],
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

  @Put(':competitionId/submission')
  @ID
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_VIDEO_BYTES, files: 1, fields: 5 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    required: true,
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'The new image (JPEG or PNG, up to 5 MB) or video (MP4, MOV or WebM, up to 50 MB)' },
        description: { type: 'string', minLength: 1, maxLength: DESCRIPTION_MAX, description: 'Leave out to keep the current one' },
      },
    },
  })
  @ApiOperation({
    summary: 'Replace my entry',
    description:
      'Voting competitions only: a new file (and description) for the user\'s entry, while submissions are open, at most 3 uploads in all (`mySubmission.uploadsLeft`), never once it has a vote. ' +
      'The first upload\'s time stays (the tie-break of the ranking). Answers the competition with `mySubmission`.',
  })
  @ApiData(200, 'Replaced', detailSchema)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such competition shown to students, or the user has no entry yet'],
    [409, 'SUBMISSION_LOCKED', '`errors.reason`: old_competition (cannot be replaced), not_open (submissions ended), no_uploads_left, has_votes'],
    [409, 'TIP_COMPETITION_NOT_OPEN', 'Not started yet'],
    [413, 'INVALID_REQUEST', 'The file is larger than 50 MB'],
    [503, 'SERVICE_NOT_CONFIGURED', 'File storage is not configured on the server'],
  ])
  async replace(
    @Param() params: Record<string, string>,
    @Body() body: Record<string, unknown>,
    @UploadedFile() file: StoredFile | undefined,
    @CurrentPrincipal() me: AppPrincipal,
  ) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    const input = parseOrThrow(replaceSchema, body);
    await this.tips.replace(me.accountId, BigInt(competitionId), input, file);
    return { data: await this.tips.detail(me.accountId, BigInt(competitionId)) };
  }

  @Put(':competitionId/votes')
  @ID
  @HttpCode(200)
  @ApiOperation({
    summary: 'Vote (or change my votes)',
    description:
      'Voting competitions, while voting is open: exactly 3 other entries (`myVotes.required`: every other entry when there are fewer). ' +
      'Replaces the user\'s earlier votes, so they can be changed until voting ends; the same set again changes nothing. Any registered user can vote (no entry needed). ' +
      'Votes are counted only in the results.',
  })
  @ApiJsonBody(votesSchema)
  @ApiData(200, 'Saved: the user\'s votes', myVotesSchema)
  @ApiErrors([
    NOT_FOUND,
    [409, 'VOTING_NOT_OPEN', 'Not a voting competition, voting has not started, or it has ended'],
    [422, 'VALIDATION_FAILED', 'Not exactly 3 (or every other entry), the same entry twice, the user\'s own entry or one of another competition (`errors.submissionIds`)'],
  ])
  async vote(@Param() params: Record<string, string>, @Body(new ZodPipe(votesSchema)) body: z.output<typeof votesSchema>, @CurrentPrincipal() me: AppPrincipal) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    return { data: await this.tips.vote(me.accountId, BigInt(competitionId), body) };
  }

  @Get(':competitionId/submissions')
  @ID
  @ApiOperation({
    summary: 'The other students\' entries',
    description:
      'Without the user\'s own. Shown once the user has sent an entry, or once submissions are over (so ideas are not copied while it is live): otherwise TIP_ENTRIES_HIDDEN. ' +
      'Old competitions: newest first. Voting competitions: an order of its own for each user (the same each time), with `votedByMe`; open to every user from voting on. ' +
      'The author is included for the app to use if needed (the voting screen does not show names). Paged (`page`, `perPage` up to 50).',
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
      'Voting competitions also have `ranking`: the entries by votes (equal votes: the earlier entry first), with their votes and prize. ' +
      'Before that (`final` false) nothing is ranked publicly: the admin may still change the order.',
  })
  @ApiData(200, 'The results', resultsSchema)
  @ApiErrors([NOT_FOUND])
  async results(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    return { data: await this.tips.results(me.accountId, BigInt(competitionId)) };
  }

  @Post(':competitionId/reward/open')
  @ID
  @HttpCode(200)
  @ApiOperation({
    summary: 'Open my prize',
    description: 'Once the results are final: marks the user\'s prize as opened (the prize chest of the app; `myResult.opened`). XP was already credited at finalize. Answers the user\'s result.',
  })
  @ApiData(200, 'Opened', myResultSchema)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such competition, or the user has no reward in it'],
    [409, 'REWARD_NOT_CLAIMABLE', 'Results not final yet'],
  ])
  async open(@Param() params: Record<string, string>, @CurrentPrincipal() me: AppPrincipal) {
    const { competitionId } = parseOrThrow(competitionParam, params);
    return { data: await this.tips.open(me.accountId, BigInt(competitionId)) };
  }

  @Post(':competitionId/reward/claim')
  @ID
  @HttpCode(200)
  @ApiOperation({
    summary: 'Claim my gift (delivery address)',
    description:
      'For a gift reward, once the results are final: the delivery details. The reward becomes `claimed`; an admin then ships it (`shipped`, with a tracking number) and marks it `delivered`. ' +
      'Shipping waits for a parent\'s consent (`parentConsent`: ask with PUT /me/parent-consent); the claim can come first. ' +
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
