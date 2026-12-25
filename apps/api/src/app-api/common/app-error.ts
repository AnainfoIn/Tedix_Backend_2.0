import { HttpException } from '@nestjs/common';

/**
 * Machine-readable error codes of the app API. The app decides what to show from `code`;
 * `message` is a readable English sentence and `errors` lists field problems (validation).
 */
export const ERROR_CODES = {
  VALIDATION_FAILED: 'Some fields are missing or invalid (see errors)',
  INVALID_REQUEST: 'The request is malformed',
  NOT_FOUND: 'Not found',
  CHECKOUT_NOT_AVAILABLE: 'Buying Premium is not available right now',
  PLAN_NOT_AVAILABLE: 'This plan is not available',
  SUBSCRIPTION_EXISTS: 'This account already has a subscription',
  CHECKOUT_PROCESSING: 'A payment is already being processed',
  ALREADY_PREMIUM: 'This account already has Premium',
  STRIPE_UNAVAILABLE: 'The payment service did not answer: try again',
  PAYMENT_DISPUTED: 'The bank is deciding about an earlier payment of this account',
  PRICE_ANSWER_NEEDED: 'This subscription only renews at the new price: accept it first',
  PRICE_CHANGE_CLOSED: 'This price change can no longer be answered',
  PRICE_CHANGE_DIFFERENT: 'The price is not the one that was shown: read the subscription again',
  PREVIOUS_APP_SUBSCRIPTION: 'This subscription is from the previous app and cannot be changed here: contact Tedix',
  NO_SUBSCRIPTION: 'This account has no open subscription',
  RESUME_NOT_POSSIBLE: 'Renewal cannot be switched on again for this subscription',
  PREMIUM_REMAINING: 'Paid Premium time is left: confirm that it ends with the account',
  STRIPE_NOT_CONFIGURED: 'Stripe messages are not set up on this server',
  STRIPE_SIGNATURE_INVALID: 'The message is not signed by Stripe',
  STRIPE_EVENT_INVALID: 'The message is not a Stripe event',
  STRIPE_WRONG_MODE: 'The message is of the other Stripe mode (Test / Live)',
  RATE_LIMITED: 'Too many attempts: wait and try again',
  UNAUTHORIZED: 'Sign in first',
  ACCESS_TOKEN_INVALID: 'The access token is missing, invalid or expired: refresh it or sign in again',
  SESSION_REVOKED: 'This session has ended: sign in again',
  INVALID_CREDENTIALS: 'Email or password is incorrect',
  EMAIL_NOT_VERIFIED: 'The email address is not verified yet',
  PASSWORD_LOGIN_NOT_AVAILABLE: 'This account signs in with Google',
  GOOGLE_TOKEN_INVALID: 'The Google sign-in could not be checked (invalid, expired or for another app)',
  GOOGLE_EMAIL_NOT_VERIFIED: 'The Google account has no verified email address',
  GOOGLE_UNAVAILABLE: 'Google could not be reached to check the sign-in',
  GOOGLE_LINK_NEEDS_PASSWORD: 'An account with this email exists: sign in with the password first, then link Google',
  GOOGLE_ACCOUNT_IN_USE: 'This Google account is already linked to another Tedix account',
  ACCOUNT_DISABLED: 'This account is suspended or disabled',
  EMAIL_ALREADY_REGISTERED: 'This email is already registered',
  EMAIL_ALREADY_VERIFIED: 'This email is already verified',
  USER_NAME_TAKEN: 'This user name is taken',
  ROLE_NOT_AVAILABLE: 'This role is not available for sign-up',
  SIGNUP_TOKEN_INVALID: 'The sign-up session is invalid or expired',
  TOKEN_INVALID: 'The link or token is invalid',
  TOKEN_EXPIRED: 'The link or token has expired',
  TOKEN_ALREADY_USED: 'The link or token was already used',
  REFRESH_TOKEN_INVALID: 'The refresh token is invalid or expired: sign in again',
  REFRESH_TOKEN_ROTATED: 'The refresh token was just replaced: use the newest one',
  REFRESH_TOKEN_REUSED: 'An old refresh token was reused: the session was ended for safety',
  SAME_PASSWORD: 'The new password must differ from the current one',
  WRONG_PASSWORD: 'The current password is incorrect',
  PASSWORD_NOT_SET: 'This account has no password yet (Google sign-up): set one with "Forgot password" first',
  SAME_EMAIL: 'The new email is the same as the current one',
  EMAIL_IN_USE: 'This email is already used by another account',
  EMAIL_CHANGE_NOT_PENDING: 'There is no email change to cancel',
  GOOGLE_ACCOUNT_MISMATCH: 'This Google account is not the one linked to this Tedix account',
  SUBSCRIPTION_ACTIVE: 'A paid subscription is still active: cancel it before deleting the account',
  DUPLICATE_MESSAGE: 'This message was already sent',
  PRIZE_IN_DELIVERY: 'A physical prize is on its way: the account can be deleted once it is delivered',
  SERVICE_NOT_CONFIGURED: 'This feature is not configured on the server yet',
  GUEST_NOT_AVAILABLE: 'The guest flow cannot start: no lesson can be played yet',
  ACCOUNT_REQUIRED: 'Create a free account or log in to use this',
  GUEST_WINDOW_ENDED: 'The 3 minutes of the guest flow are over: create a free account or log in to continue',
  GUEST_ONLY: 'This is only for the guest flow (3 minutes without an account)',
  ACCOUNT_ALREADY_EXISTS: 'You already have an account: log in instead (your guest progress is not added to it)',
  NEEDS_DB_CHANGE: 'The database is missing a required change',
  LESSON_NOT_AVAILABLE: 'This lesson has no content yet',
  UNIT_NOT_IN_GRADE: 'This unit is not available in your country',
  SESSION_CLOSED: 'This lesson session has ended',
  SESSION_INCOMPLETE: 'Some exercises of the lesson are not finished',
  EXERCISE_CLOSED: 'This exercise is already finished',
  RETRY_REQUIRED: 'Hint, Solution and Skip are available after a wrong answer',
  NOT_GRADABLE: 'This exercise has no answer to check',
  NO_SUMMARY_VIDEO: 'This micro lesson has no summary video',
  NO_EXERCISE: 'No exercise is available here yet',
  ATTEMPT_INVALID: 'This attempt is not valid any more: get the exercise again',
  PUZZLE_NOT_AVAILABLE: 'This lesson has no Challenge exercises for Puzzle Mix yet',
  NOT_CURRENT_EXERCISE: 'Answer the exercises in order',
  SESSION_NOT_COMPLETED: 'Complete the run first',
  SHADOW_ALREADY_UNLOCKED: 'The Shadow was already earned',
  SHADOW_NOT_EARNED: 'Not enough correct answers for the Shadow',
  SHIELD_NOT_COMPLETE: 'Unlock every Shadow of this Shield first',
  SHIELD_NOT_CLAIMED: 'Claim this Shield first',
  SHIELD_ALREADY_USED: 'The XP boost of this Shield was already used: a Shield can be activated only once',
  SHIELD_BOOST_RUNNING: 'Another Shield is active: wait until its XP boost ends',
  BANANA_ALREADY_USED: 'This banana was already used for another accessory',
  BANANA_EXPIRED: 'This banana is gone: complete a lesson for another chance',
  ACCESSORY_ALREADY_CLAIMED: 'You already have this accessory: pick another one',
  ACCESSORY_NOT_CLAIMED: 'Claim this accessory first',
  SESSION_PAUSED: 'The session is paused: open it again (start) to continue',
  REQUEST_ID_REUSED: 'This requestId was already used for a different action',
  ALREADY_ATTEMPTED: 'Already attempted: a Weekly Challenge can be attempted once, an arena competition 3 times',
  CHALLENGE_NOT_AVAILABLE: 'This Weekly Challenge is not live (not started yet, ended or closed)',
  CAMPAIGN_NOT_AVAILABLE: 'This competition is not live (not started yet, ended or closed)',
  PAYMENT_REQUIRED: 'Premium is needed to enter (Paid Premium or Learning Premium: 1000 XP)',
  SHADOWS_REQUIRED: 'Special Arena needs 5 unlocked Shadows, with Premium',
  PROFILE_REQUIRED: 'Complete your profile first: first name, last name, city and school',
  LEADERBOARD_NOT_READY: 'The leaderboard is shown once the competition has ended',
  TIP_COMPETITION_NOT_OPEN: 'This TIP competition is not open for entries (not started, ended or closed)',
  ALREADY_SUBMITTED: 'An entry was already sent for this competition',
  TIP_ENTRIES_HIDDEN: 'The other entries are shown after sending yours, or when submissions end',
  REWARD_NOT_CLAIMABLE: 'This reward cannot be claimed (results not final, an XP reward, or already claimed)',
  SUBMISSION_LOCKED: 'This entry can no longer be replaced (submissions ended, 3 uploads used, or it has votes)',
  VOTING_NOT_OPEN: 'Voting is not open for this competition (not started yet, or ended)',
  PARENT_CONSENT_DECIDED: 'The parent has already answered this request',
  PERIOD_OUT_OF_RANGE: 'This period is outside the range that can be viewed',
  ALREADY_COLLECTED: 'This XP prize was already collected',
  ALREADY_CLAIMED: 'This prize was already claimed (XP: already added to the total)',
  INTERNAL_ERROR: 'Something went wrong on our side',
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
export type FieldErrors = Record<string, string[]>;

export interface AppErrorBody {
  statusCode: number;
  code: ErrorCode;
  message: string;
  errors?: FieldErrors;
  retryAfterSeconds?: number;
}

/** Every error of the app API: `{ statusCode, code, message, errors? }`. */
export class AppError extends HttpException {
  constructor(
    status: number,
    readonly code: ErrorCode,
    message: string = ERROR_CODES[code],
    readonly errors?: FieldErrors,
    readonly retryAfterSeconds?: number,
  ) {
    super({ statusCode: status, code, message, ...(errors ? { errors } : {}), ...(retryAfterSeconds ? { retryAfterSeconds } : {}) }, status);
  }

  body(): AppErrorBody {
    return this.getResponse() as AppErrorBody;
  }
}

export const fieldError = (field: string, message: string, code: ErrorCode = 'VALIDATION_FAILED', status = 422) =>
  new AppError(status, code, message, { [field]: [message] });
