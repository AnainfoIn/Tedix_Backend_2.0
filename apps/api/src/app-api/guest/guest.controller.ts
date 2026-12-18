import { Body, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS, GuestAccess } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { Client, ClientInfo } from '../common/client-info';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { guestAhaResponse, guestDiscardResponse, guestDiscardSchema, guestStartResponse, guestStartSchema, guestStateSchema } from './guest.schemas';
import { GuestService } from './guest.service';

const NOT_READY: Array<[number, 'NEEDS_DB_CHANGE' | 'SERVICE_NOT_CONFIGURED', string]> = [
  [503, 'NEEDS_DB_CHANGE', 'Database change 019 (app_guest_accounts) is not applied'],
  [503, 'SERVICE_NOT_CONFIGURED', 'APP_JWT_SECRET is not set on the server'],
];
const GUEST_ONLY: [number, 'GUEST_ONLY', string] = [403, 'GUEST_ONLY', 'Not a guest (a registered account, or a guest that was registered or deleted)'];

/**
 * Guest Flow: Explore → the static AHA exercise → the landing screen, 3 minutes without an account (docs/APP_API.md
 * "Guest Flow"). Learning uses the normal routes with the guest's tokens (Lessons, Puzzle Mix, Training Arena, Weekly
 * Challenge; every other route answers 403 ACCOUNT_REQUIRED). Registering: POST /signup/complete or
 * /signup/google/complete with `guestToken` (the same account, progress kept). Logging in to an existing account: send
 * `guestToken` with the login (the guest is deleted, nothing is moved).
 */
@AppApiController('guest', APP_TAGS.guest)
export class GuestController {
  constructor(private readonly guests: GuestService) {}

  @Post('start')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Start (or reopen) the guest flow',
    description:
      'Call after the AHA exercise, ONLY when the app has no stored guest session. Returns this device\'s live guest (new tokens; ' +
      'its older tokens stop working) or a new guest with the default content: Romania, grade 9, Algebra, or the fallback in ' +
      '`content.match` when that content is missing. Store the tokens with isGuest: true. The 3 minutes start with POST ' +
      '/guest/timer/start (or the first learning action). A deleted, given-up or registered guest is never returned: after logout ' +
      'the device gets a new guest. Limit: 120 per hour per IP.',
  })
  @ApiJsonBody(guestStartSchema)
  @ApiData(200, 'The guest session', guestStartResponse)
  @ApiErrors([[503, 'GUEST_NOT_AVAILABLE', 'No lesson can be played at all yet'], ...NOT_READY], { rateLimit: true })
  async start(@Body(new ZodPipe(guestStartSchema)) body: z.output<typeof guestStartSchema>, @Client() client: ClientInfo) {
    return { data: await this.guests.start(body, client) };
  }

  @Post('aha-completed')
  @HttpCode(200)
  @AppAuth()
  @GuestAccess({ anytime: true })
  @ApiOperation({
    summary: 'The static AHA exercise was solved: 50 XP',
    description: 'The app checks the answer itself and sends this once it is right. 50 XP (event guest_aha_completed), once per guest: a repeat credits nothing (`alreadyCredited: true`). Kept when the guest registers.',
  })
  @ApiData(200, 'Credited (or already credited)', guestAhaResponse)
  @ApiErrors([GUEST_ONLY, NOT_READY[0]])
  async aha(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.guests.ahaCompleted(me.accountId) };
  }

  @Post('timer/start')
  @HttpCode(200)
  @AppAuth()
  @GuestAccess({ anytime: true })
  @ApiOperation({
    summary: 'Start the 3 minutes',
    description:
      'Send it when the landing screen has loaded the curriculum. The server sets the end once: repeats, refreshes, other tabs and ' +
      'the device clock never move it. The first learning action starts them too when this call never arrived.',
  })
  @ApiData(200, 'The guest state', guestStateSchema)
  @ApiErrors([GUEST_ONLY, NOT_READY[0]])
  async timer(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.guests.startTimer(me.accountId) };
  }

  @Get('me')
  @AppAuth()
  @GuestAccess({ anytime: true })
  @ApiOperation({
    summary: 'The guest state (when the app opens or comes back)',
    description:
      '`active`: continue (the open activity resumes with its start call). `ended`: show Create account / Log in (`graceSecondsLeft` ' +
      'to do it). A refresh that fails (401) means the guest was deleted: clear the stored guest session and go back to Welcome.',
  })
  @ApiData(200, 'The guest state', guestStateSchema)
  @ApiErrors([GUEST_ONLY, NOT_READY[0]])
  async me(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.guests.me(me.accountId) };
  }

  @Post('discard')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Start over: delete the guest now',
    description:
      'Deletes the guest of `guestToken` and all its data (its sessions end at once). Not needed after a login: send `guestToken` with ' +
      'the login instead. Unknown, registered or already deleted: `discarded: false`, nothing happens.',
  })
  @ApiJsonBody(guestDiscardSchema)
  @ApiData(200, 'Done', guestDiscardResponse)
  @ApiErrors([NOT_READY[0]], { rateLimit: true })
  async discard(@Body(new ZodPipe(guestDiscardSchema)) body: z.output<typeof guestDiscardSchema>, @Client() client: ClientInfo) {
    return { data: await this.guests.discard(body.guestToken, client) };
  }
}
