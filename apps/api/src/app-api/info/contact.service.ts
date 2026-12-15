import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { contactSchema, MESSAGE_MAX, MESSAGE_MIN } from './info.schemas';

/**
 * One message a minute and five per 24 hours for an account. Counted from the saved messages themselves (not from
 * memory), inside the account's lock: two messages sent at the same moment, a restart or several servers can't get
 * past them.
 */
export const CONTACT_LIMITS = { cooldownSeconds: 60, perDay: 5 } as const;

/**
 * The message as stored: plain text, Windows line breaks unified, control characters removed (tabs and line breaks
 * kept), spaces trimmed, at most one empty line in a row. Null when nothing readable is left.
 */
export function cleanMessage(raw: string): string | null {
  const text = raw
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : null;
}

/** A name to answer to: 2-60 characters, letters first; no tags, links or control characters. */
export function cleanName(raw: string): string | null {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 60) return null;
  if (!/^[\p{L}][\p{L}\p{M}\p{N} .'’-]*$/u.test(name)) return null;
  return name;
}

/**
 * Contact Us: a signed-in student writes to Tedix. Only creating is possible (Rails let any signed-in user list, edit
 * and delete everyone's messages). The answer goes to the account's own email: the app can't choose another address,
 * so nobody can send messages in someone else's name. Stored in the Rails table `contacts`; admins read them in the
 * admin (Legal & About > Contact Messages).
 */
@Injectable()
export class ContactService {
  constructor(private readonly prisma: PrismaService) {}

  async send(accountId: bigint, input: z.output<typeof contactSchema>) {
    const errors: Record<string, string[]> = {};
    const message = cleanMessage(input.message);
    if (!message) errors.message = ['Write your message'];
    else if (message.length < MESSAGE_MIN) errors.message = [`Write a little more (at least ${MESSAGE_MIN} characters)`];
    else if (message.length > MESSAGE_MAX) errors.message = [`The message is too long (at most ${MESSAGE_MAX} characters)`];

    const [a] = await this.prisma.$queryRaw<{ email: string; user_name: string | null; first_name: string | null; last_name: string | null }[]>`
      SELECT a.email, p.user_name, p.first_name, p.last_name
      FROM accounts a LEFT JOIN LATERAL (SELECT * FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      WHERE a.id = ${accountId}`;
    if (!a) throw new AppError(401, 'SESSION_REVOKED');
    let name: string | null;
    if (input.name !== undefined) {
      name = cleanName(input.name);
      if (!name) errors.name = ['Enter your name (2-60 letters)'];
    } else {
      name = cleanName([a.first_name, a.last_name].filter(Boolean).join(' ')) ?? a.user_name?.trim() ?? null;
    }
    if (Object.keys(errors).length) throw new AppError(422, 'VALIDATION_FAILED', Object.values(errors)[0][0], errors);

    const saved = await this.prisma.$transaction(async (tx) => {
      // One send at a time per account (two taps on Send, two devices): the second sees the first one's row.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-contact:${accountId}`}))`;
      const [recent] = await tx.$queryRaw<{ n: number; same: number; last_age: number | null; oldest_age: number | null }[]>`
        SELECT COUNT(*)::int AS n,
               COUNT(*) FILTER (WHERE description = ${message})::int AS same,
               EXTRACT(EPOCH FROM (now() AT TIME ZONE 'UTC') - MAX(created_at))::float AS last_age,
               EXTRACT(EPOCH FROM (now() AT TIME ZONE 'UTC') - MIN(created_at))::float AS oldest_age
        FROM contacts
        WHERE account_id = ${accountId} AND created_at > (now() AT TIME ZONE 'UTC') - interval '24 hours'`;
      if (recent.same) throw new AppError(409, 'DUPLICATE_MESSAGE', 'You already sent this message. We will answer it soon.');
      const tooSoon = recent.last_age != null && recent.last_age < CONTACT_LIMITS.cooldownSeconds ? CONTACT_LIMITS.cooldownSeconds - recent.last_age : 0;
      const tooMany = recent.n >= CONTACT_LIMITS.perDay && recent.oldest_age != null ? 24 * 60 * 60 - recent.oldest_age : 0;
      const wait = Math.ceil(Math.max(tooSoon, tooMany));
      if (wait > 0) {
        throw new AppError(429, 'RATE_LIMITED', 'You have sent several messages already. Please wait before sending another one.', undefined, wait);
      }
      const [row] = await tx.$queryRaw<{ id: bigint; created_at: Date }[]>`
        INSERT INTO contacts (account_id, name, email, phone_number, description, created_at, updated_at)
        VALUES (${accountId}, ${name}, ${a.email}, NULL, ${message}, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
        RETURNING id, created_at`;
      return row;
    });
    return {
      id: Number(saved.id),
      receivedAt: saved.created_at.toISOString(),
      replyTo: a.email,
      message: `Thank you! We have received your message and will answer at ${a.email}.`,
    };
  }
}
