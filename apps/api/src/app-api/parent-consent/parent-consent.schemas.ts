import { z } from 'zod';
import { emailField, phoneField } from '../common/fields';

export const consentRequestSchema = z.object({
  parentEmail: emailField('parent\'s email address').meta({ example: 'parent@example.com' }),
  parentPhone: phoneField('The parent\'s phone').meta({ example: '+40722123456' }),
});

export const consentTokenSchema = z.object({
  token: z.string({ error: 'The link is incomplete' }).min(1, 'The link is incomplete').max(200).meta({ description: 'The `token` of the link in the email' }),
});

export const consentDecisionSchema = consentTokenSchema.extend({
  decision: z.enum(['accept', 'decline'], { error: 'decision must be accept or decline' }).meta({ example: 'accept' }),
});

const status = z.enum(['not_requested', 'pending', 'accepted', 'declined']).meta({
  description: '`not_requested`: no parent asked yet; `pending`: the email was sent, waiting for the parent; `accepted`: physical prizes can be sent; `declined`: they cannot',
  example: 'pending',
});

export const consentStatusSchema = z.object({
  status,
  parentEmail: z.string().nullable().meta({ example: 'parent@example.com' }),
  parentPhone: z.string().nullable().meta({ example: '+40722123456' }),
  requestedAt: z.string().nullable().meta({ format: 'date-time' }),
  decidedAt: z.string().nullable().meta({ format: 'date-time' }),
});

export const consentRequestedSchema = consentStatusSchema.extend({
  emailSent: z.boolean().meta({ description: 'false: the email could not be sent now; ask again later' }),
  resendAvailableInSeconds: z.number().int().meta({ example: 60 }),
  consentToken: z.string().optional().meta({ description: 'DEV ONLY (APP_EXPOSE_VERIFICATION_TOKEN): the parent\'s link token, to test without the email' }),
});

export const consentLinkSchema = z.object({
  childFirstName: z.string().nullable().meta({ description: 'The student\'s first name (else the user name)', example: 'Andrei' }),
  status,
  expiresAt: z.string().nullable().meta({ format: 'date-time' }),
  canDecide: z.boolean().meta({ description: 'The parent can still accept or decline with this link' }),
  dataKept: z.array(z.string()).meta({ description: 'What Tedix keeps, for the page' }),
  dataUse: z.array(z.string()).meta({ description: 'What it is used for, for the page' }),
});
