import { SHARE_IMAGE_CODE_SQL } from '../../../app-api/shares-and-feedback/share-images.rules';
import { REF, ref } from './refs';
import { FieldDef, ResourceDef, timestamps } from './types';

const LESSON_LINKS = [
  ref('accountId', REF.account, { label: 'Account' }),
  ref('lessonId', REF.lesson, { label: 'Lesson' }),
  ref('microLessonId', REF.microLesson, { label: 'Micro lesson' }),
];

/** The six flows as the app sends them (db changes 021 and 037); rows without one come from the previous app. */
export const FLOW_CHOICES = [
  { id: 'lesson', name: 'Lesson' },
  { id: 'puzzle_mix', name: 'Puzzle Mix' },
  { id: 'weekly_challenge', name: 'Weekly Challenge' },
  { id: 'training_arena', name: 'Training Arena' },
  { id: 'periodic_arena', name: 'Periodic Arena' },
  { id: 'special_arena', name: 'Special Arena' },
  { id: 'previous_app', name: 'Previous app' },
];

/** The activity of a row, read from its session: the lesson, the unit, the weekly challenge or the campaign. */
const activityOf = (column: 'id' | 'name') => `CASE t.flow
  WHEN 'lesson' THEN (SELECT l.${column} FROM lesson_sessions s JOIN bx_block_profile_lessons l ON l.id = s.lesson_id WHERE s.id = t.session_id)
  WHEN 'puzzle_mix' THEN (SELECT u.${column} FROM puzzle_mix_sessions s JOIN bx_block_profile_lessons l ON l.id = s.lesson_id JOIN bx_block_profile_units u ON u.id = l.unit_id WHERE s.id = t.session_id)
  WHEN 'weekly_challenge' THEN (SELECT w.${column === 'name' ? 'title' : 'id'} FROM weekly_challenge_sessions s JOIN weekly_challenges w ON w.id = s.weekly_challenge_id WHERE s.id = t.session_id)
  WHEN 'training_arena' THEN (SELECT u.${column} FROM arena_sessions s JOIN bx_block_profile_units u ON u.id = s.unit_id WHERE s.id = t.session_id)
  ELSE (SELECT c.${column} FROM arena_sessions s JOIN campaigns c ON c.id = s.campaign_id WHERE s.id = t.session_id) END`;

/** Flow, session and activity of what a student sent (skipped while the database has no `flow` column). */
const ACTIVITY_FIELDS: FieldDef[] = [
  { name: 'flow', type: 'enum', choices: FLOW_CHOICES, expr: "COALESCE(t.flow, 'previous_app')", needsColumn: 'flow', form: false, filter: true },
  { name: 'activityId', label: 'Activity ID', type: 'integer', expr: activityOf('id'), needsColumn: 'flow', form: false, list: false },
  { name: 'activity', type: 'string', expr: activityOf('name'), needsColumn: 'flow', form: false },
  { name: 'sessionId', label: 'Session ID', type: 'integer', form: false, list: false },
];

/** XP the student got for it (empty: none, e.g. sent again or past the daily limit). */
const XP_GIVEN: FieldDef = {
  name: 'xp', label: 'XP given', type: 'integer', form: false,
  expr: 'SELECT ap.xp FROM bx_block_educational_gamification_accounts_event_points ap WHERE ap.id = t.account_event_point_id',
};
/** Shares of the previous app have no session here: a challenge or arena is named by Rails' own columns. */
const SHARE_ACTIVITY = `COALESCE(${activityOf('name')}, (SELECT w.title FROM weekly_challenges w WHERE w.id = t.weekly_challenge_id), (SELECT c.name FROM campaigns c WHERE c.id = t.campaign_id))`;

export const REPORT_STATUSES = [
  { id: 'new', name: 'New' },
  { id: 'in_progress', name: 'In progress' },
  { id: 'resolved', name: 'Resolved' },
];
export const REPORT_TARGET_CHOICES = [
  { id: 'exercise', name: 'Exercise' },
  { id: 'micro_lesson_summary', name: 'Micro-lesson summary' },
  { id: 'lesson_summary', name: 'Lesson summary' },
];

