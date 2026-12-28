import { Body, HttpCode, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { shareResultSchema, shareSchema } from './sharing.schemas';
import { SharingService } from './sharing.service';

const EXAMPLE = { shareId: 120, type: 'RESULT', flow: 'weekly_challenge', sessionId: 4001, exerciseId: null, rewarded: true, alreadyRewarded: false, xpAwarded: 10, xpCredited: 10, replayed: false };

/** Sharing: an exercise image or a result screen, from any flow; XP once per item. */
@AppApiController('', APP_TAGS.sharesAndFeedback)
@AppAuth()
export class SharingController {
  constructor(private readonly sharing: SharingService) {}

  @Post('shares')
  @HttpCode(200)
  @GuestAccess()
  @ApiOperation({
    summary: 'Share an exercise image or a result',
    description:
      'Call it when the student has shared (the app opens the share sheet itself; nothing is uploaded). Two events, the same for every flow (Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic Arena, Special Arena): ' +
      '`EXERCISE_IMAGE` (an exercise of the session, `exerciseId`) and `RESULT` (the result screen, once the session is finished). ' +
      'XP: the Rails event of the flow (10): once per student for the same exercise in the same flow, and once for the result of the same activity (the lesson, the unit of a Puzzle Mix or Training Arena, the weekly challenge, the campaign), however many sessions; sharing it again is saved without XP (`alreadyRewarded`). ' +
      'No daily cap. A retry with the same `requestId` answers the first answer (`replayed`), never twice the XP; the same `requestId` for another share: REQUEST_ID_REUSED.',
  })
  @ApiJsonBody(shareSchema)
  @ApiData(200, 'Saved (rewarded or not)', shareResultSchema, EXAMPLE)
  @ApiErrors([
    [404, 'NOT_FOUND', 'No such session of this flow for the student, or the exercise is not in it'],
    [409, 'SESSION_NOT_COMPLETED', 'RESULT: the session is not finished yet'],
    [409, 'REQUEST_ID_REUSED', 'This requestId was already used for another share'],
    [503, 'NEEDS_DB_CHANGE', 'Database change 021 is not applied yet'],
  ])
  async share(@Body(new ZodPipe(shareSchema)) body: z.output<typeof shareSchema>, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.sharing.share(me.accountId, body) };
  }
}
