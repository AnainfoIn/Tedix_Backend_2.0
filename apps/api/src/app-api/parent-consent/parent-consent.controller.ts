import { Body, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { Client, ClientInfo } from '../common/client-info';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import {
  consentDecisionSchema,
  consentLinkSchema,
  consentRequestedSchema,
  consentRequestSchema,
  consentStatusSchema,
  consentTokenSchema,
} from './parent-consent.schemas';
import { ParentConsentService } from './parent-consent.service';

const NEEDS_022: [number, 'NEEDS_DB_CHANGE', string] = [503, 'NEEDS_DB_CHANGE', 'Database change 022 is not applied yet'];

/**
 * Parent consent for physical prizes. The student asks a parent (PUT /me/parent-consent); the parent gets an email whose
 * link opens the web page APP_PARENT_CONSENT_PATH (default /ParentConsent?token=), which calls POST /parent-consent/view
 * and then POST /parent-consent/decide (no sign-in: the link is the proof). Gifts are shipped only after `accepted`.
 */
@AppApiController('', APP_TAGS.parentConsent)
export class ParentConsentController {
  constructor(private readonly consent: ParentConsentService) {}

  @Get('me/parent-consent')
  @AppAuth()
  @ApiOperation({ summary: 'My parent consent', description: 'Whether a parent agreed to physical prizes being sent: `not_requested`, `pending`, `accepted` or `declined`.' })
  @ApiData(200, 'The consent', consentStatusSchema)
  @ApiErrors([NEEDS_022])
  async mine(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.consent.mine(me.accountId) };
  }

  @Put('me/parent-consent')
  @AppAuth()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Ask a parent to confirm',
    description:
      'The parent\'s email and phone (international form). They are saved on the profile and an email with a link (valid 14 days) goes to the parent; an earlier link stops working. ' +
      'Asked when the student wins a physical prize (`myResult.parentConsent` of a TIP competition). The same email already accepted: nothing is sent. Not for guests.',
  })
  @ApiJsonBody(consentRequestSchema)
  @ApiData(200, 'Asked (status pending), or already accepted', consentRequestedSchema)
  @ApiErrors([[422, 'VALIDATION_FAILED', 'Invalid email or phone, or the student\'s own email'], NEEDS_022], { rateLimit: true })
  async request(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(consentRequestSchema)) body: z.output<typeof consentRequestSchema>) {
    return { data: await this.consent.request(me.accountId, body) };
  }

  @Post('parent-consent/view')
  @HttpCode(200)
  @ApiOperation({
    summary: 'The parent\'s page: open the link',
    description: 'Call when the page opens (`?token=`): the child\'s first name, what is kept and why, and whether the parent can still answer. Does not answer. No sign-in.',
  })
  @ApiJsonBody(consentTokenSchema)
  @ApiData(200, 'The request', consentLinkSchema)
  @ApiErrors([[400, 'TOKEN_INVALID', 'Unknown, or replaced by a newer request'], NEEDS_022], { rateLimit: true })
  async view(@Body(new ZodPipe(consentTokenSchema)) body: z.output<typeof consentTokenSchema>, @Client() client: ClientInfo) {
    return { data: await this.consent.link(body.token, client) };
  }

  @Post('parent-consent/decide')
  @HttpCode(200)
  @ApiOperation({
    summary: 'The parent\'s page: accept or decline',
    description: '`decision`: accept or decline. Answers once (the same answer again is fine). Accepting lets Tedix send the child\'s physical prizes. No sign-in.',
  })
  @ApiJsonBody(consentDecisionSchema)
  @ApiData(200, 'Answered', consentLinkSchema)
  @ApiErrors(
    [
      [400, 'TOKEN_INVALID', 'Unknown, or replaced by a newer request'],
      [400, 'TOKEN_EXPIRED', 'Older than 14 days and not answered'],
      [409, 'PARENT_CONSENT_DECIDED', 'Already answered the other way'],
      NEEDS_022,
    ],
    { rateLimit: true },
  )
  async decide(@Body(new ZodPipe(consentDecisionSchema)) body: z.output<typeof consentDecisionSchema>, @Client() client: ClientInfo) {
    return { data: await this.consent.decide(body.token, body.decision, client) };
  }
}
