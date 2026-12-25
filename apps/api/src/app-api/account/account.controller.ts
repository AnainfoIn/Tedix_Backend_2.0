import { Body, Delete, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { Client, ClientInfo } from '../common/client-info';
import { PASSWORD_RULES } from '../common/fields';
import { sessionSchema } from '../common/schemas';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { meSchema } from '../profile/profile.schemas';
import { AccountDeletionService } from './account-deletion.service';
import {
  changePasswordSchema,
  deleteAccountSchema,
  deletedResponse,
  emailChangedResponse,
  emailChangeLinkInfo,
  emailChangeResponse,
  emailChangeSchema,
  linkTokenSchema,
  updateProfileSchema,
} from './account.schemas';
import { EmailChangeService } from './email-change.service';
import { PasswordChangeService } from './password-change.service';
import { ProfileUpdateService } from './profile-update.service';

const NEEDS_015: [number, 'NEEDS_DB_CHANGE', string] = [503, 'NEEDS_DB_CHANGE', 'Database change 015 is not applied'];

/**
 * Edit account (Profile > Settings): the profile form, the login email, the password and deleting the account.
 * The profile itself is read with GET /api/v1/me (App - Profile), which also shows a pending email change.
 */
@AppApiController('me', APP_TAGS.account)
@AppAuth()
export class AccountController {
  constructor(
    private readonly profiles: ProfileUpdateService,
    private readonly emailChange: EmailChangeService,
    private readonly passwords: PasswordChangeService,
    private readonly deletion: AccountDeletionService,
  ) {}

  @Patch()
  @ApiOperation({
    summary: 'Save the profile (Edit account and Settings)',
    description:
      'Send the fields of the form (all optional): a missing field stays as it is, `null` or "" clears an optional one. Only fields whose ' +
      'value changed are checked, so saving the form unchanged never fails on older data. The rules are those of sign-up. ' +
      'Country, grade, city and school must fit together; a new country needs a grade of that country, and a city or school ' +
      'that no longer fits is cleared. A new parent phone or email resets the parent confirmation. The login email is not ' +
      'changed here (POST /me/email-change). Returns the same profile as GET /me, and `changed`: the fields that changed. ' +
      'Limit: 30 saves per 15 minutes.',
  })
  @ApiJsonBody(updateProfileSchema)
  @ApiData(200, 'Saved', z.object({ profile: meSchema, changed: z.array(z.string()) }))
  @ApiErrors(
    [
      [404, 'NOT_FOUND', 'The account has no profile yet (finish the sign-up profile first)'],
      [409, 'USER_NAME_TAKEN', 'The user name is taken; the message suggests a free one'],
    ],
    { rateLimit: true },
  )
  async update(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(updateProfileSchema)) body: z.output<typeof updateProfileSchema>) {
    return { data: await this.profiles.update(me.accountId, body) };
  }

  @Post('email-change')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Change the login email: send a confirmation link to the new address',
    description:
      'Needs the current password. The link (24 hours, single use) goes to the NEW address; the account keeps its current email until ' +
      'it is opened, and GET /me shows `pendingEmailChange`. Asking again sends a new link (the older one stops working). Opening the ' +
      'link (POST /auth/email-change/confirm) switches the email and signs out every device. Accounts created with Google that never ' +
      'set a password get 403 PASSWORD_NOT_SET: set one with "Forgot password" first. Limits: one link per minute and 3 per hour; ' +
      '5 wrong passwords per 15 minutes.',
  })
  @ApiJsonBody(emailChangeSchema)
  @ApiData(202, 'Link sent to the new address', emailChangeResponse)
  @ApiErrors(
    [
      [403, 'PASSWORD_NOT_SET', 'Created with Google and no password yet: use "Forgot password" first'],
      [409, 'EMAIL_IN_USE', 'Another account (or an admin) uses this address'],
      [422, 'WRONG_PASSWORD', 'The current password is incorrect (`errors.currentPassword`)'],
      [422, 'SAME_EMAIL', 'The new address is the current one'],
      NEEDS_015,
      [503, 'SERVICE_NOT_CONFIGURED', 'APP_WEB_URL (email links) is not set on the server'],
    ],
    { rateLimit: true },
  )
  async requestEmailChange(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(emailChangeSchema)) body: z.output<typeof emailChangeSchema>, @Client() client: ClientInfo) {
    return { data: await this.emailChange.request(me.accountId, body, client) };
  }

  @Delete('email-change')
  @ApiOperation({ summary: 'Cancel the pending email change', description: 'Its link stops working; the email stays the current one.' })
  @ApiData(200, 'Cancelled', z.object({ cancelled: z.literal(true) }))
  @ApiErrors([[404, 'EMAIL_CHANGE_NOT_PENDING', 'Nothing to cancel'], NEEDS_015], { validation: false })
  async cancelEmailChange(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.emailChange.cancel(me.accountId) };
  }

  @Post('password')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Change the password',
    description:
      `The current password, then the new one twice. ${PASSWORD_RULES} Every session ends (other devices sign in again) and this ` +
      'device gets NEW tokens in the answer (the same as login): store them. Earlier reset, verification and email change links stop ' +
      'working and the account email is told. Accounts created with Google that never set a password use "Forgot password". ' +
      'Limit: 5 wrong passwords per 15 minutes.',
  })
  @ApiJsonBody(changePasswordSchema)
  @ApiData(200, 'Changed: the new session', sessionSchema)
  @ApiErrors(
    [
      [403, 'PASSWORD_NOT_SET', 'Created with Google and no password yet: use "Forgot password"'],
      [409, 'SESSION_REVOKED', 'The password was changed on another device meanwhile: sign in again'],
      [422, 'WRONG_PASSWORD', 'The current password is incorrect (`errors.currentPassword`)'],
      [422, 'SAME_PASSWORD', 'The new password is the current one'],
    ],
    { rateLimit: true },
  )
  async changePassword(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(changePasswordSchema)) body: z.output<typeof changePasswordSchema>, @Client() client: ClientInfo) {
    return { data: await this.passwords.change(me, body, client) };
  }

  @Post('delete')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Delete the account',
    description:
      'Confirm with the password, or with `googleIdToken` (a fresh "Sign in with Google" with the linked Google account; required for ' +
      'accounts created with Google that never set a password). The account is anonymised for good: email, password, names, phones, ' +
      'parent and teacher emails, city, school, delivery addresses, saved cards and the Google link are removed, every session ends ' +
      'and it can never sign in again; the email can sign up again. XP, results and leaderboards stay without a name ("deleted_<id>"). ' +
      'Refused while a subscription renews (turn renewal off first) or a claimed physical prize is not delivered yet.',
  })
  @ApiJsonBody(deleteAccountSchema)
  @ApiData(200, 'Deleted: sign the user out locally', deletedResponse)
  @ApiErrors(
    [
      [401, 'GOOGLE_TOKEN_INVALID', 'The Google sign-in could not be checked'],
      [403, 'PASSWORD_NOT_SET', 'Created with Google: confirm with Google instead of a password'],
      [403, 'GOOGLE_ACCOUNT_MISMATCH', 'Not the Google account linked to this account'],
      [409, 'SUBSCRIPTION_ACTIVE', 'A subscription still renews (turn renewal off first), or a payment page is open'],
      [409, 'PREMIUM_REMAINING', 'Renewal is off, but paid time is left until `errors.until`: tell the student, then send `endPremium: true`'],
      [502, 'STRIPE_UNAVAILABLE', 'The subscription could not be ended: nothing was deleted, try again'],
      [409, 'PRIZE_IN_DELIVERY', 'A claimed physical prize is not delivered yet'],
      [422, 'WRONG_PASSWORD', 'The password is incorrect (`errors.password`)'],
    ],
    { rateLimit: true },
  )
  async deleteAccount(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(deleteAccountSchema)) body: z.output<typeof deleteAccountSchema>) {
    return { data: await this.deletion.delete(me.accountId, body) };
  }
}

