import { APP_USER_STATE_SQL, APP_USER_STATES } from '../../app-users/app-users.rules';
import { indexEnum, REF, ref } from './refs';
import { ResourceDef, timestamps } from './types';

const name = (extra = {}) => ({
  name: 'name',
  type: 'string' as const,
  required: true,
  min: 2,
  max: 100,
  normalize: 'squish' as const,
  filter: true,
  ...extra,
});

/** Profile columns shown on App Users (bx_block_profile_profiles, one per account). */
const PROFILE_JOIN = 'LEFT JOIN bx_block_profile_profiles p ON p.account_id = t.id';

export const PEOPLE: ResourceDef[] = [
  {
    key: 'app_users',
    table: 'accounts',
    joins: PROFILE_JOIN,
    label: 'App Users',
    singular: 'App User',
    group: 'User Management',
    priority: 3,
    permission: 'accounts',
    // The user's page, editing and the account actions (suspend, delete, emails...) are admin/app-users, which answers
    // GET/PUT/DELETE /app_users/:id before this resource; here: the list, its search and filters, and lookups by id.
    actions: [],
    search: ['email', 'userName', 'firstName', 'lastName'],
    representation: 'email',
    defaultSort: { field: 'id', order: 'DESC' },
    // Guests of the app (3 minutes without an account, app-api/guest) are not users until they register; the API deletes
    // them within about half an hour. Registered guests have their own email and show as usual.
    scope: `NOT (t.email LIKE 'guest-%@guest.invalid' AND t.activated IS NOT TRUE)`,
    note: 'Students and teachers sign up in the app. Guests of the app (not registered) are not listed.',
    fields: [
      ref('roleId', REF.role, { label: 'Role', form: false }),
      { name: 'email', type: 'string', filter: true, form: 'readonly' },
      { name: 'userName', label: 'Username', type: 'string', expr: 'p.user_name', filter: true },
      { name: 'countryId', label: 'Country', type: 'reference', ref: REF.country, expr: 'p.app_country_id', filter: true },
      { name: 'gradeId', label: 'Grade', type: 'reference', ref: REF.grade, expr: 'p.category_id', filter: true },
      { name: 'totalXp', label: 'XP', type: 'integer', form: false, filter: true },
      { name: 'premium', label: 'Premium', type: 'boolean', expr: 'COALESCE(t.payment_premium, false) OR COALESCE(t.learning_premium, false)', filter: true },
      // Active / Not verified / Suspended / Deleted, as the app decides at sign-in (app-users.rules.ts).
      { name: 'state', label: 'Status', type: 'enum', choices: APP_USER_STATES, expr: APP_USER_STATE_SQL, filter: true, form: false, sortable: false },
      { name: 'status', label: 'Rails status', type: 'enum', choices: indexEnum('regular', 'suspended', 'deleted'), filter: false, list: false, form: false },
      { name: 'activated', label: 'Email verified', type: 'boolean', filter: true, form: false },
      { name: 'suspendUntil', label: 'Suspended until', type: 'date', list: false, form: false },
      { name: 'lastSignInAt', type: 'datetime', form: false, filter: true },
      ref('appLanguageId', REF.language, { label: 'App language', list: false, filter: false, form: false }),
      { name: 'firstName', type: 'string', expr: 'p.first_name', list: false, filter: false },
      { name: 'lastName', type: 'string', expr: 'p.last_name', list: false, filter: false },
      { name: 'phone', label: 'Student phone', type: 'string', expr: 'p.phone', list: false },
      { name: 'parentPhone', type: 'string', expr: 'p.parent_phone', list: false },
      { name: 'parentEmail', type: 'string', expr: 'p.parent_email', list: false },
      { name: 'teacherEmail', type: 'string', expr: 'p.teacher_email', list: false },
      { name: 'cityId', label: 'City', type: 'reference', ref: REF.city, expr: 'p.city_id', list: false },
      { name: 'schoolId', label: 'School', type: 'reference', ref: REF.school, expr: 'p.school_id', list: false },
      { name: 'isBlacklisted', type: 'boolean', list: false, form: false },
      { name: 'learningPremium', type: 'boolean', list: false, form: false },
      { name: 'paymentPremium', type: 'boolean', list: false, form: false },
      ...timestamps(),
    ],
  },
  {
    key: 'cities',
    table: 'account_block_cities',
    label: 'Cities',
    singular: 'City',
    group: 'Cities and Schools',
    priority: 2,
    permission: 'cities',
    actions: ['create', 'edit', 'delete'],
    search: ['name'],
    representation: 'name',
    fields: [
      ref('countryId', REF.country, { label: 'Country', required: true }),
      name({ unique: { scope: ['countryId'] } }),
      { name: 'schoolsCount', label: 'Schools', type: 'integer', expr: '(SELECT COUNT(*)::int FROM account_block_schools s WHERE s.city_id = t.id)', form: false, sortable: false },
      { name: 'studentsCount', label: 'Students', type: 'integer', expr: '(SELECT COUNT(*)::int FROM bx_block_profile_profiles p WHERE p.city_id = t.id)', form: false, sortable: false },
      { name: 'sponsorsCount', label: 'Sponsors', type: 'integer', expr: '(SELECT COUNT(*)::int FROM sponsors sp WHERE sp.city_id = t.id)', form: false, sortable: false, list: false },
      ...timestamps(),
    ],
    restrictDependents: [
      { table: 'account_block_schools', column: 'city_id', label: 'schools' },
      { table: 'bx_block_profile_profiles', column: 'city_id', label: 'profiles' },
      { table: 'sponsors', column: 'city_id', label: 'sponsors' },
    ],
  },
  {
    key: 'schools',
    table: 'account_block_schools',
    label: 'Schools',
    singular: 'School',
    group: 'Cities and Schools',
    priority: 3,
    permission: 'schools',
    actions: ['create', 'edit', 'delete'],
    search: ['name'],
    representation: 'name',
    fields: [
      ref('cityId', REF.city, { label: 'City', required: true }),
      name({ unique: { scope: ['cityId'] } }),
      // The school's country, through its city: lets the list be filtered by country.
      ref('countryId', REF.country, { label: 'Country', expr: '(SELECT c.country_id FROM account_block_cities c WHERE c.id = t.city_id)', form: false }),
      { name: 'studentsCount', label: 'Students', type: 'integer', expr: '(SELECT COUNT(*)::int FROM bx_block_profile_profiles p WHERE p.school_id = t.id)', form: false, sortable: false },
      ...timestamps(),
    ],
    restrictDependents: [{ table: 'bx_block_profile_profiles', column: 'school_id', label: 'profiles' }],
  },
];
