import { Body, HttpCode, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, APP_TAGS } from '../common/app-api.decorators';
import { Client, ClientInfo } from '../common/client-info';
import { PASSWORD_RULES } from '../common/fields';
import { emailSentSchema, sessionSchema } from '../common/schemas';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import {
  completeGoogleSignupSchema,
  completeSignupResponse,
  completeSignupSchema,
  resendVerificationSchema,
  startSignupResponse,
  startSignupSchema,
  verifyEmailSchema,
} from './signup.schemas';
import { SignupService } from './signup.service';

const NOT_CONFIGURED: [number, 'SERVICE_NOT_CONFIGURED', string] = [503, 'SERVICE_NOT_CONFIGURED', 'APP_JWT_SECRET or APP_WEB_URL is not set on the server'];
const NO_DB_CHANGE: [number, 'NEEDS_DB_CHANGE', string] = [503, 'NEEDS_DB_CHANGE', 'Database change 006 is not applied'];

/**
 * Sign-up in two screens, then email verification:
 * `start` (email + password) → `complete` (profile) → email → `verify-email` (signed in).
 * No account exists until `complete`, and it can't sign in until the email is verified.
 */
@AppApiController('signup', APP_TAGS.signup)
export class SignupController {
  constructor(private readonly signup: SignupService) {}

  @Post('start')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Sign-up screen 1: check email and password',
    description:
      'Validates the email and password and returns a `signupToken` for screen 2. No account is created yet and the app must ' +
      `not keep the password. Password rules: ${PASSWORD_RULES} An email waiting for verification can sign up again (the new ` +
      'details replace the pending ones). Limited to 20 per hour per IP.',
  })
  @ApiJsonBody(startSignupSchema)
  @ApiData(200, 'Email and password are fine', startSignupResponse)
  @ApiErrors([[409, 'EMAIL_ALREADY_REGISTERED', 'A verified account already uses this email (sign in or reset the password)'], NOT_CONFIGURED], { rateLimit: true })
  async start(@Body(new ZodPipe(startSignupSchema)) body: z.output<typeof startSignupSchema>, @Client() client: ClientInfo) {
    return { data: await this.signup.start(body, client) };
  }

  @Post('complete')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Sign-up screen 2: create the account and send the verification email',
    description:
      'Creates the account (not verified) with its profile and emails a verification link (valid 24 hours). The user can\'t ' +
      'sign in until they open it. Required: `signupToken`, `userName`, `countryId`, `gradeId`. The role is Student (Teacher is ' +
      'not open yet). Send the optional `platform` header (web, android, ios) as before.',
  })
  @ApiJsonBody(completeSignupSchema)
  @ApiData(201, 'Account created; verification email sent (see verificationEmailSent)', completeSignupResponse)
  @ApiErrors(
    [
      [400, 'SIGNUP_TOKEN_INVALID', 'The sign-up token is invalid or older than 30 minutes: go back to screen 1'],
      [409, 'EMAIL_ALREADY_REGISTERED', 'The email was verified meanwhile'],
      [409, 'USER_NAME_TAKEN', 'The user name is taken; the message suggests a free one'],
      [422, 'ROLE_NOT_AVAILABLE', 'A role that is not open for sign-up (Teacher)'],
      NOT_CONFIGURED,
      NO_DB_CHANGE,
    ],
    { rateLimit: true },
  )
  async complete(@Body(new ZodPipe(completeSignupSchema)) body: z.output<typeof completeSignupSchema>, @Client() client: ClientInfo) {
    return { data: await this.signup.complete(body, client) };
  }

  @Post('google/complete')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Google sign-up: save the profile and sign in',
    description:
      'After POST /auth/google answered `profile_required`: the same fields as POST /signup/complete, with that `signupToken`. ' +
      'Creates the account verified (no verification email), or finishes a sign-up that was waiting for email verification ' +
      '(its password is replaced: the user signs in with Google, or sets a password with "Forgot password"), or adds the profile ' +
      'to an account that has none. Links the Google account and answers the same session as login.',
  })
  @ApiJsonBody(completeGoogleSignupSchema)
  @ApiData(201, 'Account ready and signed in', sessionSchema)
  @ApiErrors(
    [
      [400, 'SIGNUP_TOKEN_INVALID', 'The sign-up token is invalid or older than 30 minutes: sign in with Google again'],
      [409, 'EMAIL_ALREADY_REGISTERED', 'The account was set up meanwhile: sign in'],
      [409, 'USER_NAME_TAKEN', 'The user name is taken; the message suggests a free one'],
      [422, 'ROLE_NOT_AVAILABLE', 'A role that is not open for sign-up (Teacher)'],
      [403, 'ACCOUNT_DISABLED', 'The account is suspended'],
      NOT_CONFIGURED,
      NO_DB_CHANGE,
    ],
    { rateLimit: true },
  )
  async completeGoogle(@Body(new ZodPipe(completeGoogleSignupSchema)) body: z.output<typeof completeGoogleSignupSchema>, @Client() client: ClientInfo) {
    return { data: await this.signup.completeGoogle(body, client) };
  }

  @Post('verify-email')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verify the email (the link in the email) and sign in',
    description:
      'The email links to the web app with `?token=`; the app sends that token here. The link works once, for 24 hours, and ' +
      'only the newest link works. On success the account is verified and the user is signed in (same answer as login): ' +
      'go to the home screen.',
  })
  @ApiJsonBody(verifyEmailSchema)
  @ApiData(200, 'Verified and signed in', sessionSchema)
  @ApiErrors(
    [
      [400, 'TOKEN_INVALID', 'Unknown link, or a newer email was sent (use the latest)'],
      [400, 'TOKEN_EXPIRED', 'Older than 24 hours: offer to send a new email'],
      [400, 'TOKEN_ALREADY_USED', 'The link was already used'],
      [409, 'EMAIL_ALREADY_VERIFIED', 'Already verified: go to sign-in'],
      [403, 'ACCOUNT_DISABLED', 'The account is suspended'],
      NOT_CONFIGURED,
      NO_DB_CHANGE,
    ],
    { rateLimit: true },
  )
  async verifyEmail(@Body(new ZodPipe(verifyEmailSchema)) body: z.output<typeof verifyEmailSchema>, @Client() client: ClientInfo) {
    return { data: await this.signup.verifyEmail(body, client) };
  }

  @Post('resend-verification')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Send the verification email again',
    description:
      'Sends a new link to an email that is waiting for verification; the previous link stops working. Always answers the ' +
      'same, whether or not the email has a pending sign-up. Limits: one email per minute and 5 per hour per address, ' +
      '20 per hour per IP (429 with `retryAfterSeconds`).',
  })
  @ApiJsonBody(resendVerificationSchema)
  @ApiData(202, 'Accepted (an email is sent if the address is waiting for verification)', emailSentSchema)
  @ApiErrors([NOT_CONFIGURED, NO_DB_CHANGE], { rateLimit: true })
  async resend(@Body(new ZodPipe(resendVerificationSchema)) body: z.output<typeof resendVerificationSchema>, @Client() client: ClientInfo) {
    return { data: await this.signup.resendVerification(body, client) };
  }
}
