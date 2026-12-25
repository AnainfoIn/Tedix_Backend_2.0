import { Injectable, Logger } from '@nestjs/common';
import { stripeConfigured, stripePost } from '../../admin/records/rules/stripe';
import { hasDbChange } from '../../common/db-changes';
import { parseStripeKey } from '../billing/stripe-reader';
import { PrismaService } from '../../prisma/prisma.service';

/** The profile fields Rails sends to Stripe (Profile::STRIPE_SYNC_ATTRIBUTES, and the account email). */
export const STRIPE_FIELDS = new Set(['email', 'userName', 'firstName', 'lastName', 'phone', 'parentPhone', 'parentEmail', 'teacherEmail', 'countryId', 'gradeId', 'cityId', 'schoolId']);

const ATTEMPTS = 3;

/**
 * Keeps the Stripe customer of an account in step with its profile, as Rails' StripeCustomerSyncJob does after a
 * profile change: same email, name, phone, address and metadata. Runs after the change is saved and never fails the
 * request: Stripe errors are retried, then logged with the account id (sync it again with `sync(accountId)`).
 * Accounts without a Stripe customer are left alone: the customer is created when the student subscribes.
 */
@Injectable()
export class StripeCustomerService {
  private readonly logger = new Logger('StripeCustomer');

  constructor(private readonly prisma: PrismaService) {}

  /** Starts a sync in the background (the request does not wait for Stripe). */
  syncLater(accountId: bigint): void {
    this.sync(accountId).catch((e: unknown) => this.logger.error(`Stripe customer sync failed for account ${accountId}: ${(e as Error).message}`));
  }

  async sync(accountId: bigint): Promise<'synced' | 'skipped' | 'failed'> {
    if (!stripeConfigured()) return 'skipped';
    const [r] = await this.prisma.$queryRaw<Array<Record<string, string | bigint | null>>>`
      SELECT a.id, a.email, a.stripe_id, p.first_name, p.last_name, p.user_name, p.phone, p.parent_phone, p.parent_email, p.teacher_email,
             p.school, p.grade, p.city, c.alpha2
      FROM accounts a
      LEFT JOIN LATERAL (SELECT * FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      LEFT JOIN account_block_countries c ON c.id = p.country_id
      WHERE a.id = ${accountId}`;
    // The customer of the 2.0 purchases gets the email only: the rest is not needed to bill.
    const billing = r ? await this.billingCustomer(accountId) : null;
    if (billing && billing !== r.stripe_id) await this.post(billing, { email: String(r.email ?? '') }, accountId);
    if (!r?.stripe_id) return 'skipped';
    const text = (v: unknown) => (v == null ? '' : String(v));
    const name = [r.first_name, r.last_name].filter(Boolean).join(' ') || text(r.user_name);
    const payload: Record<string, unknown> = {
      email: text(r.email),
      name,
      phone: text(r.phone),
      // An empty value removes the key in Stripe, so a cleared field is cleared there too.
      metadata: {
        account_id: String(r.id),
        first_name: text(r.first_name),
        last_name: text(r.last_name),
        username: text(r.user_name),
        school: text(r.school),
        grade: text(r.grade),
        city: text(r.city),
        parent_phone: text(r.parent_phone),
        parent_email: text(r.parent_email),
        teacher_email: text(r.teacher_email),
      },
    };
    if (r.alpha2) payload.address = { country: text(r.alpha2), city: text(r.city) };
    return this.post(String(r.stripe_id), payload, accountId);
  }

  /** A deleted account: the Stripe customer keeps its billing history but no personal data. */
  async anonymise(oldId: string | null, accountId: bigint): Promise<void> {
    if (!stripeConfigured()) return;
    // The customer of the previous app, and the one of the 2.0 purchases (db change 032) when it is another.
    for (const id of new Set([oldId, await this.billingCustomer(accountId)])) if (id) await this.clear(id, accountId);
  }

  private async billingCustomer(accountId: bigint): Promise<string | null> {
    if (!(await hasDbChange(this.prisma, 'stripePurchases'))) return null;
    const livemode = parseStripeKey(process.env.STRIPE_SECRET_KEY)?.mode === 'live';
    const [c] = await this.prisma.$queryRaw<{ stripe_id: string }[]>`SELECT stripe_id FROM billing_customers WHERE account_id = ${accountId} AND livemode = ${livemode}`;
    return c?.stripe_id ?? null;
  }

  private async clear(stripeId: string, accountId: bigint): Promise<void> {
    const cleared = ['first_name', 'last_name', 'username', 'school', 'grade', 'city', 'parent_phone', 'parent_email', 'teacher_email'];
    await this.post(stripeId, {
      email: '',
      name: `Deleted account ${accountId}`,
      phone: '',
      address: '',
      metadata: { account_id: String(accountId), deleted: 'true', ...Object.fromEntries(cleared.map((k) => [k, ''])) },
    }, accountId);
  }

  private async post(stripeId: string, payload: Record<string, unknown>, accountId: bigint): Promise<'synced' | 'failed'> {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        await stripePost(`customers/${encodeURIComponent(stripeId)}`, payload);
        return 'synced';
      } catch (e) {
        if (attempt === ATTEMPTS) {
          this.logger.error(`Stripe customer sync failed for account ${accountId}: ${(e as Error).message}`);
          return 'failed';
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
    }
    return 'failed';
  }
}
