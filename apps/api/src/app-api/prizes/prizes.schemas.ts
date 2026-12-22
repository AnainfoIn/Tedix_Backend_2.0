import { z } from 'zod';
import { METRIC_KEYS } from '../achievements/monthly-achievements.rules';
import { CONSENT_STATUSES } from '../parent-consent/parent-consent.rules';
import { claimSchema } from '../tip-competitions/tip-competitions.schemas';
import { COMPETITION_SOURCES, PRIZE_STATUSES, STATUS_FILTERS } from './prizes.rules';

// Requests. A physical prize is claimed with the same delivery details as TIP Competitions and the arenas.
export { claimSchema };

const paging = {
  type: z.enum(['xp', 'gift']).optional().meta({ description: '`xp` or `gift` (physical prize). Default: both' }),
  status: z.enum(STATUS_FILTERS).default('all').meta({ description: '`to_claim`: waiting for the student. `claimed`: credited, claimed, shipped or delivered. `all` (default)' }),
  page: z.coerce.number().int().min(1, 'page starts at 1').default(1),
  perPage: z.coerce.number().int().min(1, 'perPage is at least 1').max(50, 'perPage is at most 50').default(10),
};

export const competitionQuery = z.object({
  source: z.enum(COMPETITION_SOURCES).optional().meta({ description: '`periodic`, `special` (the arenas) or `tip`. Default: all three' }),
  ...paging,
});
export const monthlyQuery = z.object(paging);

export const competitionPrizeParam = z.object({
  prizeId: z.string().regex(/^(periodic|special|tip)-[1-9]\d{0,17}$/, 'prizeId is like periodic-55, special-7 or tip-12'),
});
export const monthlyPrizeParam = z.object({
  prizeId: z.coerce.number({ error: 'prizeId must be a number' }).int('prizeId must be a number').positive('prizeId must be a number'),
});

// ------------------------------------------------------------------ responses (documentation)

const status = z.enum(PRIZE_STATUSES).meta({
  description:
    'XP: `to_claim` (claim it: the XP is added then), `credited` (added to the total), `not_claimable` (an old prize of the previous app with nothing to claim). ' +
    'Physical prize: `to_claim` (send the delivery details), `claimed`, `shipped` (`trackingNumber`), `delivered`',
});

const gift = z.object({
  id: z.number().int().nullable().meta({ example: 4 }),
  name: z.string().nullable().meta({ example: 'Wireless headphones' }),
  imageUrl: z.string().nullable().meta({ description: 'Time-limited link (the copy kept with the prize, else the gift\'s image); null without one' }),
});

const common = {
  type: z.enum(['xp', 'gift']),
  xp: z.number().int().nullable().meta({ description: 'XP prize: its XP; null for a gift', example: 150 }),
  gift: gift.nullable().meta({ description: 'Physical prize; null for XP' }),
  status,
  canClaim: z.boolean().meta({ description: 'Show the Claim button (POST .../claim)' }),
  awardedAt: z.string().meta({ description: 'When the prize was given (ISO time)' }),
  creditedAt: z.string().nullable().meta({ description: 'XP claimed in the app: when it was added' }),
  claimedAt: z.string().nullable(),
  shippedAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  parentConsent: z.enum(CONSENT_STATUSES).nullable().meta({ description: 'Physical prizes ship after a parent\'s consent (PUT /me/parent-consent); null for XP' }),
};

export const competitionPrizeSchema = z
  .object({
    prizeId: z.string().meta({ description: 'For the detail and the claim', example: 'periodic-55' }),
    source: z.enum(COMPETITION_SOURCES),
    competition: z.object({ id: z.number().int().meta({ example: 31 }), name: z.string().nullable().meta({ example: 'November Main Stage' }) }),
    rank: z.number().int().nullable().meta({ example: 1 }),
    rewardType: z.string().nullable().meta({ description: 'Arenas: XP_RANKING, QUICK_SOLVER, FIVE_IN_A_ROW or BEST_PER_MINUTE; TIP: null', example: 'XP_RANKING' }),
    league: z.string().nullable().meta({ description: 'Arenas: the student\'s league; TIP: null' }),
    opened: z.boolean().nullable().meta({ description: 'TIP: the prize chest was opened (POST /tip-competitions/{id}/reward/open); arenas: null' }),
    ...common,
  })
  .meta({ description: 'A Periodic Arena, Special Arena or TIP prize of the student' });

export const monthlyPrizeSchema = z
  .object({
    prizeId: z.number().int().meta({ description: 'For the detail and the claim', example: 812 }),
    metricKey: z.enum(METRIC_KEYS).meta({ description: 'The title the prize was won with', example: 'best_puzzle_mixer' }),
    year: z.number().int().meta({ example: 2026 }),
    month: z.number().int().meta({ example: 11 }),
    rank: z.number().int().nullable().meta({ example: 1 }),
    ...common,
  })
  .meta({ description: 'A monthly title\'s prize of the student' });

const summary = z.object({
  toClaim: z.number().int().meta({ description: 'Prizes waiting for the student (all of them, whatever the filter)', example: 2 }),
  xpToClaim: z.number().int().meta({ description: 'XP waiting to be claimed', example: 150 }),
  giftsToClaim: z.number().int().meta({ example: 1 }),
});
const pageFields = { page: z.number().int(), perPage: z.number().int(), total: z.number().int().meta({ description: 'Prizes matching the filter' }), hasMore: z.boolean() };

export const competitionListSchema = z.object({ summary, prizes: z.array(competitionPrizeSchema).meta({ description: 'Prizes waiting to be claimed first, then newest first' }), ...pageFields });
export const monthlyListSchema = z.object({ summary, prizes: z.array(monthlyPrizeSchema).meta({ description: 'Prizes waiting to be claimed first, then newest first' }), ...pageFields });

const credited = z
  .object({
    xp: z.number().int().meta({ example: 150 }),
    totalXp: z.number().int().meta({ description: 'The student\'s total XP after the claim', example: 1370 }),
  })
  .nullable()
  .meta({ description: 'XP prize: what was added; null for a physical prize' });

export const competitionClaimedSchema = z.object({ prize: competitionPrizeSchema, credited });
export const monthlyClaimedSchema = z.object({ prize: monthlyPrizeSchema, credited });
