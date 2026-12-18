import { Body, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { Client, ClientInfo } from '../common/client-info';
import { PASSWORD_RULES } from '../common/fields';
import { emailSentSchema, messageSchema, sessionSchema, userSummarySchema } from '../common/schemas';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import {
  forgotPasswordSchema,
  googleLinkResponse,
  googleLinkSchema,
  googleSignInResponse,
  googleSignInSchema,
  loginSchema,
  refreshSchema,
  resetPasswordSchema,
  resetTokenInfoSchema,
  resetTokenSchema,
} from './auth.schemas';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google-auth.service';
import { PasswordResetService } from './password-reset.service';

const NOT_READY: Array<[number, 'SERVICE_NOT_CONFIGURED' | 'NEEDS_DB_CHANGE', string]> = [
  [503, 'SERVICE_NOT_CONFIGURED', 'APP_JWT_SECRET (or APP_WEB_URL for emails) is not set on the server'],
  [503, 'NEEDS_DB_CHANGE', 'Database change 006 is not applied'],
];

/**
 * Sign-in with email and password, sessions and forgotten passwords.
 *
 * Tokens: the access token (15 minutes) goes in `Authorization: Bearer ...`. When it expires (401
 * ACCESS_TOKEN_INVALID), call `refresh` with the refresh token: every call returns a NEW refresh token
 * and the old one stops working. With Remember Me the session lasts 30 days after its last use (90 days
 * at most); without it, 24 hours.
 */
@AppApiController('auth', APP_TAGS.auth)
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly reset: PasswordResetService,
    private readonly googleAuth: GoogleAuthService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Sign in with email and password',
    description:
      'Returns the access and refresh tokens and the user. `user.needsAvatarSetup` (no `favoriteColor` yet) means: show ' +
      'the avatar colour picker before home. Guest Flow: send `guestToken`; the guest is deleted after the sign-in (nothing moves to the account). Limits: 10 attempts per 15 minutes for an email from one IP, 50 per IP.',
  })
  @ApiJsonBody(loginSchema)
  @ApiData(200, 'Signed in', sessionSchema)
  @ApiErrors(
    [
      [401, 'INVALID_CREDENTIALS', 'Unknown email or wrong password (the same answer for both)'],
      [403, 'EMAIL_NOT_VERIFIED', 'Right password, but the email is not verified: offer "send the email again"'],
      [403, 'PASSWORD_LOGIN_NOT_AVAILABLE', 'The account was created with Google and has no password'],
      [403, 'ACCOUNT_DISABLED', 'The account is suspended or disabled'],
      ...NOT_READY,
    ],
    { rateLimit: true },
  )
  async login(@Body(new ZodPipe(loginSchema)) body: z.output<typeof loginSchema>, @Client() client: ClientInfo) {
    return { data: await this.auth.login(body, client) };
  }

  @Post('google')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Sign in (or sign up) with Google',
    description:
      'Send the Google ID token (`credential`) of the "Sign in with Google" button for the Web client ID. ' +
      '`status: signed_in`: the same session as login. `status: profile_required`: a new user, a sign-up still waiting for ' +
      'email verification, or an account without a profile: show the sign-up profile screen (prefilled from `prefill`) and send it ' +
      'to POST /signup/google/complete with `signupToken`. Nothing is created until then. An existing account is found by its ' +
      'linked Google account, then by the Google-verified email (linked only for Gmail and Google Workspace addresses). ' +
      'Guest Flow: send `guestToken`; see `loginExisting`. Limit: 30 per 15 minutes per IP.',
  })
  @ApiJsonBody(googleSignInSchema)
  @ApiData(200, 'Signed in, or the profile screen is next', googleSignInResponse)
  @ApiErrors(
    [
      [401, 'GOOGLE_TOKEN_INVALID', 'Invalid, expired or for another client ID: sign in with Google again'],
      [403, 'GOOGLE_EMAIL_NOT_VERIFIED', 'The Google account has no verified email'],
      [403, 'ACCOUNT_DISABLED', 'The account is suspended or disabled'],
      [409, 'ACCOUNT_ALREADY_EXISTS', 'Guest Flow (guestToken sent): this Google account already has a Tedix account. Nothing changed: offer "Log in", then send again with loginExisting: true'],
      [409, 'GOOGLE_LINK_NEEDS_PASSWORD', 'An account with this (non-Gmail) email exists: sign in with the password, then POST /auth/google/link'],
      [503, 'GOOGLE_UNAVAILABLE', 'Google could not be reached to check the token: try again'],
      [503, 'SERVICE_NOT_CONFIGURED', 'GOOGLE_CLIENT_ID or APP_JWT_SECRET is not set on the server'],
      NOT_READY[1],
    ],
    { rateLimit: true },
  )
  async google(@Body(new ZodPipe(googleSignInSchema)) body: z.output<typeof googleSignInSchema>, @Client() client: ClientInfo) {
    return { data: await this.googleAuth.signIn(body, client) };
  }

  @Post('google/link')
  @HttpCode(200)
  @AppAuth()
  @ApiOperation({
    summary: 'Link a Google account to the signed-in user',
    description: 'Send the Google ID token. Afterwards "Sign in with Google" signs in to this account. Linking the same Google account again is fine.',
  })
  @ApiJsonBody(googleLinkSchema)
  @ApiData(200, 'Linked', googleLinkResponse)
  @ApiErrors(
    [
      [401, 'GOOGLE_TOKEN_INVALID', 'Invalid, expired or for another client ID'],
      [403, 'GOOGLE_EMAIL_NOT_VERIFIED', 'The Google account has no verified email'],
      [409, 'GOOGLE_ACCOUNT_IN_USE', 'This Google account is linked to another Tedix account'],
      [503, 'GOOGLE_UNAVAILABLE', 'Google could not be reached: try again'],
      [503, 'SERVICE_NOT_CONFIGURED', 'GOOGLE_CLIENT_ID is not set on the server'],
    ],
    { rateLimit: true },
  )
  async linkGoogle(@CurrentPrincipal() principal: AppPrincipal, @Body(new ZodPipe(googleLinkSchema)) body: z.output<typeof googleLinkSchema>) {
    return { data: await this.googleAuth.link(principal, body) };
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({
    summary: 'New tokens from the refresh token',
    description:
      'Returns a new access token AND a new refresh token; store both and drop the old refresh token. Reusing an old ' +
      'refresh token more than 30 seconds after it was replaced ends the session (it may have been stolen). Two refreshes ' +
      'at the same moment (two tabs): the later one gets 409 REFRESH_TOKEN_ROTATED: read the newest token from storage and retry.',
  })
  @ApiJsonBody(refreshSchema)
  @ApiData(200, 'New tokens', sessionSchema)
  @ApiErrors(
    [
      [401, 'REFRESH_TOKEN_INVALID', 'Unknown, expired or logged-out refresh token: sign in again'],
      [401, 'REFRESH_TOKEN_REUSED', 'An already replaced refresh token was used again: the session was ended, sign in again'],
      [401, 'SESSION_REVOKED', 'The password changed or the account is no longer available: sign in again'],
      [409, 'REFRESH_TOKEN_ROTATED', 'Just replaced by a parallel refresh: use the newest refresh token'],
      ...NOT_READY,
    ],
    { rateLimit: true },
  )
  async refresh(@Body(new ZodPipe(refreshSchema)) body: z.output<typeof refreshSchema>, @Client() client: ClientInfo) {
    return { data: await this.auth.refresh(body.refreshToken, client) };
  }

  @Post('logout')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Sign out (this device)',
    description: 'Ends the session of this refresh token: its access tokens stop working at once. No token needed in the header. Always 204.',
  })
  @ApiJsonBody(refreshSchema)
  @ApiErrors([NOT_READY[1]])
  async logout(@Body(new ZodPipe(refreshSchema)) body: z.output<typeof refreshSchema>) {
    await this.auth.logout(body.refreshToken);
  }

  @Post('logout-all')
  @HttpCode(204)
  @AppAuth()
  @ApiOperation({ summary: 'Sign out on every device', description: 'Ends every session of the signed-in user, including this one.' })
  async logoutAll(@CurrentPrincipal() principal: AppPrincipal) {
    await this.auth.logoutAll(principal);
  }

  @Get('me')
  @AppAuth()
  @ApiOperation({ summary: 'The signed-in user', description: 'The same `user` object as login returns.' })
  @ApiData(200, 'The user', userSummarySchema)
  async me(@CurrentPrincipal() principal: AppPrincipal) {
    return { data: await this.auth.me(principal) };
  }

  @Post('password/forgot')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Forgot password: email a reset link (also "send it again")',
    description:
      'Emails a reset link (valid 30 minutes, single use) to a verified account; any earlier link stops working. Call it ' +
      'again from the check-your-email screen to resend. Always answers the same, whether or not the email has an ' +
      'account. Limits: one email per minute and 5 per hour per address, 20 per hour per IP.',
  })
  @ApiJsonBody(forgotPasswordSchema)
  @ApiData(202, 'Accepted (an email is sent if the address has a verified account)', emailSentSchema)
  @ApiErrors(NOT_READY, { rateLimit: true })
  async forgot(@Body(new ZodPipe(forgotPasswordSchema)) body: z.output<typeof forgotPasswordSchema>, @Client() client: ClientInfo) {
    return { data: await this.reset.request(body, client) };
  }

  @Post('password/reset/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Check a reset link',
    description: 'Call when the reset page opens (`?token=` of the link), to show "link expired" before the user types. Does not use the link up.',
  })
  @ApiJsonBody(resetTokenSchema)
  @ApiData(200, 'The link can be used', resetTokenInfoSchema)
  @ApiErrors(
    [
      [400, 'TOKEN_INVALID', 'Unknown link, a newer one was sent, or the password changed since'],
      [400, 'TOKEN_EXPIRED', 'Older than 30 minutes: offer "send a new link"'],
      [400, 'TOKEN_ALREADY_USED', 'The link was already used'],
      [403, 'ACCOUNT_DISABLED', 'The account is suspended'],
      ...NOT_READY,
    ],
    { rateLimit: true },
  )
  async checkReset(@Body(new ZodPipe(resetTokenSchema)) body: z.output<typeof resetTokenSchema>, @Client() client: ClientInfo) {
    return { data: await this.reset.check(body.token, client) };
  }

  @Post('password/reset')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Set a new password with the reset link',
    description: `${PASSWORD_RULES} Must differ from the current password. Ends every session; then go to the sign-in screen.`,
  })
  @ApiJsonBody(resetPasswordSchema)
  @ApiData(200, 'Password changed', messageSchema)
  @ApiErrors(
    [
      [400, 'TOKEN_INVALID', 'Unknown link, a newer one was sent, or the password changed since'],
      [400, 'TOKEN_EXPIRED', 'Older than 30 minutes'],
      [400, 'TOKEN_ALREADY_USED', 'The link was already used'],
      [422, 'SAME_PASSWORD', 'The new password is the current one'],
      [403, 'ACCOUNT_DISABLED', 'The account is suspended'],
      ...NOT_READY,
    ],
    { rateLimit: true },
  )
  async resetPassword(@Body(new ZodPipe(resetPasswordSchema)) body: z.output<typeof resetPasswordSchema>, @Client() client: ClientInfo) {
    return { data: await this.reset.reset(body, client) };
  }
}
