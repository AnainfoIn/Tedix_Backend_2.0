import { z } from 'zod';
import { SHARE_FLOWS, SHARE_TYPES } from './sharing.rules';

const id = (description: string, example: number) => z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).meta({ description, example });

/** Which exercise or result: the same four values as POST /shares (as query or form fields, so numbers come as text). */
export const shareItemSchema = z
  .object({
    type: z.enum(SHARE_TYPES).meta({ description: '`EXERCISE_IMAGE` or `RESULT`, as in `POST /shares`', example: 'RESULT' }),
    flow: z.enum(SHARE_FLOWS).meta({ description: 'The activity of the session', example: 'lesson' }),
    sessionId: id('The session id of that flow', 4001),
    exerciseId: id('EXERCISE_IMAGE only (required there): an exercise of the session', 812).optional(),
  })
  .refine((b) => b.type !== 'EXERCISE_IMAGE' || b.exerciseId !== undefined, { message: 'exerciseId is required for EXERCISE_IMAGE', path: ['exerciseId'] });

export const shareImageSchema = z.object({
  shareUrl: z.string().meta({ description: 'For social platforms and "Copy link": a public page with the picture, a title and a link to Tedix' }),
  imageUrl: z.string().meta({ description: 'The picture itself, public. Neither address expires' }),
  width: z.number().int(),
  height: z.number().int(),
});
export const savedShareImageSchema = shareImageSchema.extend({
  created: z.boolean().meta({ description: 'false: this item already had an image; it was kept, and the one sent now was not stored' }),
});
