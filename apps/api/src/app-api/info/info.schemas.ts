import { z } from 'zod';
import { idField, optional } from '../common/fields';

export const pageQuery = z.object({
  languageId: optional(idField('language')).meta({ description: "The language to show: an id of GET /api/v1/languages. Missing: the app language of the signed-in account, or Romanian" }),
});

const language = z.object({ id: z.number().int(), name: z.string(), code: z.string() });

export const pageSchema = z.object({
  page: z.enum(['about_us', 'authors', 'terms']),
  content: z.string().meta({ description: 'HTML (cleaned: formatting and http/https/mailto/tel links only). Show it as rich text' }),
  language: language.meta({ description: 'The language of `content`' }),
  requestedLanguageId: z.number().int().meta({ description: "The language asked for; when none was given, the account's app language (signed in) or Romanian" }),
  fallback: z.boolean().meta({
    description: 'true: no usable translation in the requested language, so the Romanian original is shown (the app may say "Not available in your language yet")',
  }),
  updatedAt: z.string().nullable().meta({ format: 'date-time', description: 'When this text last changed' }),
  publishedAt: z.string().nullable().optional().meta({ format: 'date-time', description: 'Terms only: when the current version was published' }),
  version: z.string().optional().meta({ description: 'Terms only: changes when the published text students can see changes, in any language (to tell the student about new terms)' }),
});

export const MESSAGE_MIN = 10;
export const MESSAGE_MAX = 2000;

export const contactSchema = z.object({
  message: z.string({ error: 'Write your message' }).max(5000, `The message is too long (at most ${MESSAGE_MAX} characters)`).meta({
    description: `Plain text, ${MESSAGE_MIN}-${MESSAGE_MAX} characters (line breaks are kept; HTML is shown as typed)`,
    example: 'I finished the lesson but did not get my XP.',
  }),
  name: optional(z.string().max(200, 'The name is too long')).meta({
    description: 'The name to answer to (the form prefills it from GET /me and lets the student change it): 2-60 characters. Missing: the name of the profile (first and last name, or the user name)',
  }),
  // No email: the answer always goes to the account's (verified) email, shown read-only in the form. An `email` sent by
  // an older app is ignored, so nobody can write in someone else's name.
});

export const contactResponse = z.object({
  id: z.number().int(),
  receivedAt: z.string().meta({ format: 'date-time' }),
  replyTo: z.string().meta({ description: "The account's email: the answer goes there" }),
  message: z.string(),
});
