import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsRepository } from '../accounts/accounts.repository';
import { AppError } from '../common/app-error';
import { RATE_RULES, RateLimiterService } from '../common/rate-limiter.service';
import { ProfileService } from '../profile/profile.service';
import { FieldErrors, Place, PlaceFacts, placeChanges, TEXT_FIELDS, TextField, textChanges } from './account.rules';
import { unknownFieldErrors, updateProfileSchema } from './account.schemas';
import { STRIPE_FIELDS, StripeCustomerService } from './stripe-customer.service';
import { dailyGoalKeyOf, dailyGoalOf, streakGoalKeyOf, streakGoalOf } from '../streak/streak.rules';

type Input = z.output<typeof updateProfileSchema>;

const COLUMN: Record<TextField, string> = {
  userName: 'user_name',
  firstName: 'first_name',
  lastName: 'last_name',
  phone: 'phone',
  parentPhone: 'parent_phone',
  parentEmail: 'parent_email',
  teacherEmail: 'teacher_email',
};

interface ProfileRow {
  id: bigint;
  account_email: string;
  user_name: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  parent_phone: string | null;
  parent_email: string | null;
  teacher_email: string | null;
  country_id: bigint | null;
  category_id: bigint | null;
  city_id: bigint | null;
  school_id: bigint | null;
  daily_notification: boolean | null;
  daily_goal: string | null;
  streak_goal: string | null;
  app_language_id: bigint | null;
}

const num = (v: bigint | null) => (v == null ? null : Number(v));

/**
 * PATCH /me: the Edit account form and the Settings switches. Only what changed is checked and written, in one
 * transaction holding the profile row. Rails' rules are kept: the user name stays unique (display_name follows it, the
 * leaderboards use it), the country, grade, city and school names are copied next to their ids, a new parent phone or
 * email resets the parent confirmation, and the Stripe customer is updated afterwards.
 */
