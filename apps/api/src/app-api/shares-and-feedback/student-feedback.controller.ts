import { Body, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import type { ErrorCode } from '../common/app-error';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { SHARE_FLOWS } from './sharing.rules';
import { REPORT_TARGETS } from './student-feedback.rules';
import {
  FeedbackRequest, feedbackSchema, RatingRequest, ratingSchema, ReportQuery, reportQuerySchema, ReportRequest, reportResultSchema, reportSchema, savedReportSchema, savedSchema,
} from './student-feedback.schemas';
import { StudentFeedbackService } from './student-feedback.service';

const FLOWS_TEXT = 'Every flow: Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic Arena, Special Arena. ';
const ONCE_PER_ACTIVITY =
  'XP: 10 once per activity (the lesson, the unit of a Puzzle Mix or Training Arena, the weekly challenge, the campaign), however many sessions; never multiplied by a Shield.';
const ACCOUNT_REQUIRED: [number, ErrorCode, string] = [403, 'ACCOUNT_REQUIRED', 'A guest: show Create account / Log in'];
const NOT_READY: [number, ErrorCode, string] = [503, 'NEEDS_DB_CHANGE', 'Database change 037 is not applied yet'];
const NO_SESSION: [number, ErrorCode, string] = [404, 'NOT_FOUND', 'No such session of this flow for the student'];
const NOT_FINISHED: [number, ErrorCode, string] = [409, 'SESSION_NOT_COMPLETED', 'The session is not finished yet'];
const SAVED = { id: 41, created: true, xpAwarded: 10, alreadyRewarded: false };

/** Flag, 5-star rating and feedback text, from any flow. Accounts only: a guest gets ACCOUNT_REQUIRED. */
@AppApiController('', APP_TAGS.sharesAndFeedback)
@AppAuth()
export class StudentFeedbackController {
  constructor(private readonly feedbackService: StudentFeedbackService) {}

  @Get('reports')
  @ApiOperation({
    summary: 'The saved report of an item',
    description: 'What the student already reported about this exercise or summary, from any session or flow, to show it when Flag is opened again; `data` is null when it was not reported.',
  })
  @ApiQuery({ name: 'flow', enum: SHARE_FLOWS })
  @ApiQuery({ name: 'sessionId', type: Number })
  @ApiQuery({ name: 'target', enum: REPORT_TARGETS })
  @ApiQuery({ name: 'exerciseId', type: Number, required: false, description: 'EXERCISE only (required there)' })
  @ApiQuery({ name: 'microLessonId', type: Number, required: false, description: 'MICRO_LESSON_SUMMARY only (required there)' })
  @ApiData(200, 'The saved choice, or null', savedReportSchema, { id: 41, reasons: ['HINT_UNCLEAR', 'OTHER'], otherText: 'The drawing does not match the question' })
  @ApiErrors([ACCOUNT_REQUIRED, [404, 'NOT_FOUND', 'No such session of this flow for the student, or the item is not in it'], NOT_READY])
  async report(@Query(new ZodPipe(reportQuerySchema)) query: ReportQuery, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.feedbackService.getReport(me.accountId, query) };
  }

  @Post('reports')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Report an exercise or a summary',
    description:
      FLOWS_TEXT +
      'One report per student and item (an exercise, the summary of a micro lesson, the final summary of a lesson): sending it again, from any session or flow, updates it. Send the full choice each time, the earlier reasons included (GET /reports). ' +
      'When to show the button is up to the app; whether the answer was right is not asked and not stored. ' +
      'XP: 10 for the first report of an item, for at most 5 different items a day (India time); an update never earns XP. Never multiplied by a Shield.',
  })
  @ApiJsonBody(reportSchema)
  @ApiData(200, 'Saved', reportResultSchema, { ...SAVED, dailyLimitReached: false })
  @ApiErrors([ACCOUNT_REQUIRED, [404, 'NOT_FOUND', 'No such session of this flow for the student, or the item is not in it'], NOT_READY])
  async saveReport(@Body(new ZodPipe(reportSchema)) body: ReportRequest, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.feedbackService.report(me.accountId, body) };
  }

  @Post('ratings')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rate an activity (1 to 5 stars)', description: FLOWS_TEXT + 'From the result screen, once the session is finished. One rating per session: sending it again changes the stars. ' + ONCE_PER_ACTIVITY })
  @ApiJsonBody(ratingSchema)
  @ApiData(200, 'Saved', savedSchema, SAVED)
  @ApiErrors([ACCOUNT_REQUIRED, NO_SESSION, NOT_FINISHED, NOT_READY])
  async rate(@Body(new ZodPipe(ratingSchema)) body: RatingRequest, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.feedbackService.rate(me.accountId, body) };
  }

  @Post('feedback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send feedback about an activity', description: FLOWS_TEXT + 'From the result screen, once the session is finished. One text per session: sending it again replaces it. ' + ONCE_PER_ACTIVITY })
  @ApiJsonBody(feedbackSchema)
  @ApiData(200, 'Saved', savedSchema, SAVED)
  @ApiErrors([ACCOUNT_REQUIRED, NO_SESSION, NOT_FINISHED, NOT_READY])
  async feedback(@Body(new ZodPipe(feedbackSchema)) body: FeedbackRequest, @CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.feedbackService.feedback(me.accountId, body) };
  }
}