/** The page opened from the email change link (no sign-in needed: it may be opened on another device). */
@AppApiController('auth/email-change', APP_TAGS.account)
export class EmailChangeLinkController {
  constructor(private readonly emailChange: EmailChangeService) {}

  @Post('verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check an email change link', description: 'Call when the page opens (`?token=`), to show the new address or "link expired". Does not use the link.' })
  @ApiJsonBody(linkTokenSchema)
  @ApiData(200, 'The link can be used', emailChangeLinkInfo)
  @ApiErrors(
    [
      [400, 'TOKEN_INVALID', 'Unknown, replaced, cancelled, or the password changed since'],
      [400, 'TOKEN_EXPIRED', 'Older than 24 hours'],
      [400, 'TOKEN_ALREADY_USED', 'Already confirmed'],
      NEEDS_015,
    ],
    { rateLimit: true },
  )
  async verify(@Body(new ZodPipe(linkTokenSchema)) body: z.output<typeof linkTokenSchema>, @Client() client: ClientInfo) {
    return { data: await this.emailChange.check(body.token, client) };
  }

  @Post('confirm')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirm an email change (the link in the email)',
    description:
      'Switches the login email to the new address, ends every session (all devices sign in again with the new email) and tells the old ' +
      'address. Earlier links sent to the old address (password reset, verification) stop working.',
  })
  @ApiJsonBody(linkTokenSchema)
  @ApiData(200, 'Changed: show "sign in with your new email"', emailChangedResponse)
  @ApiErrors(
    [
      [400, 'TOKEN_INVALID', 'Unknown, replaced, cancelled, or the password changed since'],
      [400, 'TOKEN_EXPIRED', 'Older than 24 hours'],
      [400, 'TOKEN_ALREADY_USED', 'Already confirmed'],
      [409, 'EMAIL_IN_USE', 'Another account took this address meanwhile'],
      NEEDS_015,
    ],
    { rateLimit: true },
  )
  async confirm(@Body(new ZodPipe(linkTokenSchema)) body: z.output<typeof linkTokenSchema>, @Client() client: ClientInfo) {
    return { data: await this.emailChange.confirm(body.token, client) };
  }
}
