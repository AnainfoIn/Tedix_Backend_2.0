import { z } from 'zod';
import { SHADOW_MOMENTS, SHADOW_PATTERNS } from './shadow-patterns';

/** The Shadow a session meets (documentation of the responses). The same in every flow that shows one. */
export const shadowDisplaySchema = z
  .object({
    shadowId: z.number().int().meta({ example: 34 }),
    name: z.string().meta({ example: 'Mr. Doubt' }),
    silhouetteUrl: z.string().meta({ description: 'The only picture to show during the flow: the colour image is for a Shadow the student unlocked' }),
    line: z.string().meta({ description: 'What the Shadow says', example: 'You sure?' }),
    pattern: z.enum(SHADOW_PATTERNS.map((p) => p.id) as [string, ...string[]]).meta({ description: 'How it shows itself (docs/APP_API.md, "Shadow display")', example: 'CONFIRM_ANSWER' }),
    moment: z.enum(SHADOW_MOMENTS).meta({
      description: '`BEFORE_START`: the intro screen, before start is called; `ON_QUESTION`: after a question appears; `BEFORE_SUBMIT`: the student answered, nothing sent yet; `AFTER_MISTAKE`: after the first `result: wrong`',
    }),
    delayMs: z.number().int().meta({ description: 'From the moment until it appears', example: 0 }),
    durationMs: z.number().int().nullable().meta({ description: 'It leaves by itself after this; null: it stays until the student acts' }),
    pausesTimer: z.boolean().meta({ description: 'true: call pause when it appears and start when it leaves, before sending the answer' }),
    exerciseId: z.number().int().nullable().meta({ description: 'The one question it belongs to; null: any question, or the session has not started', example: 812 }),
    pending: z.boolean().meta({ description: 'false: its moment has passed (e.g. the app was opened again): do not show it' }),
    actions: z.array(z.object({ key: z.string(), label: z.string(), style: z.enum(['primary', 'secondary', 'link']), reply: z.string().nullable() })).meta({ description: 'The buttons; `reply` is said briefly after the tap. Empty label: tapping the bubble itself' }),
  })
  .nullable()
  .meta({ description: 'The one Shadow this session meets, for display only: it is never unlocked by it (that is the reward of the flow, in its own order). null: none' });

export const SHADOW_DISPLAY_EXAMPLE = (() => {
  const { id, moment, delayMs, durationMs, pausesTimer, actions } = SHADOW_PATTERNS.find((p) => p.id === 'CONFIRM_ANSWER')!;
  return {
    shadowId: 34, name: 'Mr. Doubt', silhouetteUrl: 'https://files.tedix.eu/doubt-silhouette.png?signature=...', line: 'You sure?',
    pattern: id, moment, delayMs, durationMs, pausesTimer, exerciseId: null as number | null, pending: true, actions,
  };
})();
