import { z } from 'zod';
import { SHARE_FLOWS, SHARE_TYPES } from './sharing.rules';

export const shareSchema = z
  .object({
    requestId: z.uuid('requestId must be a UUID').meta({ description: 'A new UUID per share tap; send the same one again when retrying (answered once)', example: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed' }),
    type: z.enum(SHARE_TYPES).meta({ description: '`EXERCISE_IMAGE`: the image of an exercise of the session; `RESULT`: the result screen of the finished session', example: 'RESULT' }),
    flow: z.enum(SHARE_FLOWS).meta({ description: 'The activity of the session', example: 'weekly_challenge' }),
    sessionId: z.number().int().positive().meta({ description: 'The session id of that flow (`session.sessionId`)', example: 4001 }),
    exerciseId: z.number().int().positive().optional().meta({ description: 'EXERCISE_IMAGE only (required there): an exercise of the session', example: 812 }),
  })
  .refine((b) => b.type !== 'EXERCISE_IMAGE' || b.exerciseId !== undefined, { message: 'exerciseId is required for EXERCISE_IMAGE', path: ['exerciseId'] });

export const shareResultSchema = z.object({
  shareId: z.number().int().meta({ description: 'share_records id', example: 120 }),
  type: z.enum(SHARE_TYPES),
  flow: z.enum(SHARE_FLOWS),
  sessionId: z.number().int(),
  exerciseId: z.number().int().nullable(),
  rewarded: z.boolean().meta({ description: 'This share earned XP (the first share of this item)', example: true }),
  alreadyRewarded: z.boolean().meta({ description: 'The item was shared and rewarded before: no XP this time', example: false }),
  xpAwarded: z.number().int().meta({ description: 'The event\'s XP: 10, or 0', example: 10 }),
  xpCredited: z.number().int().meta({ description: 'XP added to the account', example: 10 }),
  replayed: z.boolean().meta({ description: 'The same requestId was sent before: the first answer, nothing saved again', example: false }),
});
