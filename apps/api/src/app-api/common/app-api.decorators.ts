import { applyDecorators, Controller, UseFilters, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AppAuthGuard } from './app-auth.guard';
import { AppExceptionFilter } from './app-exception.filter';
import { ApiAppAuth, ApiErrors } from './validation';

/** Every app API route lives under /api/v1, separate from the admin API (/admin/api). */
export const APP_API_PREFIX = 'api/v1';

/** Swagger groups of the app API. New app areas add a tag here. */
export const APP_TAGS = {
  masterData: 'App - Master Data',
  signup: 'App - Signup',
  auth: 'App - Auth',
  profile: 'App - Profile',
  streak: 'App - Streak',
  account: 'App - Account',
  subscription: 'App - Subscription',
  collection: 'App - Collection',
  stats: 'App - Stats',
  bananaRewards: 'App - Banana Rewards',
  sharesAndFeedback: 'App - Shares, Reports, Ratings and Feedback',
  curriculum: 'App - Curriculum',
  lesson: 'App - Lesson',
  puzzleMix: 'App - Puzzle Mix',
  trainingArena: 'App - Training Arena',
  weeklyChallenge: 'App - Weekly Challenge',
  periodicArena: 'App - Periodic Arena',
  specialArena: 'App - Special Arena',
  tipCompetitions: 'App - TIP Competitions',
  sponsors: 'App - Sponsors',
  info: 'App - Info',
  guest: 'App - Guest',
  parentConsent: 'App - Parent Consent',
  achievements: 'App - Achievements',
  notifications: 'App - Notifications',
} as const;

/** An app API controller: /api/v1/<path>, its Swagger group and the app error format. */
export const AppApiController = (path: string, tag: string) =>
  applyDecorators(Controller(path ? `${APP_API_PREFIX}/${path}` : APP_API_PREFIX), ApiTags(tag), UseFilters(AppExceptionFilter));

/** A route that needs `Authorization: Bearer <accessToken>`. */
export const AppAuth = () =>
  applyDecorators(
    UseGuards(AppAuthGuard),
    ApiAppAuth(),
    ApiErrors(
      [
        [401, 'ACCESS_TOKEN_INVALID', 'No token, an invalid one or an expired one: refresh it, then retry'],
        [401, 'SESSION_REVOKED', 'Logged out, password changed or session ended: sign in again'],
        [403, 'ACCOUNT_DISABLED', 'The account is suspended or disabled'],
      ],
      { validation: false },
    ),
  );

/** Guest routes (app-api/guest): see guest-access.ts. */
export { GUEST_ACCESS, GuestAccess } from './guest-access';
export type { GuestAccessOptions } from './guest-access';
