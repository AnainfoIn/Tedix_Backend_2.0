import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { z } from 'zod';
import { hashPassword } from '../../admin/auth/password';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { baseError } from '../../common/validation-error';
import { hasDbChange } from '../../common/db-changes';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { GoogleIdTokenService } from '../auth/google-id-token.service';
import { AppError } from '../common/app-error';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { deletedEmail, deletedUserName } from './account.rules';
import { deleteAccountSchema } from './account.schemas';
import { checkCurrentPassword } from './email-change.service';
import { OPEN_STATUSES } from '../billing/subscription.rules';
import { SubscriptionManageService } from '../billing/subscription-manage.service';
import { ShareImagesService } from '../shares-and-feedback/share-images.service';
import { StripeCustomerService } from './stripe-customer.service';

type Tx = Prisma.TransactionClient;

/** Rails `status` enum of accounts: regular, suspended, deleted. */
const STATUS_DELETED = 2;

/** Prize tables with a delivery address (physical prizes: prize_type 0; gift_claims are all physical). */
const PRIZE_TABLES = ['tip_competition_reward_allocations', 'campaign_reward_allocations', 'campaign_prize_allocations', 'monthly_reward_allocations', 'gift_claims'] as const;

/**
 * Delete account = anonymise, never a hard delete. 74 Rails tables refer to accounts (27 by foreign key) and Rails relies
 * on its own callbacks to delete them; deleting the row from here would fail or leave orphans, and would break past
 * leaderboards, competition results and prize records. Instead, in one transaction, every piece of personal data is
 * removed for good and the account can never sign in again; learning and competition history stays, without a name.
 *
 * Kept (no personal data): XP, lessons, sessions and answers, Shadows, accessories, leaderboards (as "deleted_<id>"), TIP entries,
 * prize records (without name, address or contact), subscriptions (billing history), the country and grade (statistics).
 * Removed: shared images and their links, email (replaced by deleted-<id>@deleted.invalid, so the address can sign up again), password, names, phones,
 * parent and teacher emails, date of birth, city, school, photo and social links, the Google link, saved cards, delivery
 * addresses, contact-form details, notifications and their emails, the texts of feedback and problem reports, every session and link. The Rails status becomes "deleted".
 *
 * Refused while a subscription still renews or a payment page can still be paid (in either system), and while a physical prize is claimed but not
 * delivered yet (its address is needed to ship it).
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger('AppAccountDeletion');

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly google: GoogleIdTokenService,
    private readonly emails: NotificationEmailsService,
    private readonly rate: RateLimiterService,
    private readonly stripe: StripeCustomerService,
    private readonly subscriptions: SubscriptionManageService,
    private readonly shareImages: ShareImagesService,
  ) {}

  async delete(accountId: bigint, input: z.output<typeof deleteAccountSchema>) {
    await this.tokens.ensureReady();
    const account = await this.accounts.findById(this.prisma, accountId);
    if (!account) throw new AppError(401, 'SESSION_REVOKED');

    if (input.googleIdToken) await this.confirmWithGoogle(accountId, input.googleIdToken);
    else if (account.password_source === 'social_auto') {
      throw new AppError(403, 'PASSWORD_NOT_SET', 'Your account was created with Google: confirm with "Sign in with Google".');
    } else await checkCurrentPassword(this.rate, account, input.password!, 'password');

    const tables = await this.existingTables();
    // Everything that can refuse comes first: only then the subscription ends in Stripe, and the account after it.
    if (await this.prisma.$transaction((tx) => this.ensureDeletable(tx, accountId, tables, 'user', !!input.endPremium))) await this.subscriptions.endForDeletion(accountId);
    const randomDigest = await hashPassword(randomBytes(32).toString('base64url'));
    const done = await this.prisma.$transaction(async (tx) => {
      const locked = await this.accounts.findById(tx, accountId, true);
      if (!locked || locked.status === STATUS_DELETED) throw new AppError(401, 'SESSION_REVOKED');
      await this.ensureDeletable(tx, accountId, tables);
      const [before] = await tx.$queryRaw<{ stripe_id: string | null; user_name: string | null }[]>`
        SELECT a.stripe_id, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name
        FROM accounts a WHERE a.id = ${accountId}`;
      const files = await this.anonymise(tx, accountId, randomDigest, tables);
      return { files, email: locked.email, stripeId: before.stripe_id, name: before.user_name?.trim() || 'there' };
    });

    // Not waited for: a file the storage does not delete now stays on the list, and is tried again.
    void this.shareImages.files.remove(done.files);
    this.logger.log(`Account ${accountId} deleted (anonymised) at the student's request`);
    const sent = await this.emails.deliver({ template: 'account-deleted', to: done.email, values: { name: done.name, detail: 'As you asked, your account and its personal details were removed and you were signed out everywhere. We’re sorry to see you go!' } });
    if (!sent) this.logger.warn(`Account deletion notice for account ${accountId} not sent`);
    this.stripe.anonymise(done.stripeId, accountId).catch(() => undefined);
    return { deleted: true as const, message: 'Your account was deleted. We are sorry to see you go.' };
  }

  /**
   * Delete by an admin (App Users › Delete): the same anonymisation, with the same refusals (an active subscription, a
   * physical prize on its way). No password check; the email says that Tedix deleted the account.
   */
  async deleteByAdmin(accountId: bigint): Promise<void> {
    await this.tokens.ensureReady();
    const tables = await this.existingTables();
    const randomDigest = await hashPassword(randomBytes(32).toString('base64url'));
    const { stripeId, files, email, name } = await this.prisma.$transaction(async (tx) => {
      const locked = await this.accounts.findById(tx, accountId, true);
      if (!locked) throw new AppError(404, 'NOT_FOUND', 'App user not found');
      if (locked.status === STATUS_DELETED) baseError('This account is already deleted.');
      await this.ensureDeletable(tx, accountId, tables, 'admin');
      const [before] = await tx.$queryRaw<{ stripe_id: string | null; user_name: string | null }[]>`
        SELECT stripe_id, (SELECT user_name FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) AS user_name FROM accounts a WHERE id = ${accountId}`;
      return { files: await this.anonymise(tx, accountId, randomDigest, tables), stripeId: before.stripe_id, email: locked.email, name: before.user_name?.trim() || 'there' };
    });
    void this.shareImages.files.remove(files);
    this.logger.log(`Account ${accountId} deleted (anonymised) by an admin`);
    // New with db change 038: before it an admin's deletion sent nothing.
    const sent = !(await this.emails.ready()) || await this.emails.deliver({ template: 'account-deleted', to: email, values: { name, detail: 'The Tedix team deleted your account. Its personal details were removed and you were signed out everywhere.' } });
    if (!sent) this.logger.warn(`Account deletion notice for account ${accountId} not sent`);
    this.stripe.anonymise(stripeId, accountId).catch(() => undefined);
  }

  /** A fresh Google sign-in with the Google account linked to this account. */
  private async confirmWithGoogle(accountId: bigint, idToken: string) {
    this.rate.hit([[RATE_RULES.googlePerIp, `delete:${accountId}`]], 'Too many attempts. Please wait and try again.');
    const google = await this.google.verify(idToken);
    await this.accounts.ensureSocialIdentities(this.prisma);
    const owner = await this.accounts.findByGoogleId(this.prisma, google.googleId);
    if (!owner || owner.id !== accountId) {
      throw new AppError(403, 'GOOGLE_ACCOUNT_MISMATCH', 'This Google account is not the one linked to your Tedix account.', { googleIdToken: ['Use the Google account linked to this Tedix account'] });
    }
  }

  private async ensureDeletable(tx: Tx, accountId: bigint, tables: Set<string>, by: 'user' | 'admin' = 'user', endPremium = false): Promise<boolean> {
    let ending = false;
    if (tables.has('bx_block_stripe_integration_subscriptions')) {
      const [sub] = await tx.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM bx_block_stripe_integration_subscriptions WHERE account_id = ${accountId} AND status IN ('active', 'pending')
          -- The previous app leaves the status at 'active' for ever: over is over once the renewal is off and the end has passed.
          AND NOT (auto_renewal IS FALSE AND end_date < CURRENT_DATE)`;
      if (sub.n) {
        throw new AppError(409, 'SUBSCRIPTION_ACTIVE', by === 'admin'
          ? 'This user has an active subscription. Cancel it first, then delete the account.'
          : 'You have an active subscription. Cancel it first, then delete the account.');
      }
    }
    if (tables.has('billing_subscriptions') && tables.has('billing_checkouts')) {
      // Renewal off: the student may give up the time that is left, but only after being told. An admin waits until it has ended.
      const [open] = await tx.$queryRaw<{ found: boolean; until: Date | null }[]>`
        SELECT (SELECT MAX(cancel_at) FROM billing_subscriptions WHERE account_id = ${accountId} AND status = ANY(${OPEN_STATUSES}::text[])) AS until,
               EXISTS (SELECT 1 FROM billing_subscriptions WHERE account_id = ${accountId} AND status = ANY(${OPEN_STATUSES}::text[]) AND (cancel_at IS NULL OR ${by === 'admin'}))
            OR EXISTS (SELECT 1 FROM billing_checkouts WHERE account_id = ${accountId} AND finished_at IS NULL AND (status = 'processing' OR expires_at > now())) AS found`;
      if (open.found) {
        throw new AppError(409, 'SUBSCRIPTION_ACTIVE', by === 'admin'
          ? 'This user has an open subscription or payment page. The account can be deleted once it has ended.'
          : 'Turn renewal off first, then delete the account. An open payment page closes by itself within an hour.');
      }
      if (open.until && !endPremium) throw new AppError(409, 'PREMIUM_REMAINING', undefined, { until: [open.until.toISOString()] });
      ending = !!open.until;
    }
    for (const table of PRIZE_TABLES) {
      if (!tables.has(table)) continue;
      const physical = table === 'gift_claims' ? Prisma.sql`status <> 'pending'` : Prisma.sql`prize_type = 0`;
      const [row] = await tx.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM ${Prisma.raw(table)}
        WHERE account_id = ${accountId} AND ${physical} AND claimed_at IS NOT NULL AND delivered_at IS NULL`;
      if (row.n) {
        throw new AppError(409, 'PRIZE_IN_DELIVERY', by === 'admin'
          ? 'A physical prize this user claimed is not delivered yet. Delete the account once it is delivered.'
          : 'A prize you claimed is on its way. You can delete the account once it is delivered.');
      }
    }
    return ending;
  }

  /** Answers the files of the shared images, to delete once the transaction is done. */
  private async anonymise(tx: Tx, accountId: bigint, randomDigest: string, tables: Set<string>): Promise<bigint[]> {
    const uniqueAuthId = await this.accounts.newUniqueAuthId(tx);
    await tx.$executeRaw`
      UPDATE accounts SET
        email = ${deletedEmail(accountId)}, activated = false, status = ${STATUS_DELETED}, password_digest = ${randomDigest}, password_source = NULL,
        temporary_password = NULL, first_name = NULL, last_name = NULL, user_name = NULL, full_phone_number = NULL, phone_number = NULL,
        country_code = NULL, device_id = NULL, unique_auth_id = ${uniqueAuthId}, gender = NULL, date_of_birth = NULL, age = NULL, gpa = NULL,
        provider = NULL, updated_at = now()
      WHERE id = ${accountId}`;
    const name = deletedUserName(accountId);
    await tx.$executeRaw`
      UPDATE bx_block_profile_profiles SET
        user_name = ${name}, display_name = ${name}, name = NULL, first_name = NULL, last_name = NULL, email = NULL, phone = NULL,
        parent_phone = NULL, parent_email = NULL, teacher_email = NULL, parent_verified = false, dob = NULL, photo = NULL,
        profile_video = NULL, address = NULL, postal_code = NULL, bio = NULL, instagram = NULL, youtube = NULL, facebook = NULL,
        city = NULL, city_id = NULL, school = NULL, school_id = NULL, daily_notification = false, updated_at = now()
      WHERE account_id = ${accountId}`;
    for (const table of PRIZE_TABLES) {
      if (!tables.has(table)) continue;
      await tx.$executeRaw`
        UPDATE ${Prisma.raw(table)} SET full_name = NULL, email = NULL, phone = NULL, address_line1 = NULL, address_line2 = NULL,
          city = NULL, postal_code = NULL, updated_at = now()
        WHERE account_id = ${accountId}`;
    }
    if (tables.has('delivery_addresses')) {
      await tx.$executeRaw`
        UPDATE delivery_addresses SET address = NULL, name = NULL, flat_no = NULL, zip_code = NULL, phone_number = NULL, latitude = NULL,
          longitude = NULL, city = NULL, state = NULL, address_line_2 = NULL, landmark = NULL, deleted_at = COALESCE(deleted_at, now()), updated_at = now()
        WHERE account_id = ${accountId}`;
    }
    if (tables.has('contacts')) {
      await tx.$executeRaw`
        UPDATE contacts SET name = NULL, email = NULL, phone_number = NULL, description = '[removed: account deleted]', updated_at = now()
        WHERE account_id = ${accountId}`;
    }
    if (tables.has('bx_block_stripe_integration_payment_cards')) await tx.$executeRaw`DELETE FROM bx_block_stripe_integration_payment_cards WHERE account_id = ${accountId}`;
    if (tables.has('social_identities')) await tx.$executeRaw`DELETE FROM social_identities WHERE account_id = ${accountId}`;
    // What the student wrote to Tedix: feedback texts, and the free text of problem reports (the chosen reasons of a 2.0 report stay;
    // a report of the previous app is one text). Ratings hold no text.
    if (tables.has('feedback_records')) await tx.$executeRaw`UPDATE feedback_records SET opinion_matter = '[removed: account deleted]', updated_at = now() WHERE account_id = ${accountId} AND opinion_matter IS NOT NULL`;
    if (tables.has('bx_block_request_management_report_problems')) {
      const text = (await hasDbChange(this.prisma, 'studentFeedback'))
        ? Prisma.sql`CASE WHEN flow IS NULL THEN '[removed: account deleted]' ELSE regexp_replace(problem, 'Other: [^\n]*', 'Other: [removed: account deleted]') END`
        : Prisma.sql`'[removed: account deleted]'`;
      await tx.$executeRaw`UPDATE bx_block_request_management_report_problems SET problem = ${text}, updated_at = now() WHERE user_id = ${accountId} AND problem IS NOT NULL`;
    }
    // Notifications and emails about the student that wait or were sent, and what the admins' list says about them (db change 038).
    if (tables.has('notification_emails')) {
      await tx.$executeRaw`DELETE FROM notifications WHERE account_id = ${accountId} AND kind IS NOT NULL`;
      await tx.$executeRaw`DELETE FROM notification_emails WHERE account_id = ${accountId}`;
      await tx.$executeRaw`DELETE FROM admin_alerts WHERE data->>'accountId' = ${accountId.toString()}`;
    }
    // The parent's email and phone of a prize consent (db change 022). TIP votes stay: they name no one.
    if (tables.has('parent_consents')) await tx.$executeRaw`DELETE FROM parent_consents WHERE account_id = ${accountId}`;
    // Sessions and links: the hashes are of no use any more.
    await tx.$executeRaw`DELETE FROM app_auth_tokens WHERE account_id = ${accountId}`;
    // Shared images and their public links.
    return tables.has('active_storage_attachments') && tables.has('share_records') ? this.shareImages.releaseAll(tx, accountId) : [];
  }

  /** The optional Rails tables this touches (all exist where Rails ran its migrations; checked to be safe). */
  private async existingTables(): Promise<Set<string>> {
    const names = [...PRIZE_TABLES, 'bx_block_stripe_integration_subscriptions', 'delivery_addresses', 'contacts', 'bx_block_stripe_integration_payment_cards', 'social_identities', 'parent_consents', 'notification_emails', 'billing_subscriptions', 'billing_checkouts', 'feedback_records', 'bx_block_request_management_report_problems', 'share_records', 'active_storage_attachments'];
    const rows = await this.prisma.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN (${Prisma.join(names)})`;
    return new Set(rows.map((r) => r.name));
  }
}
