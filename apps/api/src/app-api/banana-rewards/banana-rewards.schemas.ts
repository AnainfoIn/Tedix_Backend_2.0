import { z } from 'zod';
import { idParam } from '../common/exercise-session.schemas';

const accessoryId = z.number({ error: 'accessoryId must be a number' }).int().positive('accessoryId must be a number');
export const bananaParam = z.object({ rewardId: idParam('rewardId') });
export const claimAccessorySchema = z.object({ accessoryId: accessoryId.meta({ description: 'An accessory with `claimed: false`', example: 3 }) });
export const wearSchema = z.object({ accessoryId: accessoryId.nullable().meta({ description: 'An accessory with `claimed: true`; `null` takes it off', example: 3 }) });

// ---------- responses (documentation) ----------

/** `session.bananaReward` of the Lesson. */
export const bananaRewardSchema = z
  .object({ id: z.number().int().meta({ description: 'For POST /banana-rewards/{rewardId}/claim', example: 51 }) })
  .nullable()
  .meta({
    description:
      'Not null: show the Banana icon on the result screen. Drawn by the server when the Lesson completes; it can be claimed until the student completes their next Lesson. ' +
      'Always `null` for guests, before the Lesson is completed, and when every accessory is claimed',
  });

export const baseAvatarSchema = z
  .object({
    url: z.string().meta({ description: 'The SVG, a path on this API. No token needed; the address changes when the drawing does', example: '/api/v1/avatar/base.svg?v=1a2b3c4d' }),
    width: z.number().meta({ description: 'Of its viewBox: only the ratio matters' }),
    height: z.number(),
    colors: z.record(z.enum(['body', 'light', 'accent']), z.object({ variable: z.string(), default: z.string() })).meta({
      description: 'CSS variables of the SVG and the default (blue) colours. Later, to show another colour: put the SVG inline and set them',
    }),
  })
  .meta({ description: 'The avatar without accessories: the same for every student and every accessory' });

export const overlaySchema = z
  .object({
    imageUrl: z.string().nullable().meta({ description: 'Transparent SVG or PNG, laid on the base avatar. It never depends on the avatar\'s colour' }),
    x: z.number().meta({ description: 'Its centre, in % of the base avatar\'s width. Below 0 or above 100: it reaches outside the avatar' }),
    y: z.number().meta({ description: 'Its centre, in % of the base avatar\'s height' }),
    width: z.number().meta({ description: 'Its width, in % of the base avatar\'s width; the height follows the picture' }),
    rotation: z.number().meta({ description: 'Degrees, clockwise, around its centre' }),
  })
  .meta({ description: 'CSS: `left: x%; top: y%; width: width%; transform: translate(-50%, -50%) rotate(<rotation>deg)`, absolute in a box with the base avatar\'s ratio' });

export const accessorySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  label: z.string().nullable().meta({ description: 'A short tag, e.g. "Cool"' }),
  imageUrl: z.string().nullable().meta({ description: 'The listing image, for the Collection and the choice after a banana (JPG or PNG)' }),
  overlay: overlaySchema,
  claimed: z.boolean(),
  claimedAt: z.string().nullable().meta({ format: 'date-time' }),
  worn: z.boolean().meta({ description: 'On the avatar now (one at most)' }),
});

export const accessoriesSchema = z.object({
  summary: z.object({ claimed: z.number().int(), total: z.number().int() }),
  baseAvatar: baseAvatarSchema,
  accessories: z.array(accessorySchema).meta({ description: 'In the order set by the admin' }),
});

export const claimResultSchema = z.object({
  newlyClaimed: z.boolean().meta({ description: 'false: this banana had already given this accessory (a repeated tap); nothing changed' }),
  accessory: accessorySchema,
  summary: accessoriesSchema.shape.summary,
});

export const wearResultSchema = z.object({ accessory: accessorySchema.nullable().meta({ description: 'The one worn now, or `null`' }) });
