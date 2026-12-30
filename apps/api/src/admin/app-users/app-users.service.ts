import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { dayOf } from '../../common/time-zone';
import { baseError, FieldErrors, throwIfErrors } from '../../common/validation-error';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { appPages } from '../../notifications/email-links';
import { NotificationEmailsService } from '../../notifications/notification-emails.service';
import { dayText } from '../../notifications/notification-types';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountDeletionService } from '../../app-api/account/account-deletion.service';
import { Place, placeChanges, TextField, textChanges } from '../../app-api/account/account.rules';
import { placeFacts, placeNames } from '../../app-api/account/place-lookup';
import { STRIPE_FIELDS, StripeCustomerService } from '../../app-api/account/stripe-customer.service';
import { AccountsRepository } from '../../app-api/accounts/accounts.repository';
import { CheckoutService } from '../../app-api/billing/checkout.service';
import { SubscriptionManageService } from '../../app-api/billing/subscription-manage.service';
import { maskEmail, PasswordResetService } from '../../app-api/auth/password-reset.service';
import { ClientInfo } from '../../app-api/common/client-info';
import { emailField } from '../../app-api/common/fields';
import { GuestAccountsRepository } from '../../app-api/guest/guest-accounts.repository';
import { SIGNUP_ROLES } from '../../app-api/master-data/master-data.service';
import { SignupService } from '../../app-api/signup/signup.service';
import { currentStreakOf } from '../../app-api/streak/streak.service';
import { dailyGoalOf, streakGoalOf } from '../../app-api/streak/streak.rules';
import { AuthTokensService } from '../../app-api/tokens/auth-tokens.service';
import { recordAudit } from '../../app-api/entitlements/billing-audit';
import {
  ACCOUNT_STATUS, EDITABLE_PLACE, EDITABLE_TEXT, idInput, signInMethods, stateOf, suspensionInput, textInput,
} from './app-users.rules';

type Tx = Prisma.TransactionClient;

const PROFILE_COLUMN: Record<TextField, string> = {
  userName: 'user_name',
  firstName: 'first_name',
  lastName: 'last_name',
  phone: 'phone',
  parentPhone: 'parent_phone',
  parentEmail: 'parent_email',
  teacherEmail: 'teacher_email',
};

interface DetailRow {
  id: bigint;
  email: string;
  role_id: bigint | null;
  role_name: string | null;
  app_language_id: bigint | null;
  language_name: string | null;
  status: number | null;
  activated: boolean | null;
  is_blacklisted: boolean | null;
  suspend_until: string | null;
  password_source: string | null;
  total_xp: number | null;
  learning_premium: boolean | null;
  payment_premium: boolean | null;
  login_count: number | null;
  last_sign_in_at: Date | null;
  created_at: Date;
  updated_at: Date;
  profile_id: bigint | null;
  user_name: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  parent_phone: string | null;
  parent_email: string | null;
  parent_verified: boolean | null;
  teacher_email: string | null;
  country_id: bigint | null;
  country_name: string | null;
  grade_id: bigint | null;
  grade_name: string | null;
  city_id: bigint | null;
  city_name: string | null;
  school_id: bigint | null;
  school_name: string | null;
  daily_notification: boolean | null;
  daily_goal: string | null;
  streak_goal: string | null;
}

const num = (v: bigint | null | undefined) => (v == null ? null : Number(v));
const named = (id: bigint | null, name: string | null) => (id == null ? null : { id: Number(id), name: name ?? `#${id}` });

/**
 * App Users (students and teachers) in the admin panel: the details page, editing, suspending, the sign-in help
 * actions and deleting. The list and its filters are the records resource `app_users` (admin/records/defs/people.ts).
 *
 * The app's own rules and flows are reused, so an admin edit can't store what the app would refuse: the profile fields
 * are checked as in PATCH /me (only what changed, user names unique), emails are sent with the app's templates and
 * links, and deleting is the app's anonymisation (never a hard delete). Unregistered guests are not app users (the
 * list hides them and the API deletes them within about half an hour); a guest that registered is a normal account.
 */
