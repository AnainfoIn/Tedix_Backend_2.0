import { z } from 'zod';
import { emailField, personNameField, phoneField, userNameField } from '../common/fields';

/**
 * Pure rules of account editing (no database), unit tested in account.rules.spec.ts.
 *
 * A profile save sends the whole form. Only the fields whose value really changed are checked with the strict rules,
 * so existing data that the old app accepted (phones without "+", a grade of another country...) never blocks a save
 * of other fields.
 */

export type FieldErrors = Record<string, string[]>;

export const TEXT_FIELDS = ['userName', 'firstName', 'lastName', 'phone', 'parentPhone', 'parentEmail', 'teacherEmail'] as const;
export type TextField = (typeof TEXT_FIELDS)[number];

/** The strict rule of each text field (the same as sign-up). */
export const TEXT_RULES: Record<TextField, z.ZodType<string>> = {
  userName: userNameField,
  firstName: personNameField('First name'),
  lastName: personNameField('Last name'),
  phone: phoneField('Phone'),
  parentPhone: phoneField('Parent phone'),
  parentEmail: emailField('parent email'),
  teacherEmail: emailField('teacher email'),
};

/** How two values are compared to decide whether a field changed (formatting differences are not changes). */
export function normalized(field: TextField, value: string | null | undefined): string {
  const v = (value ?? '').trim();
  if (field === 'phone' || field === 'parentPhone') return v.replace(/[\s().-]/g, '');
  if (field === 'parentEmail' || field === 'teacherEmail') return v.toLowerCase();
  if (field === 'firstName' || field === 'lastName') return v.replace(/\s+/g, ' ');
  return v;
}

export interface TextValues {
  userName: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  parentPhone: string | null;
  parentEmail: string | null;
  teacherEmail: string | null;
}

/**
 * The text fields that change, checked. `input[field]`: undefined = not sent (unchanged), null or blank = clear it
 * (not allowed for the user name), a string = the new value. The parent and teacher emails can't be the account's own.
 */
export function textChanges(current: TextValues, input: Partial<Record<TextField, string | null>>, accountEmail: string) {
  const changes: Partial<TextValues> = {};
  const errors: FieldErrors = {};
  for (const field of TEXT_FIELDS) {
    const raw = input[field];
    if (raw === undefined) continue;
    if (raw === null || !raw.trim()) {
      if (field === 'userName') errors.userName = ['Enter a user name'];
      else if (current[field] != null && current[field]!.trim() !== '') changes[field] = null;
      continue;
    }
    if (normalized(field, raw) === normalized(field, current[field])) continue;
    const result = TEXT_RULES[field].safeParse(raw);
    if (!result.success) errors[field] = result.error.issues.map((i) => i.message);
    else changes[field] = result.data;
  }
  const own = accountEmail.trim().toLowerCase();
  if (changes.parentEmail && changes.parentEmail === own) errors.parentEmail = ['Use the parent’s own email address, not yours'];
  if (changes.teacherEmail && changes.teacherEmail === own) errors.teacherEmail = ['Use the teacher’s own email address, not yours'];
  return { changes, errors };
}

export interface Place {
  countryId: number | null;
  gradeId: number | null;
  cityId: number | null;
  schoolId: number | null;
}

export interface PlaceInput {
  countryId?: number;
  gradeId?: number;
  cityId?: number | null;
  schoolId?: number | null;
}

/** What the master data says about the chosen ids (looked up by the service). */
export interface PlaceFacts {
  /** The country of each grade id that exists. */
  gradeCountry: Map<number, number>;
  /** The country of each city id that exists. */
  cityCountry: Map<number, number>;
  /** The city of each school id that exists. */
  schoolCity: Map<number, number>;
  countries: Set<number>;
}

/**
 * The new country / grade / city / school. Nothing is checked when none of them changes (old mismatches stay as they
 * are). Otherwise the result must fit together: the grade and the city belong to the country, the school to the city.
 * A new country needs a grade of that country; a city or school that no longer fits is cleared when it wasn't sent.
 */
export function placeChanges(current: Place, input: PlaceInput, facts: PlaceFacts) {
  const errors: FieldErrors = {};
  const sent = (k: keyof PlaceInput) => input[k] !== undefined;
  const differs = (k: keyof PlaceInput) => sent(k) && (input[k] ?? null) !== current[k];
  if (!(['countryId', 'gradeId', 'cityId', 'schoolId'] as const).some(differs)) return { place: null, errors };

  const next: Place = {
    countryId: sent('countryId') ? input.countryId! : current.countryId,
    gradeId: sent('gradeId') ? input.gradeId! : current.gradeId,
    cityId: sent('cityId') ? (input.cityId ?? null) : current.cityId,
    schoolId: sent('schoolId') ? (input.schoolId ?? null) : current.schoolId,
  };
  if (next.countryId == null || !facts.countries.has(next.countryId)) errors.countryId = ['Choose a valid country'];
  const country = next.countryId;

  if (next.gradeId == null || facts.gradeCountry.get(next.gradeId) !== country) {
    errors.gradeId = [differs('countryId') && !sent('gradeId') ? 'Choose a grade of the new country' : 'Choose a grade of the selected country'];
  }
  if (next.cityId != null && facts.cityCountry.get(next.cityId) !== country) {
    if (sent('cityId')) errors.cityId = ['Choose a city of the selected country'];
    else next.cityId = null;
  }
  if (next.schoolId != null && (next.cityId == null || facts.schoolCity.get(next.schoolId) !== next.cityId)) {
    if (sent('schoolId')) errors.schoolId = [next.cityId == null ? 'Choose the city of the school first' : 'Choose a school of the selected city'];
    else next.schoolId = null;
  }
  return { place: next, errors };
}

/** The address of a deleted account: unique, never deliverable (.invalid is reserved), within Rails' 60 characters. */
export const deletedEmail = (accountId: bigint | number) => `deleted-${accountId}@deleted.invalid`;
/** The user name a deleted account keeps on leaderboards and past results (unique, Rails' 20 characters at most). */
export const deletedUserName = (accountId: bigint | number) => `deleted_${accountId}`.slice(0, 20);