export const SUPPORT: ResourceDef[] = [
  {
    key: 'languages',
    table: 'bx_block_language_options_languages',
    label: 'Languages',
    singular: 'Language',
    group: 'Languages',
    priority: 9,
    permission: 'languages',
    actions: ['create', 'edit', 'delete'],
    search: ['name', 'languageCode'],
    representation: 'name',
    fields: [
      { name: 'name', type: 'string', required: true, min: 2, max: 20, normalize: 'squish', unique: {}, pattern: { regex: '^[a-zA-Z ]+$', message: 'can only contain letters and spaces' }, filter: true },
      { name: 'languageCode', label: 'Code', type: 'string', required: true, normalize: 'upcase', unique: {}, pattern: { regex: '^[A-Z]{3}$', message: 'must contain exactly 3 uppercase letters' }, filter: true, max: 3 },
      { name: 'emojiFlag', type: 'string', required: true, max: 20, pattern: { regex: '^[\\u{1F1E6}-\\u{1F1FF}]{2}$', message: 'must contain exactly one valid country flag emoji' }, hint: 'Examples: 🇭🇺, 🇷🇴, 🇩🇪, 🇬🇧', filter: true },
      ...timestamps(),
    ],
    // Blocks deleting a language that students, content or translations use (tables missing on a
    // database are skipped). Its About Us page is deleted with it, as in Rails.
    restrictDependents: [
      { table: 'accounts', column: 'app_language_id', label: 'accounts' },
      { table: 'exercises', column: 'original_language_id', label: 'exercises written in it' },
      { table: 'exercise_translations', column: 'language_id', label: 'exercise translations' },
      { table: 'exercise_option_translations', column: 'language_id', label: 'answer option translations' },
      { table: 'admin_content_translations', column: 'language_id', label: 'content translations' },
      { table: 'admin_content_languages', column: 'original_language_id', label: 'content written in it' },
      { table: 'bx_block_language_option_content_languages', column: 'bx_block_language_options_language_id', label: 'content languages' },
      { table: 'bx_block_language_options_language_translations', column: 'language_id', label: 'language name translations' },
      { table: 'contents', column: 'language_id', label: 'contents' },
    ],
    destroyDependents: [{ table: 'about_uses', column: 'language_id', label: 'about us' }],
  },
  {
    key: 'report_problems',
    table: 'bx_block_request_management_report_problems',
    label: 'Report a problem',
    singular: 'Report',
    group: 'Support and Legal',
    priority: 1,
    permission: 'report_problems',
    // What the student sent is never changed: only the status is edited.
    actions: ['edit', 'delete'],
    refuseLocked: true,
    search: ['problem'],
    defaultSort: { field: 'createdAt', order: 'DESC' },
    fields: [
      ref('userId', REF.account, { label: 'User', form: false }),
      { name: 'status', type: 'enum', choices: REPORT_STATUSES, required: true, form: 'edit', filter: true },
      ...ACTIVITY_FIELDS,
      { name: 'target', label: 'About', type: 'enum', choices: REPORT_TARGET_CHOICES, needsColumn: 'flow', form: false, filter: true,
        expr: "CASE WHEN t.flow IS NULL THEN NULL WHEN t.exercise_id IS NOT NULL THEN 'exercise' WHEN t.micro_lesson_id IS NOT NULL THEN 'micro_lesson_summary' ELSE 'lesson_summary' END" },
      ref('exerciseId', REF.exercise, { label: 'Exercise', form: false }),
      ref('lessonId', REF.lesson, { label: 'Lesson', form: false }),
      ref('microLessonId', REF.microLesson, { label: 'Micro lesson', form: false }),
      { name: 'problem', type: 'text', form: false, filter: true, hint: 'One reason per line; "Other: " is the student\'s own text' },
      { ...XP_GIVEN, list: false },
      { name: 'lessonAttemptId', type: 'integer', form: false, list: false },
      { name: 'accountEventPointId', label: 'Event point ID', type: 'integer', form: false, list: false },
      ...timestamps(),
    ],
  },
  {
    key: 'feedback',
    table: 'feedback_records',
    label: 'Feedback',
    singular: 'Feedback',
    group: 'Support and Legal',
    priority: 2,
    permission: 'feedback_records',
    // The student's own words: read or delete, never changed.
    actions: ['delete'],
    search: ['opinionMatter'],
    defaultSort: { field: 'createdAt', order: 'DESC' },
    fields: [...LESSON_LINKS, ...ACTIVITY_FIELDS, { name: 'opinionMatter', type: 'text', filter: true }, { ...XP_GIVEN, list: false }, { ...timestamps()[0], list: true }, timestamps()[1]],
  },
  {
    key: 'ratings',
    table: 'ratings',
    label: 'Ratings',
    singular: 'Rating',
    group: 'Support and Legal',
    priority: 4,
    permission: 'ratings',
    actions: [],
    defaultSort: { field: 'createdAt', order: 'DESC' },
    fields: [
      ...LESSON_LINKS,
      ...ACTIVITY_FIELDS,
      { name: 'rate', type: 'integer', filter: true, hint: 'Out of 5' },
      { ...XP_GIVEN, list: false },
      { name: 'lessonAttemptId', label: 'Lesson attempt ID', type: 'integer', filter: true },
      { name: 'lessonSessionId', label: 'Lesson session ID', type: 'integer', filter: true },
      { name: 'accountEventPointId', label: 'Event point ID', type: 'integer' },
      { ...timestamps()[0], list: true },
      timestamps()[1],
    ],
  },
  {
    // Shares from the app (POST /api/v1/shares) and the previous app: read-only, a share is the record of its XP.
    // Its image, when it has a public link, can be removed (share-image.controller.ts).
    key: 'share_records',
    table: 'share_records',
    label: 'Shares',
    singular: 'Share',
    group: 'Support and Legal',
    priority: 4.5,
    permission: 'share_records',
    actions: [],
    defaultSort: { field: 'createdAt', order: 'DESC' },
    fields: [
      ...LESSON_LINKS,
      ...ACTIVITY_FIELDS.map((f) => (f.name === 'activity' ? { ...f, expr: SHARE_ACTIVITY } : f)),
      { name: 'shareRecordType', label: 'Shared', type: 'enum', choices: [{ id: 0, name: 'Exercise' }, { id: 1, name: 'Result' }], filter: true },
      ref('exerciseId', REF.exercise, { label: 'Exercise' }),
      { name: 'imageCode', label: 'Image code', type: 'string', expr: SHARE_IMAGE_CODE_SQL, needsColumn: 'flow', form: false, sortable: false },
      XP_GIVEN,
      { ...timestamps()[0], list: true },
      timestamps()[1],
    ],
  },
  {
    key: 'about_us',
    table: 'about_uses',
    label: 'About Us',
    singular: 'About Us',
    group: 'Support and Legal',
    priority: 5,
    permission: 'about_us',
    actions: ['create', 'edit', 'delete'],
    search: ['title'],
    representation: 'title',
    fields: [
      ref('languageId', REF.language, { label: 'Language', required: true, unique: { message: 'Language already has an About Us record' } }),
      // Not shown in the admin any more (About Us is one informational page); kept for the existing records.
      { name: 'title', type: 'string', min: 3, max: 100, normalize: 'strip', filter: true },
      { name: 'content', type: 'html', required: true, min: 10, max: 5000, list: false },
      timestamps()[0],
      { ...timestamps()[1], list: true },
    ],
  },
  {
    key: 'authors_and_contributors',
    table: 'authors_and_contributors',
    label: 'Authors and Contributors',
    singular: 'Authors and Contributors',
    group: 'Support and Legal',
    priority: 6,
    permission: 'authors_and_contributors',
    actions: ['create', 'edit'],
    singleton: 'Authors and Contributors record already exists. Please edit the existing one.',
    fields: [{ name: 'content', type: 'html', required: true, min: 10, max: 5000, list: false }, timestamps()[0], { ...timestamps()[1], list: true }],
  },
  {
    // Contact Us messages from the app (POST /api/v1/contact). Read-only: answer by email to the address shown.
    key: 'contact_messages',
    table: 'contacts',
    label: 'Contact Messages',
    singular: 'Contact Message',
    group: 'Support and Legal',
    priority: 7,
    permission: 'contact_messages',
    actions: [],
    // Newest first (sorting needs a listed field; createdAt, then id).
    defaultSort: { field: 'createdAt', order: 'DESC' },
    search: ['name', 'email', 'description'],
    representation: 'name',
    fields: [
      ref('accountId', REF.account, { label: 'Account' }),
      { name: 'name', type: 'string', filter: true },
      { name: 'email', label: 'Reply to', type: 'string', filter: true },
      { name: 'phoneNumber', label: 'Phone', type: 'string' },
      { name: 'description', label: 'Message', type: 'text' },
      { ...timestamps()[0], label: 'Received', list: true, filter: true },
      timestamps()[1],
    ],
  },
  {
    key: 'terms_and_conditions',
    table: 'bx_block_terms_and_conditions_terms_and_conditions',
    label: 'Terms and Conditions',
    singular: 'Terms and Conditions',
    group: 'Support and Legal',
    priority: 3,
    permission: 'terms_and_conditions',
    // Only the first version is created here; later changes go through the draft and Publish
    // (/workspace/pages/terms), so editing never shows students unpublished text.
    actions: ['create'],
    singleton: 'You can not create more than one record, please update the existing one!',
    fields: [
      { name: 'description', type: 'html', required: true },
      { name: 'startDate', type: 'datetime' },
      { name: 'endDate', type: 'datetime' },
      { ...timestamps()[0], list: true },
      { ...timestamps()[1], list: true },
    ],
  },
];
