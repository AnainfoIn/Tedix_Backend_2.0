import { z } from 'zod';
import { emailField, optional, phoneField } from '../common/fields';
import { DESCRIPTION_MAX } from './tip-competitions.rules';

const id = (name: string) => z.coerce.number({ error: `${name} must be a number` }).int(`${name} must be a number`).positive(`${name} must be a number`);
export const competitionParam = z.object({ competitionId: id('competitionId') });

export const listQuery = z.object({
  filter: z.enum(['all', 'live', 'voting', 'past', 'mine'], { error: 'filter must be all, live, voting, past or mine' }).default('all').meta({
    description:
      '`all` (default): live ones first (ending soonest), then those open for voting, then past ones (latest first). `live`: open for submissions. ' +
      '`voting`: open for voting now. `past`: submissions over (waiting, voting, counting, in review or results). `mine`: the ones the user submitted to',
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

/** Replacing the entry (voting competitions): a new `file`; the description only when it changes. */
export const replaceSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, 'Describe your entry')
    .max(DESCRIPTION_MAX, `The description must be at most ${DESCRIPTION_MAX} characters`)
    .optional()
    .meta({ description: 'Leave out to keep the current description' }),
});

export const votesSchema = z.object({
  submissionIds: z
    .array(z.number({ error: 'submissionIds must be entry ids' }).int('submissionIds must be entry ids').positive('submissionIds must be entry ids'), {
      error: 'submissionIds must be a list of entry ids',
    })
    .max(10, 'Pick exactly 3 entries')
    .meta({ description: 'Exactly 3 other entries of this competition (every other entry when there are fewer than 3). Replaces the user\'s earlier votes', example: [41, 57, 63] }),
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
  submittedAt: z.string().meta({ format: 'date-time', description: 'The first upload (the tie-break of a voting ranking)' }),
  uploads: z.number().int().meta({ description: 'Uploads used (voting competitions: 1 to 3; old ones: 1)', example: 1 }),
  uploadsLeft: z.number().int().meta({ description: 'Replacements still possible (3 uploads in all; 0 for old competitions)', example: 2 }),
  canReplace: z.boolean().meta({ description: 'PUT .../submission is possible now' }),
  replaceBlockedReason: z.enum(['old_competition', 'not_open', 'no_uploads_left', 'has_votes']).nullable(),
});

export const myVotesSchema = z
  .object({
    submissionIds: z.array(z.number().int()).meta({ description: 'The entries the user voted for (empty: not voted yet)', example: [41, 57, 63] }),
    required: z.number().int().meta({ description: 'How many entries a vote has: 3, or every other entry when there are fewer', example: 3 }),
    canVote: z.boolean().meta({ description: 'Voting is open now (PUT .../votes)' }),
    votingStartsAt: z.string().nullable().meta({ format: 'date-time' }),
    votingEndsAt: z.string().nullable().meta({ format: 'date-time' }),
  })
  .meta({ description: 'Voting competitions only (null for old ones)' });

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
    prizeId: z.string().nullable().meta({ description: 'The reward in Competition Prizes (GET / POST /me/competition-prizes/{prizeId}...); null without a reward', example: 'tip-12' }),
    prize: prize.nullable(),
    rewardStatus: z.enum(['pending', 'claimed', 'shipped', 'delivered', 'credited']).nullable().meta({
      description:
        'Gift: `pending` (claim it with an address), `claimed`, `shipped`, `delivered`. XP: `credited` (added to the total XP), or `pending` (waiting for the claim: POST /me/competition-prizes/{prizeId}/claim)',
    }),
    canClaim: z.boolean().meta({ description: 'Waiting for the student: a gift (POST .../reward/claim with the address, or Competition Prizes), an XP reward (POST /me/competition-prizes/{prizeId}/claim)' }),
    trackingNumber: z.string().nullable(),
    place: z.number().int().nullable().meta({ description: 'Voting competitions: the entry\'s place by votes (1 = most votes; equal votes: the earlier entry)', example: 2 }),
    votes: z.number().int().nullable().meta({ description: 'Voting competitions: the votes the entry got', example: 27 }),
    opened: z.boolean().meta({ description: 'The user opened the prize in the app (POST .../reward/open)' }),
    parentConsent: z.enum(['not_requested', 'pending', 'accepted', 'declined']).nullable().meta({
      description: 'A gift: whether a parent agreed (it is shipped only after `accepted`; ask with PUT /me/parent-consent). null for XP',
    }),
  })
  .meta({ description: 'Only once the results are final (state results) and the user submitted; otherwise null' });