@Injectable()
export class ProfileUpdateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly profile: ProfileService,
    private readonly stripe: StripeCustomerService,
    private readonly rate: RateLimiterService,
  ) {}

  async update(accountId: bigint, input: Input) {
    this.rate.hit([[RATE_RULES.profileUpdatePerAccount, String(accountId)]], 'Too many changes in a short time. Please wait a moment.');
    const changed = await this.prisma.$transaction(async (tx) => {
      const p = await this.load(tx, accountId);
      const text = textChanges(
        {
          userName: p.user_name, firstName: p.first_name, lastName: p.last_name, phone: p.phone,
          parentPhone: p.parent_phone, parentEmail: p.parent_email, teacherEmail: p.teacher_email,
        },
        Object.fromEntries(TEXT_FIELDS.map((f) => [f, input[f]])) as Partial<Record<TextField, string | null>>,
        p.account_email,
      );
      const current: Place = { countryId: num(p.country_id), gradeId: num(p.category_id), cityId: num(p.city_id), schoolId: num(p.school_id) };
      const place = placeChanges(current, input, await this.placeFacts(tx, current, input));
      const errors: FieldErrors = { ...unknownFieldErrors(input), ...text.errors, ...place.errors };
      let languageId: number | null = null;
      if (input.appLanguageId !== undefined && input.appLanguageId !== num(p.app_language_id)) {
        const [language] = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM bx_block_language_options_languages WHERE id = ${input.appLanguageId}`;
        if (!language) errors.appLanguageId = ['Choose a valid language'];
        else languageId = input.appLanguageId;
      }
      if (Object.keys(errors).length) throw new AppError(422, 'VALIDATION_FAILED', Object.values(errors)[0][0], errors);

      const c = text.changes;
      if (c.userName !== undefined && c.userName !== null) {
        // One owner per user name (two students choosing the same name at the same moment).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-username:${c.userName.toLowerCase()}`}))`;
        if (await this.accounts.userNameTaken(tx, c.userName, accountId)) {
          const suggestion = await this.accounts.suggestUserName(tx, c.userName, accountId);
          throw new AppError(409, 'USER_NAME_TAKEN', `This user name is taken. Try "${suggestion}".`, { userName: [`This user name is taken. Try "${suggestion}".`] });
        }
      }

      const sets: Prisma.Sql[] = [];
      const fields = new Set<string>();
      for (const field of TEXT_FIELDS) {
        if (c[field] === undefined) continue;
        sets.push(Prisma.sql`${Prisma.raw(COLUMN[field])} = ${c[field]}`);
        fields.add(field);
      }
      if (c.userName) sets.push(Prisma.sql`display_name = ${c.userName}`);
      if (fields.has('parentPhone') || fields.has('parentEmail')) sets.push(Prisma.sql`parent_verified = false`);
      if (place.place) {
        const n = place.place;
        const names = await this.placeNames(tx, n);
        sets.push(
          Prisma.sql`country_id = ${n.countryId}, country = ${names.country}, app_country_id = ${n.countryId}`,
          Prisma.sql`category_id = ${n.gradeId}, grade = ${names.grade}`,
          Prisma.sql`city_id = ${n.cityId}, city = ${names.city}`,
          Prisma.sql`school_id = ${n.schoolId}, school = ${names.school}`,
        );
        if (n.countryId !== current.countryId) fields.add('countryId');
        if (n.gradeId !== current.gradeId) fields.add('gradeId');
        if (n.cityId !== current.cityId) fields.add('cityId');
        if (n.schoolId !== current.schoolId) fields.add('schoolId');
      }
      if (input.notificationsAllowed !== undefined && input.notificationsAllowed !== p.daily_notification) {
        sets.push(Prisma.sql`daily_notification = ${input.notificationsAllowed}`);
        fields.add('notificationsAllowed');
      }
      // Goals: stored as the Rails enum values (the old app reads them too); a missing value counts as the default.
      if (input.dailyGoal !== undefined && input.dailyGoal !== dailyGoalOf(p.daily_goal)) {
        sets.push(Prisma.sql`daily_goal = ${dailyGoalKeyOf(input.dailyGoal)}`);
        fields.add('dailyGoal');
      }
      if (input.streakGoal !== undefined && input.streakGoal !== streakGoalOf(p.streak_goal)) {
        sets.push(Prisma.sql`streak_goal = ${streakGoalKeyOf(input.streakGoal)}`);
        fields.add('streakGoal');
      }
      if (sets.length) {
        await tx.$executeRaw`UPDATE bx_block_profile_profiles SET ${Prisma.join(sets, ', ')}, updated_at = now() WHERE id = ${p.id}`;
      }
      if (languageId != null) {
        await tx.$executeRaw`UPDATE accounts SET app_language_id = ${languageId}, updated_at = now() WHERE id = ${accountId}`;
        fields.add('appLanguageId');
      }
      return fields;
    });
    if ([...changed].some((f) => STRIPE_FIELDS.has(f))) this.stripe.syncLater(accountId);
    return { profile: await this.profile.me(accountId), changed: [...changed] };
  }

  private async load(tx: Prisma.TransactionClient, accountId: bigint): Promise<ProfileRow> {
    const [p] = await tx.$queryRaw<ProfileRow[]>`
      SELECT p.id, a.email AS account_email, p.user_name, p.first_name, p.last_name, p.phone, p.parent_phone, p.parent_email, p.teacher_email,
             p.country_id, p.category_id, p.city_id, p.school_id, p.daily_notification, p.daily_goal, p.streak_goal, a.app_language_id
      FROM accounts a JOIN bx_block_profile_profiles p ON p.account_id = a.id
      WHERE a.id = ${accountId}
      ORDER BY p.id LIMIT 1
      FOR UPDATE OF p`;
    if (!p) throw new AppError(404, 'NOT_FOUND', 'The account has no profile yet: complete the sign-up profile first.');
    return p;
  }

  /** The countries, grades, cities and schools the check needs (current and new ids). */
  private async placeFacts(tx: Prisma.TransactionClient, current: Place, input: z.output<typeof updateProfileSchema>): Promise<PlaceFacts> {
    const ids = (...values: Array<number | null | undefined>) => [...new Set(values.filter((v): v is number => typeof v === 'number'))];
    const countryIds = ids(current.countryId, input.countryId);
    const gradeIds = ids(current.gradeId, input.gradeId);
    const cityIds = ids(current.cityId, input.cityId);
    const schoolIds = ids(current.schoolId, input.schoolId);
    const list = (v: number[]) => (v.length ? Prisma.join(v) : Prisma.sql`NULL`);
    const [countries, grades, cities, schools] = await Promise.all([
      tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM account_block_countries WHERE id IN (${list(countryIds)})`,
      tx.$queryRaw<{ id: bigint; country_id: bigint | null }[]>`SELECT id, country_id FROM categories WHERE id IN (${list(gradeIds)})`,
      tx.$queryRaw<{ id: bigint; country_id: bigint | null }[]>`SELECT id, country_id FROM account_block_cities WHERE id IN (${list(cityIds)})`,
      tx.$queryRaw<{ id: bigint; city_id: bigint | null }[]>`SELECT id, city_id FROM account_block_schools WHERE id IN (${list(schoolIds)})`,
    ]);
    return {
      countries: new Set(countries.map((r) => Number(r.id))),
      gradeCountry: new Map(grades.filter((r) => r.country_id != null).map((r) => [Number(r.id), Number(r.country_id)])),
      cityCountry: new Map(cities.filter((r) => r.country_id != null).map((r) => [Number(r.id), Number(r.country_id)])),
      schoolCity: new Map(schools.filter((r) => r.city_id != null).map((r) => [Number(r.id), Number(r.city_id)])),
    };
  }

  /** Rails keeps the names next to the ids (sync_dependent_fields): the old app and the admin read them. */
  private async placeNames(tx: Prisma.TransactionClient, n: Place) {
    const name = async (sql: Prisma.Sql) => (await tx.$queryRaw<{ name: string | null }[]>(sql))[0]?.name ?? null;
    return {
      country: n.countryId == null ? null : await name(Prisma.sql`SELECT name FROM account_block_countries WHERE id = ${n.countryId}`),
      grade: n.gradeId == null ? null : await name(Prisma.sql`SELECT name FROM categories WHERE id = ${n.gradeId}`),
      city: n.cityId == null ? null : await name(Prisma.sql`SELECT name FROM account_block_cities WHERE id = ${n.cityId}`),
      school: n.schoolId == null ? null : await name(Prisma.sql`SELECT name FROM account_block_schools WHERE id = ${n.schoolId}`),
    };
  }
}