@Injectable()
export class AppUsersService {
  private readonly logger = new Logger('AdminAppUsers');

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly passwordReset: PasswordResetService,
    private readonly signup: SignupService,
    private readonly deletion: AccountDeletionService,
    private readonly stripe: StripeCustomerService,
    private readonly guests: GuestAccountsRepository,
    private readonly subscriptions: SubscriptionManageService,
    private readonly checkout: CheckoutService,
    private readonly emails: NotificationEmailsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ------------------------------------------------------------------ details

  async get(id: bigint) {
    const r = await this.row(this.prisma, id);
    if (!r) throw new NotFoundException('App user not found');
    const today = dayOf(new Date());
    const { state, suspension } = stateOf(
      { status: r.status, activated: r.activated, isBlacklisted: r.is_blacklisted, suspendUntil: r.suspend_until },
      today,
    );
    const [google, guest, sessions, streak, renewal] = await Promise.all([
      this.googleLinked(id),
      this.guests.byAccount(this.prisma, id).catch(() => null),
      this.activeSessions(id),
      state === 'deleted' ? Promise.resolve(null) : currentStreakOf(this.prisma, id).catch(() => null),
      this.subscriptions.renewalOf(id),
    ]);
    return {
      id: Number(r.id),
      email: r.email,
      state,
      suspension,
      status: r.status ?? ACCOUNT_STATUS.regular,
      activated: !!r.activated,
      roleId: num(r.role_id),
      role: named(r.role_id, r.role_name),
      appLanguageId: num(r.app_language_id),
      appLanguage: named(r.app_language_id, r.language_name),
      hasProfile: r.profile_id != null,
      userName: r.user_name,
      firstName: r.first_name,
      lastName: r.last_name,
      phone: r.phone,
      parentPhone: r.parent_phone,
      parentEmail: r.parent_email,
      parentVerified: !!r.parent_verified,
      teacherEmail: r.teacher_email,
      countryId: num(r.country_id),
      country: named(r.country_id, r.country_name),
      gradeId: num(r.grade_id),
      grade: named(r.grade_id, r.grade_name),
      cityId: num(r.city_id),
      city: named(r.city_id, r.city_name),
      schoolId: num(r.school_id),
      school: named(r.school_id, r.school_name),
      notificationsAllowed: !!r.daily_notification,
      totalXp: r.total_xp ?? 0,
      premium: !!(r.payment_premium || r.learning_premium),
      learningPremium: !!r.learning_premium,
      paymentPremium: !!r.payment_premium,
      // The subscription that will be charged again: suspending asks what happens to it.
      renewal,
      currentStreak: streak?.current ?? 0,
      dailyGoal: dailyGoalOf(r.daily_goal),
      streakGoal: streakGoalOf(r.streak_goal),
      signInMethods: state === 'deleted' ? [] : signInMethods(r.password_source, google),
      activeSessions: sessions,
      loginCount: r.login_count ?? 0,
      lastSignInAt: r.last_sign_in_at,
      joinedAsGuest: !!guest?.converted_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  // ------------------------------------------------------------------ edit

  /**
   * Saves the changed fields of the edit form: the login email, role (Student or Teacher), app language and the
   * profile (as PATCH /me checks it). Only the fields that really changed are checked and written, so old data the
   * Rails app accepted never blocks saving another field. A new email signs the user out everywhere.
   */
  async update(id: bigint, body: Record<string, unknown>) {
    const errors: FieldErrors = {};
    const add = (field: string, message: string) => (errors[field] ??= []).push(message);

    const text: Partial<Record<TextField, string | null>> = {};
    for (const field of EDITABLE_TEXT) {
      const t = textInput(body[field]);
      if (t.error) add(field, t.error);
      else if (t.value !== undefined) text[field] = t.value;
    }
    const place: { countryId?: number; gradeId?: number; cityId?: number | null; schoolId?: number | null } = {};
    for (const field of EDITABLE_PLACE) {
      const v = idInput(body[field], field === 'cityId' || field === 'schoolId');
      if (v.error) add(field, v.error);
      else if (v.value !== undefined) (place as Record<string, number | null>)[field] = v.value;
    }
    const roleIn = idInput(body.roleId, false);
    if (roleIn.error) add('roleId', roleIn.error);
    const languageIn = idInput(body.appLanguageId, false);
    if (languageIn.error) add('appLanguageId', languageIn.error);
    let email: string | undefined;
    if (body.email !== undefined) {
      const parsed = emailField('email address').safeParse(body.email ?? '');
      if (!parsed.success) add('email', parsed.error.issues[0].message);
      else email = parsed.data;
    }
    throwIfErrors(errors);

    let old: { email: string; name: string } | null = null;
    const changed = await this.prisma.$transaction(async (tx) => {
      const current = await this.row(tx, id, true);
      if (!current) throw new NotFoundException('App user not found');
      if (current.status === ACCOUNT_STATUS.deleted) baseError('A deleted account cannot be edited.');
      const fields = new Set<string>();
      const accountSets: Prisma.Sql[] = [];

      // Login email
      if (email !== undefined && email !== current.email.trim().toLowerCase()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-email:${email}`}))`;
        const [clash] = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM accounts WHERE LOWER(email) = ${email} AND id <> ${id} LIMIT 1`;
        if (clash) add('email', 'Another account already uses this email address');
        else {
          accountSets.push(Prisma.sql`email = ${email}`);
          old = { email: current.email, name: current.user_name?.trim() || 'there' };
          fields.add('email');
        }
      }
      // Role: the app roles only
      if (roleIn.value != null && roleIn.value !== num(current.role_id)) {
        const [role] = await tx.$queryRaw<{ name: string }[]>`SELECT name FROM roles WHERE id = ${roleIn.value}`;
        if (!role || !SIGNUP_ROLES[role.name.trim().toLowerCase()]) add('roleId', 'Choose Student or Teacher');
        else {
          accountSets.push(Prisma.sql`role_id = ${roleIn.value}`);
          fields.add('roleId');
        }
      }
      if (languageIn.value != null && languageIn.value !== num(current.app_language_id)) {
        const [language] = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM bx_block_language_options_languages WHERE id = ${languageIn.value}`;
        if (!language) add('appLanguageId', 'Choose a valid language');
        else {
          accountSets.push(Prisma.sql`app_language_id = ${languageIn.value}`);
          fields.add('appLanguageId');
        }
      }

      // Profile: the same rules as PATCH /me
      const ownEmail = email ?? current.email;
      const texts = textChanges(
        {
          userName: current.user_name, firstName: current.first_name, lastName: current.last_name, phone: current.phone,
          parentPhone: current.parent_phone, parentEmail: current.parent_email, teacherEmail: current.teacher_email,
        },
        text,
        ownEmail,
      );
      for (const [field, list] of Object.entries(texts.errors)) for (const m of list) add(field, m);
      const before: Place = { countryId: num(current.country_id), gradeId: num(current.grade_id), cityId: num(current.city_id), schoolId: num(current.school_id) };
      const places = placeChanges(before, place, await placeFacts(tx, before, place));
      for (const [field, list] of Object.entries(places.errors)) for (const m of list) add(field, m);
      const profileChanges = Object.keys(texts.changes).length > 0 || places.place !== null;
      if (profileChanges && current.profile_id == null) add('base', 'This user has not completed the sign-up profile yet, so the profile cannot be edited.');
      throwIfErrors(errors);

      const c = texts.changes;
      if (c.userName) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-username:${c.userName.toLowerCase()}`}))`;
        if (await this.accounts.userNameTaken(tx, c.userName, id)) {
          const suggestion = await this.accounts.suggestUserName(tx, c.userName, id);
          throwIfErrors({ userName: [`This user name is taken. Try "${suggestion}".`] });
        }
      }
      const profileSets: Prisma.Sql[] = [];
      for (const field of EDITABLE_TEXT) {
        if (c[field] === undefined) continue;
        profileSets.push(Prisma.sql`${Prisma.raw(PROFILE_COLUMN[field])} = ${c[field]}`);
        fields.add(field);
      }
      if (c.userName) profileSets.push(Prisma.sql`display_name = ${c.userName}`);
      if (fields.has('parentPhone') || fields.has('parentEmail')) profileSets.push(Prisma.sql`parent_verified = false`);
      if (places.place) {
        const n = places.place;
        const names = await placeNames(tx, n);
        profileSets.push(
          Prisma.sql`country_id = ${n.countryId}, country = ${names.country}, app_country_id = ${n.countryId}`,
          Prisma.sql`category_id = ${n.gradeId}, grade = ${names.grade}`,
          Prisma.sql`city_id = ${n.cityId}, city = ${names.city}`,
          Prisma.sql`school_id = ${n.schoolId}, school = ${names.school}`,
        );
        for (const k of EDITABLE_PLACE) if (n[k] !== before[k]) fields.add(k);
      }
      if (profileSets.length) {
        await tx.$executeRaw`UPDATE bx_block_profile_profiles SET ${Prisma.join(profileSets, ', ')}, updated_at = now() WHERE id = ${current.profile_id}`;
      }
      if (accountSets.length) {
        await tx.$executeRaw`UPDATE accounts SET ${Prisma.join(accountSets, ', ')}, updated_at = now() WHERE id = ${id}`;
      }
      if (fields.has('email')) {
        // The old address's sessions and links end: the next sign-in is with the new email.
        if (await this.tokensReady()) {
          await this.tokens.revokeAllSessions(tx, id, 'email_changed_by_admin');
          for (const purpose of ['email_verification', 'password_reset', 'email_change'] as const) await this.tokens.revokeOpen(tx, id, purpose, 'email_changed_by_admin');
        }
      }
      return fields;
    });
    await this.tellOldAddress(id, old, email);
    if ([...changed].some((f) => STRIPE_FIELDS.has(f))) this.stripe.syncLater(id);
    if (changed.size) this.logger.log(`App user ${id} edited by an admin: ${[...changed].join(', ')}`);
    return { ...(await this.get(id)), changed: [...changed] };
  }

  /** The old address hears that it no longer signs in, as when the student changes it. An address that was never verified gets nothing.
   * New with db change 038. */
  private async tellOldAddress(id: bigint, old: { email: string; name: string } | null, email: string | undefined) {
    if (!old || !email || !(await this.emails.ready())) return;
    const [a] = await this.prisma.$queryRaw<{ activated: boolean | null }[]>`SELECT activated FROM accounts WHERE id = ${id}`;
    if (a?.activated) await this.emails.deliver({ template: 'email-changed', accountId: id, to: old.email, values: { name: old.name, detail: maskEmail(email) } });
  }

  // ------------------------------------------------------------------ suspend / reactivate

  /**
   * Suspends until a day (that day included) or until reactivated, and ends every session at once. A suspended student cannot switch a
   * renewal off, so the admin decides it here (`renewal`): `off` keeps the paid time and charges nothing more. The suspension never waits for Stripe.
   */
  async suspend(id: bigint, body: unknown, adminId: bigint) {
    const today = dayOf(new Date());
    const input = suspensionInput(body, today);
    const renews = await this.subscriptions.renewalOf(id);
    const choice = (body as { renewal?: unknown } | null)?.renewal;
    throwIfErrors({ ...input.errors, ...(renews && choice !== 'off' && choice !== 'keep' ? { renewal: ['This user has a subscription that renews: choose what happens to it'] } : {}) });
    const off = !!renews && choice === 'off';
    const emailIds = await this.prisma.$transaction(async (tx) => {
      // The subscription before the account: the order in which news from Stripe takes them, so that the two never wait for each other.
      if (off) await this.subscriptions.requestOff(tx, id, adminId, 'account_blocked');
      const current = await this.row(tx, id, true);
      if (!current) throw new NotFoundException('App user not found');
      if (current.status === ACCOUNT_STATUS.deleted) baseError('A deleted account cannot be suspended.');
      if (renews) await recordAudit(tx, { actor: { type: 'admin', id: adminId }, action: off ? 'account_blocked.renewal_off' : 'account_blocked.renewal_kept', accountId: id, target: { type: 'account', id }, after: { until: input.until } });
      if (input.until) {
        await tx.$executeRaw`UPDATE accounts SET status = ${ACCOUNT_STATUS.regular}, suspend_until = ${input.until}::date, updated_at = now() WHERE id = ${id}`;
      } else {
        await tx.$executeRaw`UPDATE accounts SET status = ${ACCOUNT_STATUS.suspended}, suspend_until = NULL, updated_at = now() WHERE id = ${id}`;
      }
      await this.endSessions(tx, id, 'suspended_by_admin');
      if (!current.activated) return [];
      const detail = input.until ? `You can’t sign in until ${dayText(`${input.until}T00:00:00Z`)}. The day after, your account opens again by itself.` : 'You can’t sign in until the Tedix team opens your account again.';
      return this.emails.enqueue(tx, [{ template: 'account-suspended', accountId: id, values: { detail } }]);
    });
    await this.emails.sendNow(emailIds);
    this.logger.log(`App user ${id} suspended by an admin ${input.until ? `until ${input.until}` : 'until reactivated'}`);
    await this.checkout.closePage(id).catch((e: unknown) => this.logger.warn(`Payment page of ${id} closes by itself: ${(e as Error).message}`));
    const done = !off || (await this.subscriptions.performRequested(id));
    return { ...(await this.get(id)), ...(done ? {} : { renewalWarning: 'Stripe did not answer. The user is suspended, and the renewal is switched off as soon as Stripe answers.' }) };
  }

  /** Lifts every kind of suspension (the status, the end day and the old admin's blacklist). A renewal that was switched off stays off. */
  async reactivate(id: bigint) {
    const emailIds = await this.prisma.$transaction(async (tx) => {
      await this.subscriptions.withdrawRequest(tx, id);
      const current = await this.row(tx, id, true);
      if (!current) throw new NotFoundException('App user not found');
      const { state } = stateOf(
        { status: current.status, activated: current.activated, isBlacklisted: current.is_blacklisted, suspendUntil: current.suspend_until },
        dayOf(new Date()),
      );
      if (state === 'deleted') baseError('A deleted account cannot be reactivated.');
      if (state !== 'suspended') baseError('This account is not suspended.');
      await tx.$executeRaw`UPDATE accounts SET status = ${ACCOUNT_STATUS.regular}, suspend_until = NULL, is_blacklisted = false, updated_at = now() WHERE id = ${id}`;
      // Rails keeps a black_list_users row while is_blacklisted is on (Account#set_black_listed_user).
      if (current.is_blacklisted) await tx.$executeRaw`DELETE FROM black_list_users WHERE account_id = ${id}`;
      // A suspension email that still waits is no longer true.
      if (!(await this.emails.ready())) return [];
      await tx.$executeRaw`UPDATE notification_emails SET status = 'cancelled', updated_at = now() WHERE account_id = ${id} AND template = 'account-suspended' AND status = 'pending'`;
      return current.activated ? this.emails.enqueue(tx, [{ template: 'account-reactivated', accountId: id, values: { url: appPages(this.env.app.webUrl).home } }]) : [];
    });
    await this.emails.sendNow(emailIds);
    this.logger.log(`App user ${id} reactivated by an admin`);
    return this.get(id);
  }

  // ------------------------------------------------------------------ sign-in help

  /** Ends every session of the user (all devices); they sign in again. */
  async signOutEverywhere(id: bigint) {
    const current = await this.usable(id, 'sign out');
    await this.tokens.ensureReady();
    await this.endSessions(this.prisma, current.id, 'signed_out_by_admin');
    return this.get(id);
  }

  /** Emails the user a password reset link (verified, enabled accounts; Google-only accounts set a password this way). */
  async sendPasswordReset(id: bigint, client: ClientInfo) {
    const account = await this.usable(id, 'reset the password of');
    if (!account.activated) baseError('This email is not verified yet. Resend the verification email instead.');
    if (this.accounts.isDisabled(account)) baseError('This account is suspended. Reactivate it first.');
    const sent = await this.passwordReset.sendLink(account, client);
    if (!sent) baseError('The email could not be sent right now. Try again in a few minutes.');
    return { ...(await this.get(id)), message: `A password reset link was sent to ${account.email}.` };
  }

  /** Emails a new verification link to an account that signed up but never verified the email. */
  async resendVerification(id: bigint, client: ClientInfo) {
    const account = await this.usable(id, 'verify');
    if (account.activated) baseError('This email is already verified.');
    if (this.accounts.isDisabled(account)) baseError('This account is suspended. Reactivate it first.');
    const result = await this.signup.sendVerificationLink(account, client);
    if (result === 'expired') baseError('This guest sign-up has expired; the user can sign up again.');
    if (result === 'not_sent') baseError('The email could not be sent right now. Try again in a few minutes.');
    return { ...(await this.get(id)), message: `A verification link was sent to ${account.email}.` };
  }

  // ------------------------------------------------------------------ delete

  /** The app's account deletion (anonymisation): personal data removed for good, history kept without a name. */
  async remove(id: bigint) {
    const current = await this.row(this.prisma, id);
    if (!current) throw new NotFoundException('App user not found');
    if (current.status === ACCOUNT_STATUS.deleted) baseError('This account is already deleted.');
    await this.deletion.deleteByAdmin(id);
    return this.get(id);
  }

  // ------------------------------------------------------------------ helpers

  private async row(db: Tx | PrismaService, id: bigint, lock = false): Promise<DetailRow | null> {
    // Holding the account row: one admin change of an account at a time (and none during the user's own deletion).
    if (lock) await db.$queryRaw`SELECT id FROM accounts WHERE id = ${id} FOR UPDATE`;
    const rows = await db.$queryRaw<DetailRow[]>`
      SELECT a.id, a.email, a.role_id, r.name AS role_name, a.app_language_id, l.name AS language_name, a.status, a.activated,
             a.is_blacklisted, to_char(a.suspend_until, 'YYYY-MM-DD') AS suspend_until, a.password_source, a.total_xp,
             a.learning_premium, a.payment_premium, a.login_count, a.last_sign_in_at, a.created_at, a.updated_at,
             p.id AS profile_id, p.user_name, p.first_name, p.last_name, p.phone, p.parent_phone, p.parent_email, p.parent_verified,
             p.teacher_email, p.country_id, c.name AS country_name, p.category_id AS grade_id, g.name AS grade_name,
             p.city_id, ci.name AS city_name, p.school_id, s.name AS school_name, p.daily_notification, p.daily_goal, p.streak_goal
      FROM accounts a
      LEFT JOIN LATERAL (SELECT * FROM bx_block_profile_profiles WHERE account_id = a.id ORDER BY id LIMIT 1) p ON true
      LEFT JOIN roles r ON r.id = a.role_id
      LEFT JOIN bx_block_language_options_languages l ON l.id = a.app_language_id
      LEFT JOIN account_block_countries c ON c.id = p.country_id
      LEFT JOIN categories g ON g.id = p.category_id
      LEFT JOIN account_block_cities ci ON ci.id = p.city_id
      LEFT JOIN account_block_schools s ON s.id = p.school_id
      WHERE a.id = ${id}`;
    return rows[0] ?? null;
  }

  /** The account for a sign-in action: it exists and is not deleted. */
  private async usable(id: bigint, verb: string) {
    const account = await this.accounts.findById(this.prisma, id);
    if (!account) throw new NotFoundException('App user not found');
    if (account.status === ACCOUNT_STATUS.deleted) baseError(`You cannot ${verb} a deleted account.`);
    return account;
  }

  private async endSessions(db: Tx | PrismaService, id: bigint, reason: string) {
    if (!(await this.tokensReady())) return;
    await this.tokens.revokeAllSessions(db, id, reason);
  }

  private async tokensReady(): Promise<boolean> {
    return this.tokens.ensureReady().then(() => true, () => false);
  }

  private async activeSessions(id: bigint): Promise<number> {
    if (!(await this.tokensReady())) return 0;
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(DISTINCT family_id)::int AS n FROM app_auth_tokens
      WHERE account_id = ${id} AND purpose = 'refresh' AND revoked_at IS NULL AND used_at IS NULL AND expires_at > now()`;
    return row?.n ?? 0;
  }

  private async googleLinked(id: bigint): Promise<boolean> {
    const [t] = await this.prisma.$queryRaw<{ ok: boolean }[]>`SELECT to_regclass('public.social_identities') IS NOT NULL AS ok`;
    if (!t?.ok) return false;
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM social_identities WHERE account_id = ${id} AND provider = 'google'`;
    return (row?.n ?? 0) > 0;
  }
}
