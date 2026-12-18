import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { LoginEffectsService } from '../accounts/login-effects.service';
import { SessionService } from '../accounts/session.service';
import { AppError } from '../common/app-error';
import { AppPrincipal } from '../common/app-auth.guard';
import { ClientInfo } from '../common/client-info';
import { personNameField } from '../common/fields';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { AccessTokenService } from '../tokens/access-token.service';
import { AuthTokensService } from '../tokens/auth-tokens.service';
import { SignupTokenService } from '../tokens/signup-token.service';
import { GuestAccountsRepository } from '../guest/guest-accounts.repository';
import { GuestService } from '../guest/guest.service';
import { googleLinkSchema, googleSignInSchema } from './auth.schemas';
import { GoogleIdentity, GoogleIdTokenService } from './google-id-token.service';

const firstName = personNameField('First name');
const lastName = personNameField('Last name');

/**
 * "Sign in with Google" (web). The app sends the Google ID token; the account is found by its linked
 * Google id first (Rails' social_identities), then by the Google-verified email:
 * - a verified account with a profile: signed in (linked first when found by email; see `link` rules);
 * - a new user, a sign-up still waiting for email verification, or an account without a profile:
 *   `profile_required` with a sign-up token for POST /signup/google/complete. Nothing is created or
 *   changed until the user confirms the profile, and a pending sign-up's details are only prefilled.
 */
@Injectable()
export class GoogleAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly google: GoogleIdTokenService,
    private readonly tokens: AuthTokensService,
    private readonly access: AccessTokenService,
    private readonly signupTokens: SignupTokenService,
    private readonly sessions: SessionService,
    private readonly loginEffects: LoginEffectsService,
    private readonly rate: RateLimiterService,
    private readonly guests: GuestAccountsRepository,
    private readonly guest: GuestService,
  ) {}

  async signIn(input: z.output<typeof googleSignInSchema>, client: ClientInfo) {
    this.access.secret();
    this.google.clientId();
    await this.tokens.ensureReady();
    this.rate.hit([[RATE_RULES.googlePerIp, client.ip]], 'Too many sign-in attempts. Please wait and try again.');
    const google = await this.google.verify(input.idToken);
    await this.accounts.ensureSocialIdentities(this.prisma);
    const guestId = await this.guests.fromToken(this.prisma, input.guestToken);
    let existingAccountId: bigint | null = null;

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-signup:${google.email}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-google:${google.googleId}`}))`;
      const linked = await this.accounts.findByGoogleId(tx, google.googleId, true);
      const account = linked ?? (await this.accounts.findByEmail(tx, google.email, true));
      if (account && this.accounts.isDisabled(account)) throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is suspended. Contact support.');
      // Guest Flow: this Google account already has a Tedix account. Nothing changes until the student chooses to log in
      // (loginExisting); then the guest is given up after the sign-in (its progress is never added to the account).
      if (guestId && account?.activated && account.id !== guestId && !input.loginExisting) {
        throw new AppError(409, 'ACCOUNT_ALREADY_EXISTS', 'You already have an account with this Google account. Log in instead (your guest progress is not added to it).');
      }
      if (account?.activated) existingAccountId = account.id;

      if (account?.activated && !linked) {
        // Linking by email is safe only where Google is authoritative for the address (Gmail, Google Workspace):
        // otherwise the Google account may not belong to whoever owns the email today.
        if (!google.emailAuthoritative) {
          throw new AppError(
            409,
            'GOOGLE_LINK_NEEDS_PASSWORD',
            'An account with this email already exists. Sign in with your email and password, then link Google from your account.',
          );
        }
        await this.accounts.linkGoogle(tx, account.id, google.googleId);
      }

      const profile = account ? await this.accounts.profileForSignup(tx, account.id) : null;
      if (account?.activated && profile?.complete) {
        await this.loginEffects.apply(tx, account);
        const fresh = (await this.accounts.findById(tx, account.id))!;
        return { status: 'signed_in' as const, session: await this.sessions.start(tx, fresh, input.rememberMe, client) };
      }

      // The profile screen comes next. Nothing about the account changes yet.
      const values = profile?.values ?? null;
      const token = this.signupTokens.issueGoogle({ email: google.email, googleId: google.googleId });
      const nameBase = values?.userName ?? google.email.split('@')[0];
      return {
        status: 'profile_required' as const,
        signupToken: token.token,
        signupTokenExpiresAt: token.expiresAt.toISOString(),
        email: google.email,
        suggestedUserName: await this.accounts.suggestUserName(tx, nameBase, account?.id ?? null),
        prefill: prefillOf(values, google),
      };
    });
    // The student chose to log in to the existing account: the guest is given up afterwards (a separate step).
    if (guestId && input.loginExisting && existingAccountId) await this.guest.discardAfterLogin(input.guestToken, existingAccountId);
    return result;
  }

  /** Links a Google account to the signed-in user (e.g. after GOOGLE_LINK_NEEDS_PASSWORD). */
  async link(principal: AppPrincipal, input: z.output<typeof googleLinkSchema>) {
    this.google.clientId();
    this.rate.hit([[RATE_RULES.googlePerIp, `link:${principal.accountId}`]], 'Too many attempts. Please wait and try again.');
    const google = await this.google.verify(input.idToken);
    await this.accounts.ensureSocialIdentities(this.prisma);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-google:${google.googleId}`}))`;
      const owner = await this.accounts.findByGoogleId(tx, google.googleId);
      if (owner && owner.id !== principal.accountId) {
        throw new AppError(409, 'GOOGLE_ACCOUNT_IN_USE', 'This Google account is already linked to another Tedix account.');
      }
      if (!owner) await this.accounts.linkGoogle(tx, principal.accountId, google.googleId);
      return { linked: true as const, googleEmail: google.email };
    });
  }
}

type ProfileValues = NonNullable<Awaited<ReturnType<AccountsRepository['profileForSignup']>>>['values'];

/** The pending sign-up's own details first; for a new user, the names from Google when they fit the profile rules. */
function prefillOf(values: ProfileValues | null, google: GoogleIdentity) {
  const fit = (schema: typeof firstName, v: string | null) => {
    const r = v ? schema.safeParse(v) : null;
    return r?.success ? (r.data ?? null) : null;
  };
  return {
    userName: values?.userName ?? null,
    firstName: values?.firstName ?? fit(firstName, google.givenName),
    lastName: values?.lastName ?? fit(lastName, google.familyName),
    roleId: values?.roleId ?? null,
    countryId: values?.countryId ?? null,
    gradeId: values?.gradeId ?? null,
    cityId: values?.cityId ?? null,
    schoolId: values?.schoolId ?? null,
    studentPhone: values?.studentPhone ?? null,
    parentPhone: values?.parentPhone ?? null,
    parentEmail: values?.parentEmail ?? null,
    teacherEmail: values?.teacherEmail ?? null,
    appLanguageId: values?.appLanguageId ?? null,
    notificationsAllowed: values?.notificationsAllowed ?? false,
  };
}