const competitionFields = {
  id: z.number().int().meta({ example: 7 }),
  title: z.string().meta({ example: 'Your best study trick' }),
  description: z.string().nullable().meta({ description: 'What the students are asked to do' }),
  contentType: z.enum(['text', 'video', 'image']),
  state,
  mode: z.enum(['review', 'voting']).meta({ description: '`voting`: students vote after submissions (every new competition); `review`: an old competition, the admin chose the winners' }),
  phase: z.enum(['submission', 'waiting', 'voting', 'counting', 'review', 'results']).meta({
    description:
      'Voting competitions: `submission` → `waiting` (until voting opens) → `voting` → `counting` (the admin gives the prizes) → `results`. ' +
      'Old ones: `submission` → `review` → `results`. `state` keeps the old values (live, in_review, results) for both',
    example: 'submission',
  }),
  startsAt: z.string().meta({ format: 'date-time' }),
  endsAt: z.string().meta({ format: 'date-time', description: 'When submissions end; for one an admin ended early, the moment it was ended' }),
  votingStartsAt: z.string().nullable().meta({ format: 'date-time', description: 'Voting competitions: when voting opens' }),
  votingEndsAt: z.string().nullable().meta({ format: 'date-time', description: 'Voting competitions: when voting ends' }),
  remainingSeconds: z.number().int().meta({ description: 'Seconds left to submit (0 once not live), by the server clock', example: 86000 }),
  phaseEndsAt: z.string().nullable().meta({ format: 'date-time', description: 'When the current phase ends (submission, waiting, voting); null otherwise' }),
  phaseRemainingSeconds: z.number().int().meta({ description: 'Seconds until phaseEndsAt (0 when nothing is timed)', example: 186300 }),
  participants: z.number().int().meta({ description: 'Entries sent so far' }),
  submitted: z.boolean().meta({ description: 'The user sent an entry' }),
  canSubmit: z.boolean().meta({ description: 'Live and not submitted yet' }),
  canVote: z.boolean().meta({ description: 'Voting is open now' }),
  myVotesCount: z.number().int().meta({ description: 'Entries the user voted for (0 to 3)' }),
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
  myVotes: myVotesSchema.nullable(),
  myResult: myResultSchema.nullable(),
  othersVisible: z.boolean().meta({ description: 'Other students\' entries can be listed (after submitting, or once submissions are over)' }),
});

export const submissionsSchema = z.object({
  submissions: z.array(
    z.object({
      id: z.number().int(),
      ...author,
      description: z.string(),
      media: media.nullable(),
      submittedAt: z.string().meta({ format: 'date-time' }),
      votedByMe: z.boolean().meta({ description: 'Voting competitions: one of the user\'s votes' }),
    }),
  ).meta({ description: 'The author (userName, favoriteColor) is sent for the app to use if needed; the voting screen does not show it' }),
  page: z.number().int(),
  perPage: z.number().int(),
  total: z.number().int(),
});

export const resultsSchema = z.object({
  competitionId: z.number().int(),
  state,
  mode: z.enum(['review', 'voting']),
  phase: z.enum(['submission', 'waiting', 'voting', 'counting', 'review', 'results']),
  final: z.boolean().meta({ description: 'false until an admin finalizes: no ranking is shown before (it may still change)' }),
  participants: z.number().int(),
  winners: z
    .array(
      z.object({
        rank: z.number().int(),
        ...author,
        isMe: z.boolean(),
        prize,
        votes: z.number().int().nullable().meta({ description: 'Voting competitions: its votes' }),
        place: z.number().int().nullable().meta({ description: 'Voting competitions: its place by votes' }),
        submission: z.object({ description: z.string(), media: media.nullable() }),
      }),
    )
    .meta({ description: 'The rewarded entries by the admin\'s rank (empty until final)' }),
  ranking: z
    .array(
      z.object({
        place: z.number().int(),
        votes: z.number().int(),
        ...author,
        isMe: z.boolean(),
        prize: prize.nullable(),
        submission: z.object({ description: z.string(), media: media.nullable() }),
      }),
    )
    .meta({ description: 'Voting competitions, once final: the entries by votes (equal votes: the earlier entry first), top 50; empty for old ones' }),
  me: myResultSchema.nullable(),
});
