import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { z } from 'zod';
import { hashPassword } from '../../admin/auth/password';
import { AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/env.module';
import { MailService } from '../../mail/mail.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountRow, AccountsRepository } from '../accounts/accounts.repository';
import { DefaultUnitService } from '../accounts/default-unit.service';
import { LoginEffectsService } from '../accounts/login-effects.service';
import { SessionService } from '../accounts/session.service';
import { appLink, requireWebUrl } from '../common/app-links';
import { AppError, FieldErrors } from '../common/app-error';
import { ClientInfo } from '../common/client-info';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { SIGNUP_ROLES } from '../master-data/master-data.service';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { SignupTokenService } from '../tokens/signup-token.service';
import { GuestAccountsRepository } from '../guest/guest-accounts.repository';
import { isGuestEmail } from '../guest/guest.rules';
import { passwordVersion, TOKEN_POLICY } from '../tokens/token-policy';
import { completeGoogleSignupSchema, completeSignupSchema, resendVerificationSchema, startSignupSchema, verifyEmailSchema } from './signup.schemas';

type StartInput = z.output<typeof startSignupSchema>;
/** The profile of screen 2: email sign-up and Google sign-up send the same fields. */
type CompleteInput = z.output<typeof completeSignupSchema> | z.output<typeof completeGoogleSignupSchema>;
type CompleteGoogleInput = z.output<typeof completeGoogleSignupSchema>;

/**
 * How an account is written: an email sign-up (not verified until the link), or a Google sign-up
 * (verified by Google, no usable password: Rails' `SocialAccount` / `social_auto`).
 */
const EMAIL_ACCOUNT = { activated: false, type: 'EmailAccount', passwordSource: 'user_set' } as const;
const GOOGLE_ACCOUNT = { activated: true, type: 'SocialAccount', passwordSource: 'social_auto' } as const;
type AccountKind = typeof EMAIL_ACCOUNT | typeof GOOGLE_ACCOUNT;

const RESEND_MESSAGE = "If this email is waiting for verification, we've sent a new link. Check your inbox and spam folder.";

/**
 * Two-screen sign-up without unfinished accounts:
 * 1. start: checks the email and password, answers an encrypted sign-up token (no account yet);
 * 2. complete: creates the account (not verified) with its profile, then emails a verification link;
 * 3. verify-email: the link verifies the account and signs the user in.
 * Signing up again with an email that is waiting for verification replaces that pending sign-up
 * (and its old link). Verified emails can't be signed up again.
 */
@Injectable()
export class SignupService {
  private readonly logger = new Logger('AppSignup');

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly tokens: AuthTokensService,
    private readonly access: AccessTokenService,
    private readonly signupTokens: SignupTokenService,
    private readonly sessions: SessionService,
    private readonly loginEffects: LoginEffectsService,
    private readonly defaultUnit: DefaultUnitService,
    private readonly mail: MailService,
    private readonly rate: RateLimiterService,
    private readonly guests: GuestAccountsRepository,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly notifications: NotificationsService,
  ) {}

  async start(input: StartInput, client: ClientInfo) {
    this.access.secret();
    this.rate.hit([[RATE_RULES.signupStartPerIp, client.ip]]);
    if (isGuestEmail(input.email)) throw new AppError(422, 'VALIDATION_FAILED', 'Enter a valid email address', { email: ['Enter a valid email address'] });
    const existing = await this.accounts.findByEmail(this.prisma, input.email);
    if (existing?.activated) throw emailRegistered();
    const passwordHash = await hashPassword(input.password);
    const token = this.signupTokens.issue({ email: input.email, passwordHash });
    return {
      signupToken: token.token,
      signupTokenExpiresAt: token.expiresAt.toISOString(),
      email: input.email,
      suggestedUserName: await this.accounts.suggestUserName(this.prisma, input.email.split('@')[0], existing?.id ?? null),
    };
  }

  async complete(input: CompleteInput, client: ClientInfo) {
    this.access.secret();
    requireWebUrl(this.env);
    await this.tokens.ensureReady();
    this.rate.hit([[RATE_RULES.signupCompletePerIp, client.ip]]);
    const signup = this.signupTokens.read(input.signupToken);
    if (!signup) {
      throw new AppError(400, 'SIGNUP_TOKEN_INVALID', 'Your sign-up session has expired. Please start again.', { signupToken: ['Start the sign-up again'] });
    }
    const email = signup.email;
    const refs = await this.checkReferences(input, email);
    const guestId = await this.guests.fromToken(this.prisma, input.guestToken);

    const result = await this.prisma.$transaction(async (tx) => {
      // One sign-up per email at a time (double taps, two devices).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-signup:${email}`}))`;
      const existing = await this.accounts.findByEmail(tx, email, true);
      if (existing?.activated) throw emailRegistered();
      // Guest Flow: the guest account becomes this account (still checked under its lock: it may have expired meanwhile).
      const guest = guestId && guestId !== existing?.id ? await this.guests.live(tx, guestId, true) : null;
      const keep = guest ? guest.account_id : (existing?.id ?? null);
      if (await this.accounts.userNameTaken(tx, input.userName, keep)) {
        const suggestion = await this.accounts.suggestUserName(tx, input.userName, keep);
        throw new AppError(409, 'USER_NAME_TAKEN', `This user name is taken. Try "${suggestion}".`, { userName: [`This user name is taken. Try "${suggestion}".`] });
      }
      let accountId: bigint;
      if (guest) {
        if (existing) await this.retirePending(tx, existing);
        accountId = await this.takeOverGuest(tx, guest.account_id, email, signup.passwordHash, input, refs, client, 'email');
        await this.guests.markConversionStarted(tx, accountId);
      } else {
        accountId = existing ? await this.updatePending(tx, existing, signup.passwordHash, input, refs, client) : await this.insertAccount(tx, email, signup.passwordHash, input, refs, client);
      }
      const account = (await this.accounts.findById(tx, accountId))!;
      const link = await this.tokens.issueOneTime(tx, accountId, 'email_verification', account.password_digest, client, undefined, await this.guestLinkExpiry(tx, accountId));
      return { account, link, guestKept: !!guest };
    });

    this.rate.record(RATE_RULES.emailCooldown, `verification:${email}`);
    this.rate.record(RATE_RULES.emailPerAddress, `verification:${email}`);
    const sent = await this.sendVerification(email, input.userName, result.link.token);
    const response = {
      email,
      verificationEmailSent: sent,
      resendAvailableInSeconds: RATE_RULES.emailCooldown.windowSeconds,
      ...(input.guestToken ? { guestProgressKept: result.guestKept } : {}),
    };
    // DEV ONLY, while SMTP is not set up: the FE can verify without the email (see env.ts).
    return this.env.app.exposeVerificationToken ? { ...response, verificationToken: result.link.token } : response;
  }

  async verifyEmail(input: z.output<typeof verifyEmailSchema>, client: ClientInfo) {
    this.access.secret();
    await this.tokens.ensureReady();
    this.rate.hit([[RATE_RULES.tokenCheckPerIp, client.ip]]);
    return this.prisma.$transaction(async (tx) => {
      // Lock order guest row → token → account, as the guest cleanup (which skips locked rows): a guest is never deleted
      // while its link is being opened, and a link opened in time always finishes.
      const peek = await this.tokens.checkOneTime(tx, input.token, 'email_verification');
      const guest = peek.row ? await this.guests.byAccount(tx, peek.row.account_id, true) : null;
      const check = await this.tokens.checkOneTime(tx, input.token, 'email_verification', true);
      if (!check.row) throw linkInvalid();
      const account = await this.accounts.findById(tx, check.row.account_id, true);
      if (!account) throw linkInvalid();
      if (account.activated) throw new AppError(409, 'EMAIL_ALREADY_VERIFIED', 'This email is already verified. Please sign in.');
      const guestExpired = !!guest && !guest.converted_at && (guest.delete_left ?? 0) <= 0;
      if (check.problem === 'expired' || guestExpired) throw new AppError(400, 'TOKEN_EXPIRED', 'This verification link has expired. Request a new verification email.');
      if (check.problem === 'used') throw new AppError(400, 'TOKEN_ALREADY_USED', 'This verification link was already used.');
      if (check.problem || check.row.password_version !== passwordVersion(account.password_digest)) {
        throw new AppError(400, 'TOKEN_INVALID', 'This link is no longer valid. Use the link in the latest email we sent you.');
      }
      if (this.accounts.isDisabled(account)) throw new AppError(403, 'ACCOUNT_DISABLED');
      await tx.$executeRaw`UPDATE accounts SET activated = true, password_source = 'user_set', updated_at = now() WHERE id = ${account.id}`;
      await this.tokens.markUsed(tx, check.row.id);
      await this.tokens.revokeOpen(tx, account.id, 'email_verification', 'verified');
      // A guest that signed up: now a real account, never deleted by the guest cleanup.
      if (guest) await this.guests.markConverted(tx, account.id, 'email');
      await this.welcome(tx, account.id);
      await this.loginEffects.apply(tx, account);
      const fresh = (await this.accounts.findById(tx, account.id))!;
      return this.sessions.start(tx, fresh, input.rememberMe, client);
    });
  }

  /**
   * Google sign-up, profile screen: the `signupToken` of POST /auth/google carries the checked Google
   * account. Creates the account verified (Google verified the email), or finishes a sign-up that was
   * waiting for email verification (its details stay as the user confirms them; its password is
   * replaced), or adds the profile to a verified account that has none. Links Google and signs in.
   */
  async completeGoogle(input: CompleteGoogleInput, client: ClientInfo) {
    this.access.secret();
    await this.tokens.ensureReady();
    this.rate.hit([[RATE_RULES.signupCompletePerIp, client.ip]]);
    const signup = this.signupTokens.readGoogle(input.signupToken);
    if (!signup) {
      throw new AppError(400, 'SIGNUP_TOKEN_INVALID', 'Your sign-up session has expired. Please sign in with Google again.', { signupToken: ['Sign in with Google again'] });
    }
    await this.accounts.ensureSocialIdentities(this.prisma);
    const { email, googleId } = signup;
    const refs = await this.checkReferences(input, email);
    // A password nobody knows (Rails' social_auto): password sign-in stays off until "Forgot password" sets one.
    const unusablePassword = await hashPassword(randomBytes(32).toString('base64url'));
    const guestId = await this.guests.fromToken(this.prisma, input.guestToken);

    return this.prisma.$transaction(async (tx) => {
      // Same locks, same order, as email sign-up and Google sign-in: one change per email and Google account at a time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-signup:${email}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-google:${googleId}`}))`;
      const linked = await this.accounts.findByGoogleId(tx, googleId, true);
      const existing = linked ?? (await this.accounts.findByEmail(tx, email, true));
      if (existing && this.accounts.isDisabled(existing)) throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is suspended. Contact support.');
      const profile = existing ? await this.accounts.profileForSignup(tx, existing.id) : null;
      // Guest Flow: the guest account becomes this account. Never merged into an existing account.
      const guest = guestId && guestId !== existing?.id ? await this.guests.live(tx, guestId, true) : null;
      if (guest && existing?.activated) throw accountExists();
      // Set up meanwhile (a double tap, or the email link was opened), or a verified account Google may not take over.
      if (existing?.activated && (profile?.complete || !linked)) {
        throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'This account is already set up. Please sign in.', { signupToken: ['This account is already set up. Please sign in.'] });
      }
      const keep = guest ? guest.account_id : (existing?.id ?? null);
      if (await this.accounts.userNameTaken(tx, input.userName, keep)) {
        const suggestion = await this.accounts.suggestUserName(tx, input.userName, keep);
        throw new AppError(409, 'USER_NAME_TAKEN', `This user name is taken. Try "${suggestion}".`, { userName: [`This user name is taken. Try "${suggestion}".`] });
      }
      let accountId: bigint;
      if (guest) {
        if (existing) await this.retirePending(tx, existing);
        accountId = await this.takeOverGuest(tx, guest.account_id, email, unusablePassword, input, refs, client, 'google');
      } else {
        accountId = !existing
          ? await this.insertAccount(tx, email, unusablePassword, input, refs, client, GOOGLE_ACCOUNT)
          : await this.updatePending(tx, existing, unusablePassword, input, refs, client, existing.activated ? 'profile' : 'google');
      }
      await this.accounts.linkGoogle(tx, accountId, googleId);
      // Verified by Google: a guest (this one, or one whose email sign-up was pending) is now a real account.
      await this.guests.markConverted(tx, accountId, 'google');
      await this.welcome(tx, accountId);
      const account = (await this.accounts.findById(tx, accountId, true))!;
      await this.loginEffects.apply(tx, account);
      const fresh = (await this.accounts.findById(tx, accountId))!;
      return this.sessions.start(tx, fresh, input.rememberMe, client);
    });
  }

  /** Same answer whether or not the email has a pending sign-up (no account discovery). */
  async resendVerification(input: z.output<typeof resendVerificationSchema>, client: ClientInfo) {
    this.access.secret();
    requireWebUrl(this.env);
    await this.tokens.ensureReady();
    this.rate.hit(
      [
        [RATE_RULES.emailPerIp, client.ip],
        [RATE_RULES.emailCooldown, `verification:${input.email}`],
        [RATE_RULES.emailPerAddress, `verification:${input.email}`],
      ],
      'Please wait before asking for another email.',
    );
    const account = await this.accounts.findByEmail(this.prisma, input.email);
    if (account && !account.activated && !this.accounts.isDisabled(account)) await this.sendVerificationLink(account, client);
    return { message: RESEND_MESSAGE, resendAvailableInSeconds: RATE_RULES.emailCooldown.windowSeconds };
  }

  /**
   * A new verification link by email (the older ones stop working) for an account that is not verified yet; the caller
   * checks that. A guest's link ends with the guest's deadline, and nothing is sent once that has passed ('expired').
   * Also used by the admin panel (App Users › Resend verification email).
   */
  async sendVerificationLink(account: AccountRow, client: ClientInfo): Promise<'sent' | 'not_sent' | 'expired'> {
    this.access.secret();
    requireWebUrl(this.env);
    await this.tokens.ensureReady();
    const expiresAt = await this.guestLinkExpiry(this.prisma, account.id);
    if (expiresAt && expiresAt.getTime() <= Date.now()) return 'expired';
    const link = await this.tokens.issueOneTime(this.prisma, account.id, 'email_verification', account.password_digest, client, undefined, expiresAt);
    const [profile] = await this.prisma.$queryRaw<{ user_name: string | null }[]>`SELECT user_name FROM bx_block_profile_profiles WHERE account_id = ${account.id} ORDER BY id LIMIT 1`;
    return (await this.sendVerification(account.email, profile?.user_name ?? null, link.token)) ? 'sent' : 'not_sent';
  }

  // ------------------------------------------------------------------ helpers

  /** Once for an account, when it can be used. */
  private welcome(tx: Prisma.TransactionClient, accountId: bigint) {
    return this.notifications.add(tx, [{ accountId, kind: 'welcome', key: `welcome:${accountId}`, data: {} }]);
  }

  private async sendVerification(email: string, name: string | null, token: string): Promise<boolean> {
    const sent = await this.mail.sendTemplate(email, 'verify-email', {
      name: name?.trim() || 'there',
      url: appLink(this.env, this.env.app.verifyEmailPath, token),
      validFor: `${TOKEN_POLICY.emailVerificationSeconds / 3600} hours`,
    });
    if (!sent) this.logger.warn(`Verification email to ${email} not sent; the user can ask again`);
    return sent;
  }

  /** Role, country, grade, city, school and language must exist and fit together. */
  private async checkReferences(input: CompleteInput, email: string) {
    const errors: FieldErrors = {};
    const add = (field: string, message: string) => (errors[field] ??= []).push(message);

    const roles = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`SELECT id, name FROM roles WHERE LOWER(name) IN ('student', 'teacher')`;
    const student = roles.find((r) => r.name.toLowerCase() === 'student');
    if (!student) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'The Student role is missing.');
    let roleId = student.id;
    if (input.roleId !== undefined) {
      const role = roles.find((r) => Number(r.id) === input.roleId);
      if (!role) add('roleId', 'Choose a valid role');
      else if (!SIGNUP_ROLES[role.name.toLowerCase()]?.signupEnabled) {
        throw new AppError(422, 'ROLE_NOT_AVAILABLE', `Sign-up as ${role.name} is not available yet.`, { roleId: [`Sign-up as ${role.name} is not available yet`] });
      } else roleId = role.id;
    }

    const [country] = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`SELECT id, name FROM account_block_countries WHERE id = ${input.countryId}`;
    if (!country) add('countryId', 'Choose a valid country');
    const [grade] = await this.prisma.$queryRaw<{ id: bigint; name: string; country_id: bigint }[]>`SELECT id, name, country_id FROM categories WHERE id = ${input.gradeId}`;
    if (!grade || (country && grade.country_id !== country.id)) add('gradeId', 'Choose a grade of the selected country');
    let city: { id: bigint; name: string; country_id: bigint } | undefined;
    if (input.cityId !== undefined) {
      [city] = await this.prisma.$queryRaw<{ id: bigint; name: string; country_id: bigint }[]>`SELECT id, name, country_id FROM account_block_cities WHERE id = ${input.cityId}`;
      if (!city || (country && city.country_id !== country.id)) add('cityId', 'Choose a city of the selected country');
    }
    let school: { id: bigint; name: string; city_id: bigint } | undefined;
    if (input.schoolId !== undefined) {
      [school] = await this.prisma.$queryRaw<{ id: bigint; name: string; city_id: bigint }[]>`SELECT id, name, city_id FROM account_block_schools WHERE id = ${input.schoolId}`;
      if (!school || (city && school.city_id !== city.id)) add('schoolId', 'Choose a school of the selected city');
    }
    const languages = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`SELECT id, name FROM bx_block_language_options_languages ORDER BY id`;
    let language = input.appLanguageId !== undefined ? languages.find((l) => Number(l.id) === input.appLanguageId) : undefined;
    if (input.appLanguageId !== undefined && !language) add('appLanguageId', 'Choose a valid language');
    language ??= languages.find((l) => l.name.toLowerCase() === this.env.app.defaultLanguageName.toLowerCase()) ?? languages[0];
    if (!language) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'No app language is set up.');
    if (input.parentEmail && input.parentEmail === email) add('parentEmail', 'Use the parent’s own email address, not yours');
    if (input.teacherEmail && input.teacherEmail === email) add('teacherEmail', 'Use the teacher’s own email address, not yours');

    if (Object.keys(errors).length) throw new AppError(422, 'VALIDATION_FAILED', Object.values(errors)[0][0], errors);
    return { roleId, country: country!, grade: grade!, city: city ?? null, school: school ?? null, languageId: language.id };
  }

  private profileValues(input: CompleteInput, refs: Awaited<ReturnType<SignupService['checkReferences']>>) {
    return {
      userName: input.userName,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      phone: input.studentPhone ?? null,
      parentPhone: input.parentPhone ?? null,
      parentEmail: input.parentEmail ?? null,
      teacherEmail: input.teacherEmail ?? null,
      notifications: input.notificationsAllowed,
    };
  }

  /**
   * A guest's verification link is valid until the guest's deadline (registration and verification must both happen in
   * it), never longer than a normal link. undefined for a normal account.
   */
  private async guestLinkExpiry(db: Prisma.TransactionClient | PrismaService, accountId: bigint): Promise<Date | undefined> {
    const deadline = await this.guests.deadline(db, accountId);
    if (!deadline) return undefined;
    return new Date(Math.min(deadline.getTime(), Date.now() + TOKEN_POLICY.emailVerificationSeconds * 1000));
  }

  /**
   * Another sign-up of the same email is still waiting for its link (another device, never verified) and a guest takes the
   * email over: that pending account's links and sessions end and its email is freed (replaced-<id>@deleted.invalid). A
   * pending guest is left to the guest cleanup (its deadline is now); any other pending account gets the Rails status
   * "deleted" (it could never sign in, so it has no progress). Nothing is deleted here.
   */
  private async retirePending(tx: Prisma.TransactionClient, pending: AccountRow): Promise<void> {
    if (pending.activated) throw emailRegistered();
    await this.tokens.revokeOpen(tx, pending.id, 'email_verification', 'replaced');
    await this.tokens.revokeAllSessions(tx, pending.id, 'replaced');
    const pendingGuest = await this.guests.byAccount(tx, pending.id, true);
    if (pendingGuest && !pendingGuest.converted_at) {
      await tx.$executeRaw`UPDATE app_guest_accounts SET delete_after = LEAST(delete_after, now()), device_id_hash = NULL WHERE account_id = ${pending.id}`;
      await tx.$executeRaw`UPDATE accounts SET email = ${`replaced-${pending.id}@deleted.invalid`}, updated_at = now() WHERE id = ${pending.id}`;
    } else {
      await tx.$executeRaw`UPDATE accounts SET email = ${`replaced-${pending.id}@deleted.invalid`}, status = 2, updated_at = now() WHERE id = ${pending.id}`;
    }
    this.logger.log(`Pending sign-up ${pending.id} replaced by a guest sign-up of the same email`);
  }

  /**
   * The guest account (locked by the caller) becomes the student's account: the email, the password (email) or Google, the
   * profile they entered, a leaderboard row. Its progress (XP, Shadows, sessions) simply stays: it is the same account. The
   * guest's sessions end (a new one starts with Google; with email after the link).
   */
  private async takeOverGuest(
    tx: Prisma.TransactionClient,
    guestId: bigint,
    email: string,
    passwordHash: string,
    input: CompleteInput,
    refs: Awaited<ReturnType<SignupService['checkReferences']>>,
    client: ClientInfo,
    mode: 'email' | 'google',
  ): Promise<bigint> {
    const guest = (await this.accounts.findById(tx, guestId, true))!;
    await tx.$executeRaw`UPDATE accounts SET email = ${email}, updated_at = now() WHERE id = ${guestId}`;
    return this.updatePending(tx, guest, passwordHash, input, refs, client, mode, true);
  }

  private async insertAccount(
    tx: Prisma.TransactionClient,
    email: string,
    passwordHash: string,
    input: CompleteInput,
    refs: Awaited<ReturnType<SignupService['checkReferences']>>,
    client: ClientInfo,
    kind: AccountKind = EMAIL_ACCOUNT,
  ) {
    const uniqueAuthId = await this.accounts.newUniqueAuthId(tx);
    let accountId: bigint;
    try {
      [{ id: accountId }] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, platform, unique_auth_id, password_source, login_count, created_at, updated_at)
        VALUES (${email}, ${passwordHash}, ${kind.activated}, ${kind.type}, ${refs.roleId}, ${refs.languageId}, 0, ${client.platform}, ${uniqueAuthId}, ${kind.passwordSource}, 0, now(), now())
        RETURNING id`;
    } catch (e) {
      // The unique email index: another request created it a moment ago.
      if ((e as { code?: string; meta?: { code?: string } }).meta?.code === '23505' || String((e as Error).message).includes('23505')) throw emailRegistered();
      throw e;
    }
    const p = this.profileValues(input, refs);
    const [{ id: profileId }] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO bx_block_profile_profiles (account_id, user_name, display_name, first_name, last_name, phone, parent_phone, parent_email, teacher_email,
        country_id, country, app_country_id, category_id, grade, city_id, city, school_id, school, daily_notification, created_at, updated_at)
      VALUES (${accountId}, ${p.userName}, ${p.userName}, ${p.firstName}, ${p.lastName}, ${p.phone}, ${p.parentPhone}, ${p.parentEmail}, ${p.teacherEmail},
        ${refs.country.id}, ${refs.country.name}, ${Number(refs.country.id)}, ${refs.grade.id}, ${refs.grade.name}, ${refs.city?.id ?? null}, ${refs.city?.name ?? null},
        ${refs.school?.id ?? null}, ${refs.school?.name ?? null}, ${p.notifications}, now(), now())
      RETURNING id`;
    await tx.$executeRaw`
      INSERT INTO bx_block_educational_gamification_main_leaderboards (account_id, ranking, created_at, updated_at)
      SELECT ${accountId}, COALESCE(MAX(ranking), 0) + 1, now(), now() FROM bx_block_educational_gamification_main_leaderboards`;
    await this.defaultUnit.apply(tx, profileId, Number(refs.country.id), Number(refs.grade.id));
    return accountId;
  }

  /**
   * Signing up again before verifying: the new details and password replace the pending ones.
   * `google`: the pending sign-up is finished with Google instead (verified, Rails' SocialAccount); its password,
   * chosen by whoever started that sign-up, is replaced so it can't be used. `profile`: a verified account
   * without a profile (Rails created Google accounts before their profile): only the profile and settings change.
   */
  private async updatePending(
    tx: Prisma.TransactionClient,
    account: AccountRow,
    passwordHash: string | null,
    input: CompleteInput,
    refs: Awaited<ReturnType<SignupService['checkReferences']>>,
    client: ClientInfo,
    mode: 'email' | 'google' | 'profile' = 'email',
    fromGuest = false,
  ) {
    if (mode === 'profile') {
      await tx.$executeRaw`
        UPDATE accounts SET role_id = ${refs.roleId}, app_language_id = ${refs.languageId}, platform = COALESCE(${client.platform}, platform), updated_at = now()
        WHERE id = ${account.id}`;
    } else if (mode === 'google') {
      await tx.$executeRaw`
        UPDATE accounts SET password_digest = ${passwordHash}, role_id = ${refs.roleId}, app_language_id = ${refs.languageId},
          platform = COALESCE(${client.platform}, platform), password_source = ${GOOGLE_ACCOUNT.passwordSource},
          activated = ${GOOGLE_ACCOUNT.activated}, type = ${GOOGLE_ACCOUNT.type}, updated_at = now()
        WHERE id = ${account.id}`;
    } else {
      await tx.$executeRaw`
        UPDATE accounts SET password_digest = ${passwordHash}, role_id = ${refs.roleId}, app_language_id = ${refs.languageId},
          platform = COALESCE(${client.platform}, platform), password_source = 'user_set', updated_at = now()
        WHERE id = ${account.id}`;
    }
    const p = this.profileValues(input, refs);
    const [profile] = await tx.$queryRaw<{ id: bigint; unitid: string | null }[]>`SELECT id, unitid FROM bx_block_profile_profiles WHERE account_id = ${account.id} ORDER BY id LIMIT 1`;
    let profileId: bigint;
    if (profile) {
      profileId = profile.id;
      await tx.$executeRaw`
        UPDATE bx_block_profile_profiles SET user_name = ${p.userName}, display_name = ${p.userName}, first_name = ${p.firstName}, last_name = ${p.lastName},
          phone = ${p.phone}, parent_phone = ${p.parentPhone}, parent_email = ${p.parentEmail}, teacher_email = ${p.teacherEmail},
          country_id = ${refs.country.id}, country = ${refs.country.name}, app_country_id = ${Number(refs.country.id)},
          category_id = ${refs.grade.id}, grade = ${refs.grade.name}, city_id = ${refs.city?.id ?? null}, city = ${refs.city?.name ?? null},
          school_id = ${refs.school?.id ?? null}, school = ${refs.school?.name ?? null}, daily_notification = ${p.notifications}, updated_at = now()
        WHERE id = ${profile.id}`;
    } else {
      [{ id: profileId }] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO bx_block_profile_profiles (account_id, user_name, display_name, first_name, last_name, phone, parent_phone, parent_email, teacher_email,
          country_id, country, app_country_id, category_id, grade, city_id, city, school_id, school, daily_notification, created_at, updated_at)
        VALUES (${account.id}, ${p.userName}, ${p.userName}, ${p.firstName}, ${p.lastName}, ${p.phone}, ${p.parentPhone}, ${p.parentEmail}, ${p.teacherEmail},
          ${refs.country.id}, ${refs.country.name}, ${Number(refs.country.id)}, ${refs.grade.id}, ${refs.grade.name}, ${refs.city?.id ?? null}, ${refs.city?.name ?? null},
          ${refs.school?.id ?? null}, ${refs.school?.name ?? null}, ${p.notifications}, now(), now())
        RETURNING id`;
    }
    // Only when the account has no leaderboard row yet. The check stays outside the MAX(): an aggregate
    // without GROUP BY returns one row even when its WHERE filters out every row, which inserted a
    // duplicate (unique index on account_id) on every second sign-up of a pending account.
    await tx.$executeRaw`
      INSERT INTO bx_block_educational_gamification_main_leaderboards (account_id, ranking, created_at, updated_at)
      SELECT ${account.id}, (SELECT COALESCE(MAX(ranking), 0) + 1 FROM bx_block_educational_gamification_main_leaderboards), now(), now()
      WHERE NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_main_leaderboards WHERE account_id = ${account.id})`;
    // A guest keeps its unit when it is in the country the student chose; otherwise the country's default unit.
    let unitFits = !!profile?.unitid;
    if (fromGuest && profile?.unitid) {
      const kept = /^\d+$/.test(profile.unitid) ? await this.defaultUnit.describe(tx, Number(profile.unitid)) : null;
      unitFits = !!kept && this.defaultUnit.inCountry(kept, Number(refs.country.id));
    }
    if (!unitFits) await this.defaultUnit.apply(tx, profileId, Number(refs.country.id), Number(refs.grade.id));
    if (mode !== 'profile') {
      // The pending account's earlier links and sessions end (its password changed).
      await this.tokens.revokeOpen(tx, account.id, 'email_verification', mode === 'google' ? 'google' : 'resignup');
      await this.tokens.revokeAllSessions(tx, account.id, mode === 'google' ? 'google' : 'resignup');
    }
    return account.id;
  }
}

const emailRegistered = () =>
  new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'This email is already registered. Please sign in.', { email: ['This email is already registered. Please sign in.'] });
const accountExists = () =>
  new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'You already have an account. Log in instead (your guest progress is not added to it).', {
    signupToken: ['You already have an account. Log in instead.'],
  });
const linkInvalid = () => new AppError(400, 'TOKEN_INVALID', 'This verification link is invalid. Request a new verification email.');
