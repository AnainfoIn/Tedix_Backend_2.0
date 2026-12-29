import { z } from 'zod';
import { idName } from '../common/schemas';

/** The levels a search covers, in the order the groups are answered (micro lessons are opened through their lesson). */
export const SEARCH_LEVELS = ['grade', 'subject', 'master', 'main', 'unit', 'lesson'] as const;
export type SearchLevel = (typeof SEARCH_LEVELS)[number];

export const SEARCH_MAX = 100;
/** Results of each level when no `type` is asked. */
export const RESULTS_PER_LEVEL = 3;

export const curriculumSearchQuery = z.object({
  q: z
    .string({ error: 'Enter what to search for' })
    // Control characters (a zero byte is refused by the database) and repeated spaces count as one space.
    .transform((v) => v.normalize('NFC').replace(/[\s\p{Cc}]+/gu, ' ').trim())
    .pipe(z.string().min(1, 'Enter what to search for').max(SEARCH_MAX, `Search for at most ${SEARCH_MAX} characters`)),
  type: z.enum(SEARCH_LEVELS, { error: `type must be one of: ${SEARCH_LEVELS.join(', ')}` }).optional(),
  page: z.coerce.number({ error: 'page must be a number' }).int('page must be a whole number').min(1, 'page starts at 1').max(10_000, 'page is at most 10000').default(1),
  perPage: z.coerce.number({ error: 'perPage must be a number' }).int('perPage must be a whole number').min(1, 'perPage is at least 1').max(50, 'perPage is at most 50').default(10),
});
export type CurriculumSearchQuery = z.output<typeof curriculumSearchQuery>;

// ------------------------------------------------------------------ response (documentation)

const parent = idName.nullable();
export const curriculumSearchSchema = z.object({
  query: z.string().meta({ description: 'What was searched for (spaces tidied)', example: 'mat' }),
  total: z.number().int().meta({ description: 'Matches of every group; with `type`, of that level', example: 12 }),
  groups: z
    .array(
      z.object({
        type: z.enum(SEARCH_LEVELS).meta({ example: 'lesson' }),
        total: z.number().int().meta({ description: 'Matches of this level', example: 8 }),
        page: z.number().int().meta({ example: 1 }),
        perPage: z.number().int().meta({ example: RESULTS_PER_LEVEL }),
        hasMore: z.boolean().meta({ description: 'More matches: ask again with this `type`', example: true }),
        items: z.array(
          z.object({
            id: z.number().int().meta({ example: 501 }),
            name: z.string().meta({ example: '1.1 Matrice: noțiuni de bază' }),
            playable: z.boolean().optional().meta({ description: 'Lessons only: has exercises, can be started (as in GET /curriculum)' }),
            path: z
              .object({ grade: parent, subject: parent, master: parent, main: parent, unit: parent })
              .meta({ description: 'Where it sits: every level above it; null for its own level and the ones below' }),
          }),
        ),
      }),
    )
    .meta({ description: 'Grade, subject, master, main, unit, lesson, in this order; a level without matches is left out' }),
});

export const curriculumSearchExample = {
  query: 'mat',
  total: 9,
  groups: [
    {
      type: 'subject', total: 1, page: 1, perPage: 3, hasMore: false,
      items: [{ id: 2, name: 'Matematică', path: { grade: { id: 11, name: '11' }, subject: null, master: null, main: null, unit: null } }],
    },
    {
      type: 'lesson', total: 8, page: 1, perPage: 3, hasMore: true,
      items: [
        {
          id: 501, name: '1.1 Matrice: noțiuni de bază', playable: true,
          path: {
            grade: { id: 11, name: '11' }, subject: { id: 2, name: 'Matematică' }, master: { id: 21, name: 'Algebră' },
            main: { id: 55, name: '1 Matrice' }, unit: { id: 310, name: '1 Operații cu matrice' },
          },
        },
      ],
    },
  ],
};
