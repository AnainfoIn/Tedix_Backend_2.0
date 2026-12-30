import { z } from 'zod';
import { NOTIFICATION_KINDS, SCREENS } from '../../notifications/notification-types';

export const listQuery = z.object({
  page: z.coerce.number().int().min(1, 'page is at least 1').default(1),
  perPage: z.coerce.number().int().min(1, 'perPage is at least 1').max(50, 'perPage is at most 50').default(20),
});
export const idParam = z.object({ id: z.string().regex(/^[1-9]\d{0,17}$/, 'id must be a notification id') });

const actionSchema = z
  .object({
    label: z.string().meta({ description: 'The text of the button' }),
    screen: z.enum(SCREENS).meta({ description: 'The screen to open. New values can be added: show no button for one the app does not know' }),
    params: z.record(z.string(), z.union([z.string(), z.number()])).meta({ description: 'What to open there: `id` of an arena, challenge, competition or Shield, `prizeId`, or `year` and `month`. Can be empty: open the screen itself' }),
  })
  .nullable()
  .meta({ description: 'null: nothing to open' });

export const notificationSchema = z.object({
  id: z.number().int(),
  type: z.enum(NOTIFICATION_KINDS as [string, ...string[]]).meta({ description: 'What happened. New values can be added: `title` and `body` are always there' }),
  title: z.string(),
  body: z.string(),
  read: z.boolean(),
  createdAt: z.string().meta({ format: 'date-time' }),
  action: actionSchema,
  values: z.record(z.string(), z.unknown()).meta({ description: 'The values in the text, for a translation in the app later. The text is English' }),
});
export const listSchema = z.object({
  items: z.array(notificationSchema),
  page: z.number().int(),
  perPage: z.number().int(),
  total: z.number().int(),
  hasMore: z.boolean(),
  unread: z.number().int().meta({ description: 'The number on the bell' }),
});
export const unreadSchema = z.object({ unread: z.number().int().min(0) });

export const LIST_EXAMPLE = {
  items: [
    {
      id: 812, type: 'arena_results', title: 'You finished 2nd in Winter Arena', body: 'Your prize: Headphones. Tell us where to send it.', read: false, createdAt: '2026-12-29T10:15:00.000Z',
      action: { label: 'Claim prize', screen: 'prize', params: { prizeId: 'periodic-55' } },
      values: { arenaId: 12, arena: 'Winter Arena', arenaType: 'periodic', place: 2, league: 'legend', prizes: ['periodic-55'], gift: 'Headphones' },
    },
  ],
  page: 1, perPage: 20, total: 37, hasMore: true, unread: 3,
};
