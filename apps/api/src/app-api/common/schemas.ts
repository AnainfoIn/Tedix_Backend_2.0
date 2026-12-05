import { z } from 'zod';

/** Response shapes shared by several app API routes (used for the Swagger docs). */

export const idName = z.object({ id: z.number().int(), name: z.string() });

export const userSummarySchema = z
  .object({
    id: z.number().int(),
    email: z.string(),
    role: idName,
    userName: z.string().nullable(),
    displayName: z.string().nullable(),
    firstName: z.string().nullable(),
    lastName: z.string().nullable(),
    favoriteColor: z.string().nullable().meta({ description: 'Avatar colour chosen by the user (hex). `null`: show the avatar colour picker.' }),
    needsAvatarSetup: z.boolean().meta({ description: '`true` when no avatar colour is chosen yet' }),
    avatarHealth: z.string().nullable().meta({ description: 'happy, healthy, worried, weak or ghostly' }),
    appLanguage: z.object({ id: z.number().int(), name: z.string(), code: z.string() }).nullable(),
    country: idName.nullable(),
    grade: idName.nullable(),
    loginCount: z.number().int(),
    activeSessionLoginAt: z.string().nullable().meta({
      format: 'date-time',
      description: 'When the current active session was signed in (UTC). `null` only if the user never signed in. DB: accounts.last_sign_in_at',
    }),
    priorSessionLoginAt: z.string().nullable().meta({
      format: 'date-time',
      description: 'The sign-in immediately before the current session (UTC). `null` on the first sign-in. DB: accounts.previous_sign_in_at',
    }),
    onboardingChallengeCompleted: z.boolean(),
  })
  .meta({ description: 'The signed-in user' });

export const sessionSchema = z.object({
  tokenType: z.literal('Bearer'),
  accessToken: z.string().meta({ description: 'Send as `Authorization: Bearer <accessToken>`. Valid 15 minutes.' }),
  accessTokenExpiresAt: z.string().meta({ format: 'date-time' }),
  refreshToken: z.string().meta({
    description:
      'Exchange at POST /api/v1/auth/refresh for new tokens (each use returns a new refresh token; the old one stops working). ' +
      'Keep it in persistent storage only when rememberMe is true, otherwise in session storage.',
  }),
  refreshTokenExpiresAt: z.string().meta({ format: 'date-time' }),
  rememberMe: z.boolean(),
  user: userSummarySchema,
});

export const messageSchema = z.object({ message: z.string() });

export const emailSentSchema = z.object({
  message: z.string(),
  resendAvailableInSeconds: z.number().int().meta({ description: 'Seconds before the same email can be sent again' }),
});
