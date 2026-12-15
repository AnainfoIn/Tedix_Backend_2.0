import { z } from 'zod';
import { emailField, optional, phoneField } from '../common/fields';
import { DESCRIPTION_MAX } from './tip-competitions.rules';

const id = (name: string) => z.coerce.number({ error: `${name} must be a number` }).int(`${name} must be a number`).positive(`${name} must be a number`);
export const competitionParam = z.object({ competitionId: id('competitionId') });

export const listQuery = z.object({
  filter: z.enum(['all', 'live', 'past', 'mine'], { error: 'filter must be all, live, past or mine' }).default('all').meta({
    description: '`all` (default): live ones first (ending soonest), then past ones (latest first). `live`: open for submissions. `past`: submissions over (in review or results). `mine`: the ones the user submitted to',
  }),
  page: z.coerce.number().int().min(1, 'page starts at 1').default(1),
  perPage: z.coerce.number().int().min(1).max(50, 'perPage is at most 50').default(10),
});

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1, 'page starts at 1').default(1),
  perPage: z.coerce.number().int().min(1).max(50, 'perPage is at most 50').default(20),
});

/** The text fields of the submission form (the file comes as the multipart field `file`). */
export const submitSchema = z.object({
  description: z
    .string({ error: 'Describe your entry' })
    .trim()
    .min(1, 'Describe your entry')
    .max(DESCRIPTION_MAX, `The description must be at most ${DESCRIPTION_MAX} characters`)
    .meta({ description: `What the entry shows (1–${DESCRIPTION_MAX} characters)`, example: 'My trick for remembering the multiplication table of 9.' }),
});

const required = (label: string, max = 100) => z.string({ error: `Enter the ${label}` }).trim().min(1, `Enter the ${label}`).max(max, `The ${label} must be at most ${max} characters`);
export const claimSchema = z.object({
  fullName: z.string({ error: 'Enter the full name' }).trim().min(2, 'Enter the full name').max(100, 'The full name must be at most 100 characters').meta({ example: 'Maria Popescu' }),
  email: emailField().meta({ example: 'parent@example.com' }),
  phone: phoneField('Phone').meta({ example: '+40722123456' }),
  addressLine1: required('address').meta({ example: 'Str. Memorandumului 28' }),
  addressLine2: optional(z.string().trim().max(100, 'The address line must be at most 100 characters')).meta({ example: 'Ap. 4' }),
  city: required('city', 60).meta({ example: 'Cluj-Napoca' }),
  country: required('country', 60).meta({ example: 'Romania' }),
  postalCode: z.string({ error: 'Enter the postal code' }).trim().min(2, 'Enter the postal code').max(12, 'The postal code must be at most 12 characters').regex(/^[A-Za-z0-9 -]+$/, 'Letters, digits, spaces and hyphens only').meta({ example: '400114' }),
});

// ------------------------------------------------------------------ responses (documentation)

const state = z.enum(['live', 'in_review', 'results']).meta({
  description: '`live`: open for submissions until `endsAt`. `in_review`: submissions are over (the end passed, or an admin ended it early); the winners are being chosen. `results`: final, the ranking is public',
  example: 'live',
});
const media = z.object({
  type: z.enum(['image', 'video']),
  url: z.string().nullable().meta({ description: 'Time-limited link to the file (null when storage is not configured)' }),
  contentType: z.string().nullable().meta({ example: 'image/jpeg' }),
});
const author = { userName: z.string().nullable().meta({ example: 'maria.p' }), favoriteColor: z.string().nullable().meta({ example: '#FFB400' }) };

export const mySubmissionSchema = z.object({
  id: z.number().int(),
  description: z.string(),
  media: media.nullable(),
  submittedAt: z.string().meta({ format: 'date-time' }),
});

const prize = z.object({
  type: z.enum(['gift', 'xp']),
  giftName: z.string().nullable().meta({ example: 'Tedix backpack' }),
  giftImageUrl: z.string().nullable(),
  xp: z.number().int().nullable().meta({ example: 200 }),
});

export const myResultSchema = z
  .object({
    rewarded: z.boolean().meta({ description: 'false: the entry got no reward' }),
    rank: z.number().int().nullable().meta({ description: 'Position among the rewarded entries (1 = best); null without a reward' }),
    prize: prize.nullable(),
    rewardStatus: z.enum(['pending', 'claimed', 'shipped', 'delivered', 'credited']).nullable().meta({
      description: 'Gift: `pending` (claim it with an address), `claimed`, `shipped`, `delivered`. XP: `credited` (added to the total XP at finalize)',
    }),
    canClaim: z.boolean().meta({ description: 'A gift waiting for the address: POST .../reward/claim' }),
    trackingNumber: z.string().nullable(),
  })
  .meta({ description: 'Only once the results are final (state results) and the user submitted; otherwise null' });

const competitionFields = {
  id: z.number().int().meta({ example: 7 }),
  title: z.string().meta({ example: 'Your best study trick' }),
  description: z.string().nullable().meta({ description: 'What the students are asked to do' }),
  contentType: z.enum(['text', 'video', 'image']),
  state,
  startsAt: z.string().meta({ format: 'date-time' }),
  endsAt: z.string().meta({ format: 'date-time', description: 'When submissions end; for one an admin ended early, the moment it was ended' }),
  remainingSeconds: z.number().int().meta({ description: 'Seconds left to submit (0 once not live), by the server clock', example: 86000 }),
  participants: z.number().int().meta({ description: 'Entries sent so far' }),
  submitted: z.boolean().meta({ description: 'The user sent an entry' }),
  canSubmit: z.boolean().meta({ description: 'Live and not submitted yet' }),
};

export const listSchema = z.object({
  competitions: z.array(z.object(competitionFields)),
  page: z.number().int(),
  perPage: z.number().int(),
  total: z.number().int(),
});

export const detailSchema = z.object({
  ...competitionFields,
  content: z.object({
    text: z.string().nullable().meta({ description: 'For contentType text: HTML written in the admin editor' }),
    file: media.nullable().meta({ description: 'For contentType image or video' }),
  }),
  mySubmission: mySubmissionSchema.nullable(),
  myResult: myResultSchema.nullable(),
  othersVisible: z.boolean().meta({ description: 'Other students\' entries can be listed (after submitting, or once submissions are over)' }),
});

export const submissionsSchema = z.object({
  submissions: z.array(
    z.object({ id: z.number().int(), ...author, description: z.string(), media: media.nullable(), submittedAt: z.string().meta({ format: 'date-time' }) }),
  ),
  page: z.number().int(),
  perPage: z.number().int(),
  total: z.number().int(),
});

export const resultsSchema = z.object({
  competitionId: z.number().int(),
  state,
  final: z.boolean().meta({ description: 'false until an admin finalizes: no ranking is shown before (it may still change)' }),
  participants: z.number().int(),
  winners: z
    .array(z.object({ rank: z.number().int(), ...author, isMe: z.boolean(), prize, submission: z.object({ description: z.string(), media: media.nullable() }) }))
    .meta({ description: 'The rewarded entries by rank (empty until final)' }),
  me: myResultSchema.nullable(),
});
