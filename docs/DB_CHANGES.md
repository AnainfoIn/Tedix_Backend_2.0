# Database change log

Every change made to the shared Postgres database (dev first, then prod) is listed here, in the
order it must be applied. Each change has its own folder under `db/changes/<nnn>-<name>/` with:

- `check-before.sql`: read-only, run first and read the output
- `up.sql`: the change, in one transaction (all or nothing)
- `down.sql`: the undo

Run them with psql against the target database:

```sh
psql "$DATABASE_URL" -f db/changes/<nnn>-<name>/check-before.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/changes/<nnn>-<name>/up.sql
```

Always take a backup first (`pg_dump --format=custom --file=before-<nnn>.dump "$DATABASE_URL"`).

| # | Change | Dev | Prod |
| --- | --- | --- | --- |
| 001 | Merge questions into exercises | 2026-11-26 (660 → 701 exercises, 21 split) | not applied yet |
| 002 | Exercise translations (multilanguage) | 2026-11-26 (15 name, 51 question, 72 option translations moved) | not applied yet |
| 003 | Exercise order and "Check type" flag | 2026-11-26 (346 flagged) | not applied yet |
| 005 | Question template links (generateQuestion) | not applied yet (tested locally only) | not applied yet |
| 006 | App auth tokens (app sign-in sessions, verification and reset links) | not applied yet (tested locally only) | not applied yet |
| 007 | Lesson flow: frozen content versions, one row per exercise per session | not applied yet | not applied yet |
| 008 | Puzzle Mix: frozen questions per run (needs 007) | applied (reported 2026-12-09; date to fill in) | not applied yet |
| 009 | Regular/Template flags (data only) | not applied yet | not applied yet |
| 010 | Weekly Challenge exercise ids (`db/changes/010-weekly-challenge-exercise-ids`, separate work) | see that change | not applied yet |
| 011 | Session time: pause, server-counted time, Templates repeating in Puzzle Mix, one Puzzle Mix run per lesson (needs 007, 008) | not applied yet | not applied yet |
| 012 | Training Arena: frozen questions per training run, 5-minute clock (needs 007) | not applied yet | not applied yet |
| 013 | Weekly Challenge flow: frozen exercises per session, one session per student and challenge (needs 007, 010) | not applied yet | not applied yet |
| 014 | Periodic / Special Arena: each campaign's 20 frozen questions, one 2.0 session per student and campaign (needs 012) | not applied yet | not applied yet |
| 015 | Account editing: login email change links (needs 006) | not applied yet | not applied yet |
| 016 | Shield activations: the multiplier of each activation | not applied yet | not applied yet |
| 017 | Puzzle Mix with several lessons, one Shadow per lesson per day (needs 008, 011) | not applied yet | not applied yet |
| 018 | Periodic / Special Arena: 3 attempts, leagues, results built by the API (needs 014) | not applied yet | not applied yet |
| 020 | Weekly Challenge: one challenge per grade and week (unique index) | not applied yet | not applied yet |
| 021 | Sharing XP: share_records request id, flow, session, exercise, reward key (+ 2 unique indexes) | not applied yet | not applied yet |
| 022 | TIP voting and parent consent: voting window, entry uploads, opened prizes, `tip_votes`, `parent_consents` | not applied yet | not applied yet |
| 023 | XP history events: the events of the XP rewards (every XP credit with a history row) | not applied yet | not applied yet |
| 024 | Monthly reward XP collection: `collected_at` and the XP history row on monthly allocations (needs 023) | not applied yet | not applied yet |
| 025 | Monthly rewards job: runs with each month's settings, title order and thresholds, each title once per student per month (needs 024) | not applied yet (local DB `tedix_dev_baseline_20261210`: applied and verified 2026-12-22) | not applied yet |
| 026 | Competition prize claims: `credited_at` and the XP history row on Periodic / Special Arena and TIP allocations (needs 023) | not applied yet (local DB `tedix_dev_baseline_20261210`: applied and verified 2026-12-22) | not applied yet |
| 027 | Banana Rewards: `avatar_accessories` and `banana_rewards` (accessories won after Lessons) | not applied yet | not applied yet |
| 028 | Shadow display: `shadows.display_pattern` / `display_line` and `session_shadow_displays` (the Shadow a session shows) | not applied yet | not applied yet |
| 029 | XP history index: a student's XP by date (one index, nothing else) | not applied yet | not applied yet |
| 030 | Premium grants: why and until when a student has Paid Premium, and the billing audit log | not applied yet | not applied yet |
| 031 | Stripe catalogue: a copy of the Stripe products and prices, which prices are on sale, the readings, the inbox of Stripe messages (needs 030) | not applied yet | not applied yet |
| 032 | Buying Premium: Stripe customers, payment pages, subscriptions, invoices, the list of test accounts (needs 030 and 031) | not applied yet | not applied yet |
| 033 | Payment problems: why a subscription gives Premium now, the grace period after a refused renewal and its length (needs 032) | not applied yet | not applied yet |
| 034 | Bank disputes, and renewals to switch off when an account is blocked (needs 033) | not applied yet | not applied yet |
| 035 | Price increases for subscribers: what each one was told, and the answer (needs 034) | not applied yet | not applied yet |
| 036 | Every price on sale is for every student, free ones too: the list of test accounts and its rules are removed (needs 032) | not applied yet | not applied yet |
| 037 | Student feedback in all six flows: flow and session of reports, ratings and feedback; exercise and status of reports (+ 5 unique indexes) | not applied yet | not applied yet |
| 038 | Notifications: students' notifications, their emails with retries, the admins' waiting work, announcements (4 new tables, empty columns on `notifications` and `unified_notifications`) | not applied yet | not applied yet |

016 (Shield activations) is independent: 017 and 018 do not need it, and it needs no other change.

There is no 004: an earlier draft (a template column on exercises) was dropped before it was applied
anywhere; templates use the existing Rails columns instead.

When a change is applied, write the date in the table above. The Dev and Prod columns are the shared servers; a change
applied only on a developer's local database is noted in brackets and does not count as applied on Dev.

Dev was changed before the planned prod-to-dev data copy. If dev is ever restored from a prod dump
(`pg_restore --clean`), restore it into an empty database or undo 003, 002, 001 first, then run
001-003 again. Backup taken right before: `tedix-dev-before-001-20261126-1955.dump` (on the
project Mac, Tedix_DB_Backups).

---

## 001 Merge questions into exercises

**Why.** An exercise (`bx_block_assessmenttest_assessments`) held only its name, micro lesson and
flags. Its content (question, body, hint, solution, type) lived in a separate question table
(`bx_block_assessmenttest_questionbanks`), almost always one question per exercise. Now one table,
`exercises`, holds both.

**Structure after the change:** [db-structure/exercises.mmd](db-structure/exercises.mmd)
(picture: [db-structure/exercises.png](db-structure/exercises.png)).

### What `up.sql` does

1. **Splits exercises that have more than one question.** The lowest question id stays on the
   exercise. Each other question moves to a new exercise in the same micro lesson, named
   `<name> (2)`, `<name> (3)`, ... (or `<name> (question <id>)` if that name is taken). Every move
   is recorded in the new table `exercise_split_log`. Student answers in
   `bx_block_educational_gamification_question_and_answers` and `share_records` (when they still
   have both ids) follow their question to the new exercise. Exercise attempts
   (`bx_block_assessmenttest_attempted_assessments`) stay on the original exercise.
2. **Creates `exercises`** and copies every exercise with its question into it. `exercises.id` is the
   old exercise id and `exercises.question_id` is the old question id, so no other table needs new
   ids. Stops if any question points at a missing exercise, or if the row counts do not match.
3. **Keeps the old tables as `bx_block_assessmenttest_assessments_legacy` and
   `bx_block_assessmenttest_questionbanks_legacy`** (a frozen backup), and moves their id sequences
   to `exercises` (renamed `exercises_id_seq` and `exercises_question_id_seq`). Any foreign key that
   pointed at the old tables is re-pointed at `exercises`.
4. **Creates two views with the old names**, so the Rails API, ActiveAdmin, the student app and
   the 2.0 admin keep working unchanged, with the same columns and ids:
   - `bx_block_assessmenttest_assessments`: the exercise columns. Inserts, updates and deletes go
     straight to `exercises`.
   - `bx_block_assessmenttest_questionbanks`: the question columns of exercises that have one.
     A trigger maps writes: insert fills the question part of the exercise row (refused if the
     exercise already has a question), update changes it (it cannot move a question to another
     exercise), delete empties it.

Running `up.sql` twice is refused ("exercises already exists").

### Order of steps (dev, then the same on prod)

1. **Deploy the Rails change first** (Tedix_Backend: `self.primary_key = :id` on
   `BxBlockAssessmenttest::Assessment` and `::Questionbank`). Rails cannot read a view's primary
   key, and without this line every exercise lookup fails with `UnknownPrimaryKey`. The line
   changes nothing while the tables are still tables, so it is safe to deploy any time before.
2. Take a backup (`pg_dump`, see above).
3. Run `check-before.sql` and read it: how many exercises will be split and their new names,
   orphan questions (must be 0), foreign keys and views on the two tables.
4. Run `up.sql`. It takes a short exclusive lock on the two tables (seconds for a few thousand rows).
5. Check: open a micro lesson in the 2.0 admin and in the student app; the exercises and questions
   look the same (plus the split ones).
6. Write the date in the table at the top of this file.

The 2.0 backend needs no deploy for this change: it keeps using the old names, which work before
and after.

### Undo

`down.sql` puts back the two tables with whatever is in `exercises` at that moment (edits made
after the change are kept), restores sequences and foreign keys, and drops `exercises`. The split
of multi-question exercises is not undone; `exercise_split_log` lists it.

### Things to know after the change

- **One question per exercise.** Adding a second question to an exercise (for example with "Add
  Question Bank" in ActiveAdmin) is refused with "Exercise N already has a question". Create a new
  exercise instead.
- **Schema changes to these two names** (new columns, indexes) must now be made on `exercises`,
  and the views recreated to show the new column. A Rails migration that runs `add_column` on
  `bx_block_assessmenttest_questionbanks` would fail on the view.
- `rails db:migrate` rewrites `db/schema.rb` without the two views (Rails does not dump views).
  This only matters for `db:schema:load` on a fresh test database.
- The `*_legacy` tables can be dropped once prod has run on the merged table without problems for
  a while, and the 2.0 code can then switch from the old names to `exercises` directly.

### How it was tested

On a local Postgres 16 with the June 2025 dump (635 exercises, 649 questions; 624 with one
question, 10 with two or three, 1 with none), brought up to the current Rails columns:

- after `up.sql`: 650 exercises (15 created by the split), 649 with a question; every row of the
  question view equals its row in the legacy copy; answers follow their moved question
- Rails 6.1 ActiveRecord against the views: without the primary-key line, `find` fails with
  `UnknownPrimaryKey`; with it, find, create, update and destroy of exercises and questions all work
- the question-view trigger refuses a second question and moving a question; foreign keys stay enforced
- `down.sql`, then `up.sql` again, both succeed; a third run of `up.sql` is refused
- 2.0 API e2e tests pass on the old schema and with `TEST_DB_CHANGES=1` (schema plus every
  `db/changes/*/up.sql`), including the exercise editor save and delete

---

## 002 Exercise translations (multilanguage)

Needs 001. Follows the exercise editor design: each exercise is written in one original language,
and every other language has its own name, question, body, hint, solution and answer options,
each with a status (auto, edited, reviewed; no value = missing).

**Why.** Until now these translations were rows of the generic `admin_content_translations`
table (one row per item, field and language, shared with micro lessons and curriculum levels).
Exercises now get their own typed tables.

**Structure:** same diagram as 001, [db-structure/exercises.mmd](db-structure/exercises.mmd).

### What `up.sql` does

1. Adds `exercises.original_language_id` (the language the exercise is written in; NULL = the
   same as its micro lesson, which is how the admin works today). Filled from
   `admin_content_languages` rows of type `exercise`, which are then removed.
2. Creates `exercise_translations`, one row per exercise and language: `name`, `question`,
   `question_body`, `hint`, `solution`, plus `status` and `source_hash` as JSON keyed by field
   (`name`, `question`, `questionBody`, `hint`, `solution`). Deleting the exercise deletes its
   translations; when an exercise loses its question, the question's translated fields are cleared.
3. Creates `exercise_option_translations`, one row per answer option and language. Deleting the
   option deletes its translations.
4. Moves every `exercise`, `question` and `option` row of `admin_content_translations` into
   the new tables (question rows land on the exercise that holds that question, including the
   exercises split by 001), checks the counts, then removes the moved rows. Rows whose exercise,
   question, option or language no longer exists stay where they are. Micro lesson and
   curriculum level translations are not touched.

Rails and the student app do not read translations, so nothing changes for them. Running
`up.sql` twice is refused.

### Order of steps

1. Change 001 is applied.
2. Backup, then `up.sql`.
3. Check: open a micro lesson's language tabs in the 2.0 admin; the exercise, question and option
   translations show as before.

The 2.0 backend picks the new tables up by itself (it checks whether they exist), so the code can be
deployed before or after this change.

### Undo

`down.sql` copies the rows back into `admin_content_translations` / `admin_content_languages`
and drops the two tables and the column.

### Things to know

- `updated_by` is kept per exercise and language, not per field.
- The student app still shows exercises in their original language: serving the translations
  to the app is a later step of the Node API.

### How it was tested

On the same local copy after 001, with sample translations (names, question fields in two
languages, an option, plus an orphan row, a row in an unknown language and a micro lesson row):
the right rows moved (including a question that 001 moved to a split exercise), orphans and micro
lesson rows stayed, statuses and hashes kept per field; removing a question cleared its fields;
deleting the exercise removed its row; `down.sql` restored the original rows exactly; `up.sql`
again worked and a second run was refused. The 2.0 e2e tests save, clear and read back exercise,
question and option translations on both schemas.

---

## 003 Exercise order and "Check type" flag

Needs 001. For the "Micro lesson page: exercise list" design: exercises are dragged into order,
and old exercises whose type the new editor can only guess carry a "Check type" tag.

### What `up.sql` does

1. Adds `exercises.position`, numbered per micro lesson in today's order (by id), and a trigger
   that puts a new exercise (from Rails or the admin) at the end of its micro lesson.
2. Adds `exercises.needs_review` and `exercises.review_note`, and flags:
   - old MCQ (question type 0) and Challenge (1) exercises: the editor opens them as Multiple
     Choice, so someone checks whether they are Single or Multiple Choice;
   - exercises that 001 split out of an exercise with several questions: check the name and type.
   Saving an exercise in the editor clears the flag.

The old-name views do not show these columns, so Rails and the student app are not affected
(the app keeps its own order). Running `up.sql` twice is refused.

### Order of steps

After 001 (and 002): backup, then `up.sql`. The 2.0 backend checks whether the columns exist:
before 003 the list shows exercises by id without drag and without the tag.

### Undo

`down.sql` drops the trigger and the three columns.

### How it was tested

On the local copy: positions 1..n per micro lesson; 313 of 651 exercises flagged (old MCQ /
Challenge plus the 15 split ones); a Rails-style insert through the view lands at the end with
no flag; down, up again, and a refused second run. The 2.0 e2e tests reorder, read the flag and
clear it by saving, with and without the change.

---

## 005 Question template links (generateQuestion)

Needs 001. For generateQuestion Part B ([GENERATE_QUESTION.md](GENERATE_QUESTION.md)): one template
exercise can feed the quizzes of many micro lessons, and each time a quiz is opened the template gives
new numbers.

The template itself needs no new column: it is an exercise stored the way Rails already stores
templates (`questionbank_type = 'template'`, `{{a}}` placeholders in the texts and options, rows in
`bx_block_assessmenttest_variables`). The 1,467 template exercises on dev are served as they are.

### What `up.sql` does

Creates `question_template_links`:

| Column | |
| --- | --- |
| `exercise_id` | the template exercise (`exercises.id`); deleting the exercise deletes its links |
| `micro_lesson_id` | the micro lesson whose quiz uses it; deleting the micro lesson deletes its links |
| `position` | order among the linked templates of that quiz (they come after the quiz's own exercises) |
| `question_count` | how many generated questions the quiz takes from it, 1 to 50 (default 1) |

One link per template and micro lesson (unique). A new table only: Rails, ActiveAdmin and the student
app do not see it and are not affected. Running `up.sql` twice is refused.

### Order of steps

After 001: backup, `check-before.sql` (shows whether 001 is there and how many template exercises
exist), then `up.sql`. The 2.0 backend checks whether the table exists: before 005 the quiz has only
the micro lesson's own exercises, and the link endpoints answer "needs database change 005".

### Undo

`down.sql` drops the table (the template exercises stay).

### How it was tested

Local copy of dev only: up, refused second run, down, up again. The 2.0 e2e tests (with
`TEST_DB_CHANGES=1`) link a template to another micro lesson with 3 questions, save a new template with
`linkTo`, check the quiz gets 4 different generated questions, reorder, unlink, and check that deleting
the template removes its links; without the change they check the "needs 005" answer. The MCP tools
were run against a local API on the dev copy (save with linkTo, 15 questions, quiz, list, unlink).

---

## 006 App auth tokens (app sign-in sessions, verification and reset links)

Needed by the 2.0 app API (`/api/v1`): signup verification, login with Remember Me, refresh, logout
and forgot password. Independent of 001-005.

### What `up.sql` does

Creates `app_auth_tokens`. Only a SHA-256 hash of each token is stored, never the token itself.

| Column | |
| --- | --- |
| `account_id` | the app account (`accounts.id`); deleting the account deletes its tokens |
| `purpose` | `refresh` (a login session), `email_verification` (signup link) or `password_reset` (forgot-password link) |
| `token_hash` | SHA-256 of the token (unique) |
| `family_id` | refresh only: the session; every rotation of one login shares it |
| `remember_me` | refresh only: 30-day sliding session instead of 24 hours |
| `password_version` | fingerprint of the password hash when issued: a password change (here or in Rails) invalidates the token |
| `expires_at`, `absolute_expires_at` | when the token expires; refresh sessions can't be extended past the absolute time |
| `used_at`, `revoked_at`, `revoked_reason`, `replaced_by_id` | single use, revocation (logout, password reset, newer link, reuse detected) and rotation chain |
| `created_ip`, `user_agent` | where the token was issued |

A new table only: Rails, ActiveAdmin and the current app do not see it and are not affected. Running
`up.sql` twice is refused. Expired rows are deleted by the API (kept 30 days after expiry).

### Order of steps

1. **Backup.** `pg_dump` must be the same major version as the server (or newer), otherwise it stops
   with "server version mismatch". Example for a Postgres 16 server:
   `/usr/lib/postgresql/16/bin/pg_dump --format=custom --file=before-006.dump "$DATABASE_URL"`.
   Keep the dump outside the repository (it holds real user data).
2. **`check-before.sql`**, as the API's database user (the `DATABASE_URL` of the 2.0 API). All of
   `ready_no_app_auth_tokens_yet`, `accounts_table_present`, `can_reference_accounts` and
   `can_create_in_public` must be `t`.
3. **Permissions, only if step 2 shows `f`.** `accounts` belongs to the Rails database user (on the
   local copy its owner is `rails`), and the 2.0 API may connect as another user (`tedix` locally).
   The new table's `account_id` is a foreign key to `accounts`, and Postgres only allows creating one
   with the `REFERENCES` privilege on `accounts`. Without it `up.sql` fails with
   `permission denied for table accounts` (and changes nothing: it runs in one transaction).
   As the owner of `accounts` or a superuser (`run_as` is the user shown by step 2):
   ```sql
   GRANT REFERENCES ON accounts TO <run_as>;       -- if can_reference_accounts = f
   GRANT CREATE ON SCHEMA public TO <run_as>;      -- if can_create_in_public = f
   ```
   `REFERENCES` only allows foreign keys to `accounts`: no reading or changing data, and Rails is not
   affected. Run `check-before.sql` again: everything `t`.
4. **`up.sql`, as the same API user**, so the API owns `app_auth_tokens` and needs no further grants.
   (If an admin user runs it instead, grant the API user `SELECT, INSERT, UPDATE, DELETE` on
   `app_auth_tokens` and `USAGE, SELECT` on `app_auth_tokens_id_seq`.)
5. Set `APP_JWT_SECRET` and `APP_WEB_URL` before using the app API (see [APP_API.md](APP_API.md));
   without the table the auth endpoints answer 503 `NEEDS_DB_CHANGE`.

### Undo

`down.sql` drops the table: everyone signed in through the 2.0 app API must sign in again, and unused
verification and reset links stop working.

### How it was tested

Local copy of dev only: check-before, up, refused second run, down, up again. On 2026-12-04 it was
applied to a local copy of prod (`tedix_prod_local`, owner of `accounts`: `rails`, API user: `tedix`):
`up.sql` first failed with `permission denied for table accounts`, then succeeded after
`GRANT REFERENCES ON accounts TO tedix`. Expect the same on Dev and Prod when the 2.0 API's database
user is not the owner of `accounts`. The 2.0 e2e tests
(`test/app-*.e2e-spec.ts`) create the table and cover signup, verification, login, refresh rotation and
reuse detection, logout, forgot password and reset.

---

## 007 Lesson flow (frozen content, backend grading)

Needed by the 2.0 lesson flow (`/api/v1/lessons/{id}/sessions`, `/api/v1/lesson-sessions/...`). Independent
of 001 to 006 (works with or without 001, 002 and 003). `-- @kind additive`: new tables, nullable
columns and indexes only; no existing row is changed or deleted.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `content_versions` | Immutable content of an exercise or micro lesson in one language, with its answer key, stored once per (kind, source, language, content hash). A session uses the versions current when it started; an admin edit makes a new version for later sessions and never changes an old one. `source_id` has no foreign key on purpose: a deleted exercise keeps its versions for running sessions |
| `lesson_session_items` | One row per exercise per session: state, attempts, retry count (counted by the server), hint used, step progress, final answer and result, XP, the frozen version, the seed and generated template values, the last `requestId` and its response. Unique per (session, exercise), so XP is paid once; deleted with its session (cascade); its link to `lesson_attempts` is cleared when Rails deletes the attempt |
| Indexes | the unique constraints, `index_lesson_session_items_on_version` (content_version_id) and `index_lesson_session_items_on_lesson_attempt` (lesson_attempt_id, for the ON DELETE SET NULL when Rails deletes attempts) |
| `lesson_sessions.language_id`, `last_activity_at`, `ended_reason`, `flow_version`, `micro_lesson_versions` | Session language, 24-hour expiry, why it ended, 2 = created by the 2.0 API, frozen micro lesson versions. Nullable, no default (no table rewrite); Rails ignores them |

Rails keeps reading `lesson_sessions` and `lesson_attempts` as before: the 2.0 API writes one
`lesson_attempts` row per finished graded exercise in the Rails format (snapshot built by the server).
Locks: `ADD COLUMN` holds an exclusive lock on `lesson_sessions` for milliseconds; the foreign keys
briefly block writes to `lesson_sessions` and `lesson_attempts`; with Rails busy it gives up after 10
seconds and changes nothing.

### Who runs it

`ALTER TABLE lesson_sessions` needs the **owner** of `lesson_sessions`; `REFERENCES` is not enough.
`check-before.sql` (run as the API user) shows the owner and `can_alter_lesson_sessions`:

- **t** (Hetzner Dev: `tedix` owns the tables): run `up.sql` as the API user. It then owns the new tables.
- **f** (the local copy of prod: `rails` owns them, the API uses `tedix`): run `up.sql` as the owner, then
  give the API user access to the new tables (commands below).

The `api_can_*` columns show whether the API user can write the existing tables the lesson flow uses;
each `f` needs a grant from the owner (below).

### Order of steps (local copy: port 5433, database `tedix_prod_local`, owner `rails`, API user `tedix`)

```sh
cd ~/Desktop/Tedix_Backend_2.0
export DATABASE_URL="$(grep '^DATABASE_URL=' apps/api/.env | cut -d= -f2-)"
mkdir -p ~/Tedix_DB_Backups

# 1. Backup (pg_dump of the server's major version)
/usr/lib/postgresql/16/bin/pg_dump --format=custom --file="$HOME/Tedix_DB_Backups/before-007-$(date +%Y%m%d-%H%M).dump" "$DATABASE_URL"

# 2. Check, as the API user (read-only)
psql "$DATABASE_URL" -f db/changes/007-lesson-flow/check-before.sql

# 3. Apply, as the owner of lesson_sessions (rails), through the postgres superuser
( echo "SET ROLE rails;"; cat db/changes/007-lesson-flow/up.sql ) | sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1

# 4. Give the API user access to the new tables
sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1 <<'SQL'
GRANT SELECT, INSERT, UPDATE, DELETE ON content_versions, lesson_session_items TO tedix;
GRANT USAGE, SELECT ON SEQUENCE content_versions_id_seq, lesson_session_items_id_seq TO tedix;
SQL

# 5. Verify, as the API user (read-only)
psql "$DATABASE_URL" -f db/changes/007-lesson-flow/verify.sql
```

When step 2 shows an `api_can_*` column as `f`, the owner grants it, e.g.
`GRANT INSERT, UPDATE ON lesson_sessions TO tedix;`, `GRANT INSERT ON lesson_attempts TO tedix;`,
`GRANT INSERT ON bx_block_educational_gamification_accounts_event_points TO tedix;`,
`GRANT INSERT, UPDATE ON bx_block_educational_gamification_lesson_progresses TO tedix;`,
`GRANT UPDATE ON accounts, bx_block_profile_profiles TO tedix;` (plus `USAGE` on each table's
`<table>_id_seq` for the inserts), run like step 4.

On a server where the API user owns the tables (`can_alter_lesson_sessions = t`), steps 3 and 4 become
`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/changes/007-lesson-flow/up.sql`.

No API restart is needed: the lesson flow answers 503 `NEEDS_DB_CHANGE` until the tables exist and works
from the next request.

### Undo

`down.sql`, run like `up.sql` (as the owner), drops both tables (with their indexes) and the five columns.
Sessions already created stay in `lesson_sessions` and `lesson_attempts`; open ones can no longer be resumed.

### How it was tested

Unit tests only so far (grading of every type, what the app sees, hashing). Before Dev: on a copy of the
database, check-before, up, refused second run, verify, a full lesson through the API, down, up again.

---

## 008 Puzzle Mix (frozen questions, backend grading)

Needed by the 2.0 Puzzle Mix (`/api/v1/puzzle-mix/...`). **Needs 007** (`content_versions`). `-- @kind additive`:
a new table, nullable columns and indexes only; no existing row is changed or deleted.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `puzzle_mix_session_items` | One row per question of a run (10 at most): position, exercise, frozen content version, seed and generated Template values, state, attempts, retry count (counted by the server), hint used, step progress, final answer, XP, the Rails `puzzle_mix_attempts` row, time spent, the last `requestId` and its response. Unique per (session, position) and per (session, exercise): each exercise is asked at most once per run, so the API names a question by its exercise id. Deleted with its session (cascade); its link to `puzzle_mix_attempts` is cleared when Rails deletes the attempt |
| Indexes | the two unique constraints, `index_puzzle_mix_session_items_on_version` and `index_puzzle_mix_session_items_on_attempt` (partial, for ON DELETE SET NULL) |
| `puzzle_mix_sessions.flow_version`, `language_id`, `last_activity_at`, `ended_reason`, `target_correct`, `question_count` | 2 = created by the 2.0 API, run language, last activity, why it ended, correct answers needed (5), questions in the run. Nullable, no default; Rails ignores them |

Rails keeps reading `puzzle_mix_sessions` and `puzzle_mix_attempts` as before (Shadows, analytics, monthly
winners, profile report): the 2.0 API writes one `puzzle_mix_attempts` row per finished question in the Rails
format, and `shadow_unlocked` as Rails does.

### Order of steps

As 007 (same owner question: `ALTER TABLE puzzle_mix_sessions` needs its owner). After 007:

```sh
psql "$DATABASE_URL" -f db/changes/008-puzzle-mix/check-before.sql
( echo "SET ROLE rails;"; cat db/changes/008-puzzle-mix/up.sql ) | sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1
sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1 <<'SQL'
GRANT SELECT, INSERT, UPDATE, DELETE ON puzzle_mix_session_items TO tedix;
GRANT USAGE, SELECT ON SEQUENCE puzzle_mix_session_items_id_seq TO tedix;
SQL
psql "$DATABASE_URL" -f db/changes/008-puzzle-mix/verify.sql
```

When the API user owns the tables (`can_alter_puzzle_mix_sessions = t`), run `up.sql` directly as it. Each
`api_can_*` column of check-before that is `f` needs a grant from the owner (e.g. `GRANT INSERT, UPDATE ON
puzzle_mix_sessions, puzzle_mix_attempts TO tedix;`, `GRANT INSERT ON account_shadows TO tedix;`, plus `USAGE`
on their `_id_seq`). check-before also lists the two XP events Puzzle Mix awards
(`competition_question_correct_first_attempt` 10, `competition_question_correct_after_retry` 5): both must exist.

No API restart is needed: Puzzle Mix answers 503 `NEEDS_DB_CHANGE` until the table exists.

### Undo

`down.sql`, run like `up.sql`, drops the table and the six columns. Runs already created stay in the Rails
tables; open ones can no longer be resumed.

### How it was tested

Unit tests only so far (`puzzle-mix.spec.ts`: question plan, the full run against a fake database, XP,
Shadow once per lesson). Before Dev: on a copy of the database, check-before, up, refused second run, verify,
a full run through the API, down, up again.

---

## 009 Regular/Template flags (data only)

`-- @kind data`: changes `questionbank_type` of some questions; no Rails table changes shape. Independent of
001 to 008 (works on the original tables and through the 001 views, whose trigger writes `exercises`).
Apply it **with the Regular/Template release** (the 2.0 rule: only a Template with variables generates new values).

| Group | Change | Why |
| --- | --- | --- |
| Regular questions with variables **and** `{{placeholders}}` | `regular` → `template` | Old templates saved as Regular. Under the 2.0 rule they would be left out of Challenge and Puzzle Mix; as Templates they generate again |
| "Template" questions with **no** variables and **no** `{{placeholders}}` | `template` → `regular` | They never change and are already served as saved, but the admin editor treats them as broken templates and refuses to save edits |

Only `questionbank_type` changes (`updated_at` and every other column stay as they are). `up.sql` records the
previous value of every changed row in `db_change_009_questionbank_types`; `down.sql` puts it back (only where the
admin has not changed it since) and drops that table. A second `up.sql` is refused.

Audit of the local prod copy (`before-006.dump`, 2026-12-04; every question with variables or placeholders run
through the 2.0 generator): 31 to Template (30 then generate; 1, question 903, still cannot until its formula is
fixed, and shows as "Template needs fixing"), 293 to Regular. After it, 1,171 Templates with variables (1,136
generate; 35 cannot and are skipped until fixed in the admin panel) and 4 questions with `{{placeholders}}` left
out until fixed. The list of questions to fix by hand is outside the repo (template audit CSV).

### Order of steps

```sh
psql "$DATABASE_URL" -f db/changes/009-template-flags/check-before.sql    # preview: to_template, to_regular
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/changes/009-template-flags/up.sql
psql "$DATABASE_URL" -f db/changes/009-template-flags/verify.sql          # both counts 0
```

Run as a user that can update the questions and create a table in `public` (the API user on Hetzner Dev; on the
local copy the owner `rails`, as for 007). Take a backup first.

### How it was tested

On a restore of `before-006.dump` in a throwaway Postgres, on the original tables and again after applying 001
(views and trigger, changes land in `exercises`): check-before (31, 293), up, refused second run, verify (0, 0),
every column except `questionbank_type` identical while applied, down, and an md5 of all question rows (and of
`exercises`) identical to before. Both lists re-derived independently (Python, raw rows): same rows.

---

## 011 Session time (pause, server clock, Puzzle Mix per lesson)

Needed by the 2.0 Lesson flow and Puzzle Mix from this version on (they answer 503 `NEEDS_DB_CHANGE` without it).
**Needs 007 and 008**; 008 is applied on Dev and stays as it is: everything that changes 008's tables is here.
`-- @kind additive` except one rule made looser (below); no existing row is changed or deleted.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `lesson_sessions.paused_at`, `puzzle_mix_sessions.paused_at` | When the session was paused (app to the background, or the screen left); NULL while active. The status stays `started`, so Rails sees nothing new. Only the flow's start call clears it |
| `puzzle_mix_session_items`: drop `puzzle_mix_session_items_exercise`, add `index_puzzle_mix_session_items_on_exercise` | 008 made (session, exercise) unique. A Template can now come back in a run with other values, so the pair becomes a plain index (position stays unique) |
| `index_puzzle_mix_sessions_one_open_run` | Partial unique index on `puzzle_mix_sessions (account_id, lesson_id)` where `status = 0 AND flow_version = 2`: one run in progress per student and lesson (several lessons can each have one). Rails rows (`flow_version` NULL) are outside it |

The server counts exercise time from its own clock (`last_activity_at` is the time mark, as before) into the
existing `*_session_items.time_spent_seconds`; the app's `timeSpentSeconds` is ignored. Lesson theory and videos are
not timed, so no new time column. `target_correct` and `question_count` (008) are no longer read or written: they stay
in the table, unused (dropping them would change an applied change for nothing).

`up.sql` refuses (nothing changed) when 011 is already applied, when 007 or 008 is missing, or when a student already
has two 2.0 Puzzle Mix runs of one lesson in progress (impossible before 011: one run at a time; check-before
counts them as `open_run_duplicates`).

### Order of steps

As 008 (`ALTER TABLE` needs the owner of the tables):

```sh
psql "$DATABASE_URL" -f db/changes/011-session-time/check-before.sql
( echo "SET ROLE rails;"; cat db/changes/011-session-time/up.sql ) | sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1
psql "$DATABASE_URL" -f db/changes/011-session-time/verify.sql
```

No new table, so no new grant: the API user already updates both tables (check-before `api_can_update_*`).
Deploy the API version that needs 011 after it is applied (the old version keeps working with it applied).

### Undo

`down.sql` drops the two columns and the two indexes and restores 008's unique rule. It refuses (nothing
changed) while a Puzzle Mix run asks one exercise twice (check-before `repeated_exercises_in_runs`): such a run
cannot fit 008's rule. Pause state is lost; sessions, items (with their time) and attempts stay.

### How it was tested

2026-12-09, on a restore of `before-006.dump` in a throwaway Postgres (owner `rails`, API user `tedix`) with 006,
007, 008 (as merged), 009 and 010 applied: check-before (no duplicates, owner can alter, API can update), up,
second up refused, verify (2 columns, unique rule gone, the 2 indexes). The three flows through the real services
as the API user (see 012 for the run): lesson exercise time by the server clock (theory and videos not timed), pause,
resume, lost pause; Puzzle Mix
runs of two lessons in progress at once, a second open run of a lesson refused by the index, Templates repeated in
a run. Then down refused while a run repeats an exercise (nothing changed); with those runs removed on the copy,
down: the 008 layout back (008 `verify.sql` as before); up again.

---

## 012 Training Arena (frozen questions, backend grading, 5-minute clock)

Needed by the 2.0 Training Arena (`/api/v1/training-arena/...`). **Needs 007** (`content_versions`); independent of
008, 009, 010 and 011. `-- @kind additive`: a new table, nullable columns and indexes only; no existing row is changed
or deleted. (Planned as 010 before; renumbered because 010 is the Weekly Challenge change.)

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `arena_session_items` | One row per question of a training run (15): position, lesson, micro lesson, exercise, frozen content version, seed and generated Template values, state, attempts, retry count (counted by the server), hint used, step progress, final answer, XP, the Rails `arena_attempts` row, active time (server clock), the last `requestId` and its response. Unique per (session, position); (session, exercise) indexed, not unique (a Template can come back with other values). Deleted with its session (cascade); its link to `arena_attempts` is cleared when Rails deletes the attempt |
| Indexes on `arena_session_items` | the position unique constraint, `index_arena_session_items_on_exercise`, `index_arena_session_items_on_version`, `index_arena_session_items_on_attempt` (partial, for ON DELETE SET NULL) |
| `index_arena_sessions_one_open_training_run` | Partial unique index on `arena_sessions (account_id, unit_id)` for 2.0 training runs in progress (`arena_type = 0`, no campaign, `status = 0`, `flow_version = 2`): one open run per student and unit, several units each with one. Rails rows and campaign arenas are outside it |
| `arena_sessions.flow_version`, `language_id`, `last_activity_at`, `ended_reason`, `paused_at` | 2 = created by the 2.0 API, run language, the time mark of the server clock, why it ended (`completed`, `exited`, `time_limit`, `restarted`, `replaced`), when it was paused. Nullable, no default; Rails ignores them |

No `target_correct`, `question_count` or `entry_xp`: 10 and 15 are rules of the flow, and the joining XP is read from its
XP event (`training_competition_joined` with the run in the metadata, where Rails `ArenaSession#entry_xp_earned`
looks).

A run has 5 minutes of active time (paused time never counts; no live window). Used up, the run is written as Rails
`timeout` (`status` 2, `completed_at`), as Rails `FinalizeStaleSessionsWorker` does for arenas, with `ended_reason`
`time_limit`. Rails keeps reading `arena_sessions` and `arena_attempts` as before: one `arena_attempts` row per finished
question in the Rails format (`time_taken_in_seconds` at most 300), XP events as Rails. Monthly rewards, Shadows, the
profile report and the subject tier worker read them unchanged. Campaign arenas are not touched.

### Order of steps

As 008 (`ALTER TABLE arena_sessions` needs its owner). After 007:

```sh
psql "$DATABASE_URL" -f db/changes/012-training-arena/check-before.sql
( echo "SET ROLE rails;"; cat db/changes/012-training-arena/up.sql ) | sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1
sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1 <<'SQL'
GRANT SELECT, INSERT, UPDATE, DELETE ON arena_session_items TO tedix;
GRANT USAGE, SELECT ON SEQUENCE arena_session_items_id_seq TO tedix;
SQL
psql "$DATABASE_URL" -f db/changes/012-training-arena/verify.sql
```

check-before also lists the three XP events Training Arena awards (`training_competition_joined` 20,
`competition_question_correct_first_attempt` 10, `competition_question_correct_after_retry` 5): all must exist. No API
restart is needed: Training Arena answers 503 `NEEDS_DB_CHANGE` until the table exists.

### Undo

`down.sql`, run like `up.sql`, drops the table, the partial index and the five columns. Runs already created stay in
the Rails tables (`arena_sessions`, `arena_attempts`); open ones can no longer be resumed.

### How it was tested

2026-12-09, on the same throwaway restore (006 to 011 applied; 5,244 `arena_sessions`, 5,060 of them Rails training
runs still `started`): check-before (owner `rails`, every `api_can_*` t, the 3 XP events), up, second up refused,
verify (5 columns, 1 unique, 3 FKs, 3 indexes, the partial index). Then the three flows through the real services as
the API user (account 3), with the clock moved by setting `last_activity_at` back: 42 checks passed.

- Lesson flow (lesson 7), exercises only: no time column added for theory; a pause on theory counts nothing; `shown`
  after 500 s of theory/video counts nothing and starts the exercise's clock; answered 25 s later: 25 s (the app's
  seconds ignored); a 3,000 s stretch on an exercise counts 300; a pause naming the exercise counts its last 15 s; a
  paused session refuses actions and `shown` (`SESSION_PAUSED`); pause again changes nothing; resumed after 27 h
  paused with nothing counted; left active without a pause call and opened 15 min later: 60 s counted; left active
  3 days, still resumes; exit sets `completed_at` and counts nothing.
- Puzzle Mix: lesson 7 with Templates repeated; lessons 7 and 290 in progress at once, each listed; a second open
  run of a lesson refused by the index; 50 s by the clock (Rails attempt 50); pause, refused action, resume with
  nothing counted, lost pause 60 s; completed at 5 correct with 170 s; `target_correct` / `question_count` NULL.
- Training Arena: units 9 and 8 in progress at once; 100 s then 200 s left; pause keeps 170 s; refused action;
  resumed a day later with 170 s; lost pause (app killed, 400 s): 170 s kept; 200 s more: `time_up`, Rails
  `timeout` / `time_limit`, the late answer not taken, the same response for the same requestId, a new run on the
  next start (never resumed); joining XP 20 read from its event, twice a day; unit 10 completed after 15 questions
  in 150 s, 15 valid `arena_attempts` rows; an exit after an app kill that uses up the time ends as `timeout`;
  campaign arenas untouched.

Then down: table, index and columns gone, the 16 `arena_attempts` rows of the runs kept; up again and verify.

---

## Not a database change: Lego Build

The 12th exercise type of the design (Lego Build Problem) has no question type the student app
knows, so it stays switched off in the type picker until the app supports it (decided
2026-11-26). Turning it on later needs a new question type (14) in Rails and the app; no table
change.

---

## 013 Weekly Challenge flow (frozen exercises, two clocks, one attempt)

Needed by the 2.0 Weekly Challenge (`/api/v1/weekly-challenges`, `/api/v1/weekly-challenge-sessions/...`, see APP_API.md).
Needs 007 (`content_versions`) and 010 (`weekly_challenges.exercise_ids`). `-- @kind additive`: a new table, nullable
columns and indexes only; no existing row is changed or deleted.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `weekly_challenge_session_items` | One row per exercise of a student's session (the admin's exercises, in order, frozen at start): lesson, micro lesson, exercise, frozen content version, Template seed and values, state, attempts, retries, hint used, step progress, final answer, XP, the Rails `weekly_challenge_attempts` row, time spent, last `requestId` and its response. Deleted with its session |
| `weekly_challenge_sessions.flow_version`, `language_id`, `last_activity_at`, `ended_reason`, `paused_at` | 2 = created by the 2.0 API, session language, the server's time mark, why it ended (`completed`, `exited`, `time_limit`, `window_ended`, `challenge_closed`), paused. Nullable, no default; Rails ignores them |
| `index_weekly_challenge_sessions_one_per_student` | Unique (account, challenge) for 2.0 sessions: a challenge is attempted once (the API also refuses when a Rails session exists) |
| `index_weekly_challenge_sessions_on_account_status` | The monthly progress reads a student's completed sessions |

The 5 minutes, the live window and the monthly Shadow rule are rules of the API, not stored. Rails keeps reading
`weekly_challenge_sessions` and `weekly_challenge_attempts` (written in the Rails format, one attempt row per finished exercise).

### Who runs it

`ALTER TABLE weekly_challenge_sessions` needs its **owner**. `check-before.sql` (as the API user) shows the owner and
`can_alter_weekly_challenge_sessions`, and whether students already have duplicate sessions of a challenge (Rails allowed it
only by validation; the API treats any of them as "already attempted").

- **t** (Dev: `tedix` owns the tables): run `up.sql` as the API user.
- **f** (the local copy of prod: `rails` owns them): run it as the owner, then give the API user access:

```sh
cd ~/Desktop/Tedix_Backend_2.0
psql "$DATABASE_URL" -f db/changes/013-weekly-challenge-flow/check-before.sql
( echo "SET ROLE rails;"; cat db/changes/013-weekly-challenge-flow/up.sql ) | sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1
sudo -u postgres psql -p 5433 -d tedix_prod_local -v ON_ERROR_STOP=1 <<'SQL'
GRANT SELECT, INSERT, UPDATE, DELETE ON weekly_challenge_session_items TO tedix;
GRANT USAGE, SELECT ON SEQUENCE weekly_challenge_session_items_id_seq TO tedix;
SQL
psql "$DATABASE_URL" -f db/changes/013-weekly-challenge-flow/verify.sql
```

Take a backup first. The API answers `503 NEEDS_DB_CHANGE` on the Weekly Challenge routes until the table exists.

### Undo

`down.sql` drops the table, the two indexes and the five columns. Sessions and attempts the 2.0 API wrote stay (Rails
format); open ones can no longer be resumed.

### How it was tested

On a throwaway Postgres 16 with `db/rails-full-schema.sql` and every change 001 to 013: up, verify, down, up again, a
second up refused. `test/weekly-challenge.e2e-spec.ts` (with every change applied) covers the admin rules, the list,
one attempt (two starts at once), XP 10 / 5 and Rails attempt rows, `requestId` replay, the 5 minutes running while paused,
the live window ending first, closing in the admin ending sessions at once, the monthly progress, concurrent claims and
carry-over of unclaimed Shadows.

## 014 Periodic and Special Arena (the campaign's 20 questions, one session per student)

Needed by the 2.0 Periodic Arena and Special Arena (`/api/v1/periodic-arena...`, `/api/v1/special-arena...`, see APP_API.md)
and by the admin's campaign questions (Admin > Campaigns: the lessons' Challenge exercises, the 20 questions frozen on save).
Needs 012 (`arena_session_items`, `arena_sessions.flow_version`...; 012 needs 007). `-- @kind additive`: two nullable columns
and an index only; no existing row is changed or deleted.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `campaigns.question_plan` (jsonb) | The campaign's 20 questions, the same for every student, in their order: each slot's exercise, lesson, micro lesson and whether it is a Challenge exercise or an extra question of a Template (values drawn per session). Written by the admin when the lessons are saved or the campaign is published (only when valid), or by the API at the first session of a campaign that has none (published by Rails). Rails ignores it |
| `campaigns.question_plan_at` | When it was frozen |
| `index_arena_sessions_one_per_campaign` | Unique (account, campaign) for 2.0 sessions (`campaign_id` set, `flow_version = 2`): a campaign is played once (the API also refuses when a Rails session exists) |

The sessions' questions use the existing `arena_session_items` (012); the sessions and answers are written in the Rails
format (`arena_sessions` with `arena_type` 1 periodic / 2 special and `campaign_id`, `arena_attempts`), so the Rails
leaderboard build, reward distribution, `FinalizeStaleSessionsWorker` and auto-close keep working. The free entries use the
existing `accounts.freemium_arena_attempts_count`. The 5 minutes, the entry rules and the 20 are rules of the API.

### Who runs it

`ALTER TABLE campaigns` and `CREATE INDEX` on `arena_sessions` need the **owner** of both tables, and that role also needs
`CREATE` on schema `public` for the index. `check-before.sql` (as the API user) shows the owners, `can_alter_*`, the XP events
the arenas award, and students who already have two Rails sessions of one campaign (the copy of prod data has 1: the
index covers 2.0 sessions only, so it is not a problem; the API treats such a student as "already played").

- **Dev** (`tedix` owns the tables, as for 012 and 013): run `up.sql` as the API user.
- **Local copy of prod** (`rails` owns them, and on the copy `rails` has no `CREATE` on `public`): run it through the
  `postgres` superuser. No grant is needed afterwards: no new table or sequence.

```sh
cd ~/Desktop/Tedix_Backend_2.0
# 1. Backup first (pg_dump of the server's major version)
# 2. Check, as the API user (read-only)
psql "$DATABASE_URL" -f db/changes/014-campaign-arenas/check-before.sql
# 3a. Dev (the API user owns the tables)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/changes/014-campaign-arenas/up.sql
# 3b. Local copy of prod (owner rails): as the superuser
sudo -u postgres psql -p 5433 -d tedix_dev_baseline_20261210 -v ON_ERROR_STOP=1 -f db/changes/014-campaign-arenas/up.sql
# 4. Verify, as the API user (read-only): 2 | t | 0, then t | t
psql "$DATABASE_URL" -f db/changes/014-campaign-arenas/verify.sql
```

The API answers `503 NEEDS_DB_CHANGE` on the arena routes until 014 is applied; the admin keeps checking the lessons (and
refusing invalid ones) without it, but freezes nothing. No restart is needed after applying it.

### Undo

`down.sql` drops the two columns and the index. Sessions and answers the 2.0 API wrote stay (Rails format); open ones can
no longer be resumed; frozen questions are lost (the admin freezes them again on the next save, the API at the next start).

### How it was tested

On a throwaway Postgres 16 with `db/rails-full-schema.sql` and every change 001 to 014: `test/campaign-arena.e2e-spec.ts`
(10 tests) covers lesson eligibility and the 20-question breakdown (Templates making up the rest, never past their range;
invalid selections refused, drafts included), the list (audience, countdown, active sponsors only), the first start (free
entry, joining XP once, the same 20 for every student, different questions for a Template's slots), resume, playing to the
end (XP 10 / 5, Rails attempt rows, leaderboard), the free-entry limit and both subscriptions, Special's paywall, the
5 minutes, exit, closing early in the admin (sessions ended at once, the campaign ended now), a Rails campaign frozen at the
first start, and sponsors switched off. Every other e2e suite gives the same results as before the change.

On a copy of prod data (`before-006` restore with 012 and 013 applied): check-before, up (as the superuser; as `rails` it is
refused for lack of `CREATE` on `public`, and the whole change rolls back), verify, down, up again, a second up refused
("already applied"). `campaigns`, `arena_sessions`, `arena_attempts` and `accounts` rows are identical before and after
(md5, the new columns aside). The two live Periodic campaigns of that copy have 42 Challenge exercises (17 Templates) in their
5 lessons: their 20 questions freeze at the first start.

## 015 Account editing (login email change links)

Needed by the 2.0 email change (`POST /api/v1/me/email-change`, `POST /api/v1/auth/email-change/verify` and `/confirm`, see
APP_API.md). Needs 006 (`app_auth_tokens`). `-- @kind additive`: one nullable column and two CHECK constraints on a 2.0 table;
no Rails table is changed and no existing row is changed or deleted. The rest of account editing (profile, password, delete
account) needs no database change: deleting an account anonymises it and uses the Rails status `deleted` that already exists.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `app_auth_tokens.new_email` (varchar 60) | The address a pending email change moves the account to |
| `app_auth_tokens_purpose_check` | Recreated to also allow `email_change` (besides `refresh`, `email_verification`, `password_reset`) |
| `app_auth_tokens_email_change_check` | An `email_change` row must have `new_email` |

An email change link is stored like the other links (SHA-256 hash only): 24 hours, single use, only the newest one works, the
student can cancel it, and it dies when the password changes. Confirming it changes `accounts.email` (and the Rails copy in
`bx_block_profile_profiles.email` when set), ends every session of the account, and stops the links mailed to the old address.

### Who runs it

`ALTER TABLE app_auth_tokens` needs the **owner** of `app_auth_tokens`: on Dev the API user (it ran 006); on the local copy of
prod data the table belongs to `rails`, so run it as `rails` or the superuser. `check-before.sql` (as the API user) shows the
owner, `can_alter_tokens`, and the `api_can_*` privileges account editing needs (all must be `t`).

```sh
cd ~/Desktop/Tedix_Backend_2.0
# 1. Backup first (pg_dump of the server's major version)
# 2. Check, as the API user (read-only): t | t | t, then can_alter_tokens, then every api_can_* t
psql "$DATABASE_URL" -f db/changes/015-account-edit/check-before.sql
# 3. Apply, as the owner of app_auth_tokens
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/changes/015-account-edit/up.sql
# 4. Verify, as the API user (read-only): t | t | t | 0, then t
psql "$DATABASE_URL" -f db/changes/015-account-edit/verify.sql
```

The API answers `503 NEEDS_DB_CHANGE` on the email change routes until 015 is applied; `GET /me` shows
`pendingEmailChange: null`, and the profile, password and delete account routes work without it. No restart is needed.

### Undo

`down.sql` deletes the email change links (pending changes are lost; the students keep their current email), restores the
old purpose check and drops the column. Sessions, verification and reset links are not touched.

### How it was tested

On a copy of prod data (with 006): check-before, up (as `rails`, the owner there), verify, a second up refused ("already
applied"), an `email_change` row without `new_email` refused, down, up again. The table had no row to change. On a
throwaway Postgres 16 with `db/rails-full-schema.sql`, 006 and 015: `test/account.e2e-spec.ts` (7 tests) covers the profile
save, the email change (checks, cancel, newest link only, confirm, every session ended, links to the old address dead, a
link dying on a password change or when the address is taken meanwhile, Google-only accounts), the password change and
deleting an account. Every other e2e suite gives the same results as before the change.

---

## 017 Puzzle Mix with several lessons, a Shadow per lesson per day

Needed by Puzzle Mix runs of 1 to 5 lessons and the daily Shadow (see APP_API.md, "Puzzle Mix"). Needs 007, 008 and 011.
`-- @kind additive`: one new table, two nullable columns, and the one-open-run index of 011 replaced. No existing row is changed
or deleted; Rails ignores all of it.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `puzzle_mix_session_lessons` | The lessons of a run, one row each: position (curriculum order), `planned_questions`, and, once its Shadow is claimed, `shadow_day` (date, India time) and `shadow_reward` (`shadow`, or `xp` when every Shadow was unlocked: it limits the 50 XP to once a day). Deleted with its session |
| `index_puzzle_mix_session_lessons_one_shadow_a_day` | Unique (account, lesson, `shadow_day`): the database itself refuses a second Shadow of a lesson on one day |
| `index_puzzle_mix_session_lessons_on_account_and_day`, `..._on_lesson` | The daily XP check; the admin's "is this lesson used" check |
| `puzzle_mix_session_items.lesson_id` | The lesson of each question. Empty on older rows: the session's lesson |
| `puzzle_mix_sessions.lesson_set` | The selection, ascending ("41,42,43"). Empty on older rows: `lesson_id` |
| `index_puzzle_mix_sessions_one_open_run` | Replaced: one open 2.0 run per student and selection (was: per lesson) |

`puzzle_mix_sessions.lesson_id` stays required: the first lesson with a question in the run. Every existing run, Rails' included,
gets one row in the new table; a Shadow it gave counts for the day (India time) it was completed.

### Order of steps

Run it in one terminal. The database, port and owner are read from `apps/api/.env` and the server, so nothing is applied to
another local copy by mistake: read the line step 0 prints before going on. The superuser applies it, then hands the new table to
the owner of `puzzle_mix_sessions` and lets the API user use it.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/017-puzzle-mix-multi-lesson
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"

# 0. Which database? Stop if it is not the one you mean
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); API=$(psql "$DATABASE_URL" -Atc 'SELECT current_user')
OWNER=$(psql "$DATABASE_URL" -Atc "SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'puzzle_mix_sessions'")
echo "database=$DB port=$PORT api_user=$API owner=$OWNER"

# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-017-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && ls -lh "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'

# 2. Check (read-only): t | t | t | t, and same_first_lesson_open 0. can_alter_tables may be f: the superuser applies it
psql "$DATABASE_URL" -f $C/check-before.sql

# 3. Apply, then the new table's owner and the API user's access
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 < $C/up.sql
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 <<SQL
ALTER TABLE puzzle_mix_session_lessons OWNER TO "$OWNER";
GRANT SELECT, INSERT, UPDATE, DELETE ON puzzle_mix_session_lessons TO "$API";
GRANT USAGE, SELECT ON SEQUENCE puzzle_mix_session_lessons_id_seq TO "$API";
SQL

# 4. Verify (read-only): t | 2 | 1 | t | 0, then t | t | t
psql "$DATABASE_URL" -f $C/verify.sql
```

On Dev, where the API user owns the tables, steps 2 and 4 are the same and step 3 is only
`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql` (back up with `pg_dump --format=custom "$DATABASE_URL"`). Apply it **before**
deploying the code: the code answers `503 NEEDS_DB_CHANGE` on the Puzzle Mix routes until then (no restart needed after). The code
deployed before it keeps working meanwhile; the runs it makes have no row in the new table and the new code reads them by their
one lesson.

### Undo

Go back to the code before 017 first (the new code answers 503 without the table; a running API remembers that it was there, so
restart it). Same terminal, or run step 0 again:

```sh
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 < $C/down.sql
```

It drops the table (which lessons were mixed, and the days) and the two columns, and restores 011's index. Runs, answers, XP and
Shadows stay. It is refused, changing nothing, while a student has two open runs with the same first lesson. Then end the open
runs of several lessons (their XP stays) and run it again:

```sh
sudo -u postgres psql -p "$PORT" -d "$DB" -c "UPDATE puzzle_mix_sessions SET status = 3, ended_reason = 'exited', completed_at = now() AT TIME ZONE 'UTC', paused_at = NULL WHERE status = 0 AND flow_version = 2 AND lesson_set LIKE '%,%'"
```

If everything must go back to the backup, restore it into a new database and point `DATABASE_URL` at it, so the current one is kept:

```sh
sudo -u postgres createdb -p "$PORT" "${DB}_restored" && sudo -u postgres pg_restore -p "$PORT" -d "${DB}_restored" < "$BACKUP"
```

### How it was tested

On a throwaway Postgres 16 with `db/rails-full-schema.sql` and 001 to 015: check-before, up, verify, a second up refused, an open
1.1 next to an open 1.1 + 1.2 accepted, a second open 1.1 refused, down refused while both are open, down, up again.
`test/puzzle-mix.e2e-spec.ts` (10 tests) covers the runs made before the change, the split, one open run per selection, claims sent at
the same time, days on both clock changes, the Special Arena entry the claims give and the admin's delete check. The steps above, the
refused undo and the restore were run as written on a throwaway database with the owner `rails` and the API user `tedix`. Not yet
run on a copy of prod data.

## 018 Periodic and Special Arena: 3 attempts, leagues, results built by the API

Needed by the arenas' 3 attempts, the league and the closing of campaigns in 2.0 (see APP_API.md, "Periodic Arena and Special
Arena"). Needs 014. **Not only additive:** the index that allowed one session per student and campaign is replaced. No row is
deleted and no existing column changes.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `arena_sessions.attempt_number` | 1 to 3. Existing campaign sessions, Rails' included, are numbered in the order they were made; every other row gets 1 |
| `arena_sessions.score_xp`, `score_seconds` | The attempt's score (sum of `arena_attempts.xp_earned`) and ranking time (the active time up to the last finished question, paused time not counted, 300 at most; old Rails sessions: start to last answer). Filled for the existing campaign sessions |
| `arena_sessions_attempt_number` (check) | 2.0 campaign sessions: 1, 2 or 3 |
| `index_arena_sessions_one_per_campaign` | **Dropped**, replaced by the next two |
| `index_arena_sessions_campaign_attempt` | Unique (account, campaign, attempt number) for 2.0 sessions |
| `index_arena_sessions_one_open_attempt` | Unique (account, campaign) for 2.0 sessions in progress |
| `index_arena_sessions_campaign_ranking` | (campaign, account), for the ranking |
| `campaign_leaderboards.arena_session_id`, `time_seconds`, `league`, `attempts_used` | The official result of each student; Rails ignores them |
| `campaigns.results_version` | 2 (the default): the API builds the results when the campaign ends. NULL on the campaigns already ended or closed when the change is applied: nothing is built for them, no late prizes |

**When it is applied, the API starts closing campaigns:** each published campaign that ends from then on gets its leaderboard,
winners and XP prizes from the API within a minute.

### Order of steps

One terminal; the database, port and owner come from `apps/api/.env` and the server. Read the line step 0 prints before going on.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/018-arena-attempts
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"

# 0. Which database? Stop if it is not the one you mean
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); API=$(psql "$DATABASE_URL" -Atc 'SELECT current_user')
echo "database=$DB port=$PORT api_user=$API"

# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-018-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && ls -lh "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'

# 2. Check (read-only): t | t | t, and every api_can_* t. can_alter_tables may be f: the superuser applies it
psql "$DATABASE_URL" -f $C/check-before.sql

# 3. Only if an api_can_* column was f: what closing a campaign writes
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 <<SQL
GRANT SELECT, UPDATE ON campaigns, accounts TO "$API";
GRANT SELECT ON campaign_rewards, reward_gifts TO "$API";
GRANT SELECT, INSERT, UPDATE, DELETE ON campaign_leaderboards TO "$API";
GRANT SELECT, INSERT, UPDATE ON campaign_reward_allocations, active_storage_attachments TO "$API";
GRANT USAGE, SELECT ON SEQUENCE campaign_leaderboards_id_seq, campaign_reward_allocations_id_seq, active_storage_attachments_id_seq TO "$API";
SQL

# 4. Apply
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 < $C/up.sql

# 5. Verify (read-only): 3 | 4 | t | t | t | t | t, then 0 | 0 | 0 | 2
psql "$DATABASE_URL" -f $C/verify.sql
```

On Dev, where the API user owns the tables, step 4 is `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql`. Apply it **before**
deploying the code: the arenas answer `503 NEEDS_DB_CHANGE` until then. The code deployed before it keeps working meanwhile (one
attempt per campaign).

If the Rails app still runs on the same database, its `BuildCampaignLeaderboardsWorker` must not run for campaigns: it adds up every
attempt of a student. Its `AutoCloseExpiredEntitiesWorker` may close a campaign first; the API builds the results all the same.

### Undo

Go back to the code before 018 first, then `down.sql` the same way as step 4. Refused, changing nothing, once a student has a
second attempt. Leaderboards and prizes already built stay, without the league, the time and the best attempt.

### How it was tested

On a throwaway Postgres 16 with `db/rails-full-schema.sql` and 001 to 017: up on existing 2.0, Rails and training sessions (numbers and
scores checked, every existing column the same before and after), verify, a second up refused, down (same data), up again, down
refused with a second attempt. The code before 018 runs its own arena tests (11) on the changed database.
`test/campaign-arena.e2e-spec.ts` (25 tests) covers the attempts, the limits, the parallel starts, the closing and the prizes. A campaign of
5000 students with 3 attempts each closes in about a second. Not yet run on a copy of prod data.

## 019 Guest Flow (Explore without an account)

Needed by the Guest Flow (see APP_API.md, "Guest Flow"). Needs 006. **Additive:** one new table and one new XP event row; no
existing row or column changes.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `app_guest_accounts` | One row per guest account (a normal `accounts` row, not verified, `guest-<uuid>@guest.invalid`): the device (hashed), the 3 minutes, the deadline (`delete_after`), the registration (`conversion_started_at`, `converted_at`, `conversion`) and the cleanup's block (`cleanup_blocked_at`, `cleanup_note`). Foreign key to `accounts`, deleted with it |
| `index_app_guest_accounts_live_device` | Unique: one live guest per device |
| `index_app_guest_accounts_due` | The cleanup's guests past their deadline |
| `bx_block_educational_gamification_event_points` row `guest_aha_completed` | 50 XP (category 0) for the static AHA exercise, once per account. Added only when missing; Rails' `onboarding_challenge_completed` is not changed |

**When it is applied, the API starts its guest cleanup** (every minute): guests not registered by their deadline are deleted with
all their rows. Registered accounts are never touched. A guest with rows in a table the cleanup does not know is not deleted: it is
marked (`cleanup_blocked_at`, `cleanup_note`) and logged. **Rule for new tables:** a column referring to accounts must end in
`account_id` or have a foreign key, so the cleanup sees it.

### Order of steps

One terminal; the database, port and owner come from `apps/api/.env` and the server. Read the line step 0 prints before going on.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/019-guest-flow
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"

# 0. Which database? Stop if it is not the one you mean
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); API=$(psql "$DATABASE_URL" -Atc 'SELECT current_user')
echo "database=$DB port=$PORT api_user=$API"

# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-019-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && ls -lh "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'

# 2. Check (read-only): t | t | t | (t or f) | user, then every column t, then 0
psql "$DATABASE_URL" -f $C/check-before.sql

# 3. Only if an api_can_* column was f: what the guest flow writes and deletes
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 <<SQL
GRANT SELECT, INSERT, UPDATE, DELETE ON accounts, bx_block_profile_profiles, bx_block_educational_gamification_accounts_event_points TO "$API";
GRANT USAGE, SELECT ON SEQUENCE accounts_id_seq, bx_block_profile_profiles_id_seq TO "$API";
SQL

# 4. Apply (can_create_table f: as the superuser, then step 5)
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 < $C/up.sql

# 5. Only when step 4 ran as the superuser: the API user writes the new table
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 -c "GRANT SELECT, INSERT, UPDATE, DELETE ON app_guest_accounts TO \"$API\""

# 6. Verify (read-only): t | t | t | 50 | 0 | t
psql "$DATABASE_URL" -f $C/verify.sql
```

The cleanup deletes guest rows in every learning table (sessions, answers, XP rows, Shadows, tokens, profile...), so the API user
needs DELETE on them as well; on Dev, where it owns the tables, it has it. On Dev step 4 is
`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql`. Apply it **before** deploying the code: `/guest/*` answers `503
NEEDS_DB_CHANGE` until then; everything else works the same.

### Undo

Go back to the code before 019 first, then `down.sql` the same way as step 4. Refused, changing nothing, while a guest that is not
registered exists (wait about 35 minutes after turning the flow off, and check the blocked ones by hand). Registered guests are
normal accounts and stay.

### How it was tested

On a throwaway copy of the prod data (Postgres 16): check-before, up, verify, a second up refused, down refused with a guest, down,
up again, verify. `test/guest.e2e-spec.ts` (25 tests, on `db/rails-full-schema.sql` with 001 to 019) covers the 3 minutes, the AHA
XP, registration by email and Google, login with an existing account, Start over and the cleanup: links at and after the
deadline, locks, unknown tables, foreign keys, polymorphic rows, a failure mid-delete, two cleanups and two starts at once.

## 020 Weekly Challenge: one per grade and week

The 2.0 admin API saves a weekly challenge's week as Monday 00:00 to Sunday 23:59:59 and refuses a second challenge for a grade
whose week is taken: a draft, scheduled, live or closed one keeps its week (a closed one is never replaced). **Additive:** one
unique index, `index_weekly_challenges_one_per_grade_week` on `weekly_challenges (category_id, week_start_date)`, so two admins
saving the same grade and week at the same moment cannot both succeed. No row or column changes; the API works the same before
and after it.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/020-weekly-challenge-grade-week
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"

# 0. Which database? Stop if it is not the one you mean
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port')
echo "database=$DB port=$PORT"

# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-020-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && ls -lh "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'

# 2. Check (read-only): t | user | owner | (t or f) | 0, then no rows
psql "$DATABASE_URL" -f $C/check-before.sql

# 3. Apply (can_create_index f: as the owner or the superuser)
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 < $C/up.sql

# 4. Verify (read-only): t | {category_id,week_start_date}
psql "$DATABASE_URL" -f $C/verify.sql
```

If step 2 shows duplicates (two challenges of one grade with the same week start), `up.sql` refuses to run and changes nothing:
fix them by hand first (only an old Draft is safe to delete). Undo: `down.sql` the same way as step 3.

### How it was tested

On a throwaway copy of the prod data (Postgres 16, 4 weekly challenges, no duplicates): check-before, up, verify, a second up
refused, a duplicate insert refused, down, a duplicate inserted, up refused with check-before listing it.

## 016 Shield activations (the multiplier of an activation)

Needed by `POST /api/v1/shields/{id}/activate` (see APP_API.md, "Activate a Shield"). `-- @kind additive`: one nullable column on the
Rails table `account_shields`, without a default; no existing row is changed. Needs no other change.

### What `up.sql` does

| Object | Purpose |
| --- | --- |
| `account_shields.xp_multiplier` (integer, nullable) | The Shield's multiplier when the student activated it. NULL: not activated by 2.0; the Shield's own multiplier is then used |

A Shield is claimed once and activated once per student, so its one `account_shields` row (unique per account and Shield) is the record
of the activation: `shield_id`, `xp_multiplier`, `activated_at`, `active_until`, `active`. Rails ignores the new column.

### Who runs it

`ALTER TABLE` needs the **owner** of `account_shields` (on the local copy of prod data probably `rails`); `check-before.sql` shows it,
and the privileges the API needs (all must be `t`).

```sh
cd ~/Desktop/Tedix_Backend_2.0
# 1. Backup first (pg_dump of the server's major version)
# 2. Check, as the API user (read-only)
psql "$DATABASE_URL" -f db/changes/016-shield-activations/check-before.sql
# 3. Apply, as the owner of account_shields
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/changes/016-shield-activations/up.sql
# 4. Verify, as the API user (read-only): t | t | 0
psql "$DATABASE_URL" -f db/changes/016-shield-activations/verify.sql
```

Until it is applied, activating answers `503 NEEDS_DB_CHANGE`; the Collection, claiming, and the boost of Shields activated by Rails
work without it. No restart is needed.

### Undo

`down.sql` drops the column. Claims and activations stay; a running boost goes on with the Shield's own multiplier.

### How it was tested

On a throwaway Postgres 16 with `db/rails-full-schema.sql` and every change: check-before, up, verify, a second up refused, down, up
again; the existing columns of every row identical (md5). `test/collection.e2e-spec.ts` covers activation, boost and expiry. Not run yet
on a copy of prod data.

## 021 Sharing XP (share_records)

Needed by `POST /api/v1/shares` (see APP_API.md, "Sharing"). **Additive**: five nullable columns and two unique indexes on the Rails
table `share_records`, and the four Rails share XP events only when missing (10 XP, socializer); no existing row changes.

| Object | Purpose |
| --- | --- |
| `share_records.request_id` (uuid) | The app's id of a share request: a repeated request is answered once |
| `share_records.flow`, `session_id`, `exercise_id` | Which flow, session and exercise the share is about |
| `share_records.reward_key` | `image:<flow>:<session>:<exercise>` or `result:<flow>:<session>`, on the share that got the XP |
| `index_share_records_one_request` | Unique `(account_id, request_id)` |
| `index_share_records_one_reward` | Unique `(account_id, reward_key)` where rewarded: XP once per item |
| event points `lesson_question_shared`, `lesson_scorecard_shared`, `competition_question_shared`, `competition_scorecard_shared` | Added only when missing (they exist on prod) |

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/021-share-records
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup
BACKUP=~/before-021-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | user | owner | (t or f) | t | t | count, then the share events
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply as the owner of share_records
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 < $C/up.sql
# 4. Verify (read-only): 5 | t | t | 4
psql "$DATABASE_URL" -f $C/verify.sql
```

Until it is applied, `POST /shares` answers `503 NEEDS_DB_CHANGE`; nothing else changes. The API user needs INSERT and UPDATE on
`share_records` and USAGE on its id sequence (check-before shows them). Undo: `down.sql` (the share rows and the XP given stay).

### How it was tested

On a throwaway copy of the prod data (Postgres 16, 53 shares, the four events present): check-before, up (no event added), verify, a
second up refused, down, up again. `test/weekly-challenge.e2e-spec.ts` (sharing) and `test/guest.e2e-spec.ts` (a guest's shares deleted
with the guest) cover the API.

---

## 022 TIP voting and parent consent

Needed by TIP competitions with voting and by the parent's consent for physical prizes (see APP_API.md, "TIP Competitions" and
"Parent consent"). **Additive**: nullable columns or columns with a default on three Rails TIP tables, and two new tables. No
existing row changes meaning: every existing competition has no voting window, so it keeps the admin-review flow.

| Object | Purpose |
| --- | --- |
| `tip_competitions.voting_start_date`, `voting_end_date` | The voting window (UTC wall clock, as Rails). Both empty: an old competition (admin review). Check: both or neither, end ≥ start |
| `tip_submissions.upload_count` (default 1, 1–3), `replaced_at` | Uploads used by an entry (the first and up to 2 replacements, only before its first vote) |
| `tip_competition_reward_allocations.opened_at` | When the student opened the prize chest in the app |
| `tip_votes` | One row per voter and entry (unique `(account_id, tip_submission_id)`); a voter's 3 rows are replaced when they change their votes. Cascades with the competition and the entry |
| `parent_consents` | One row per student account (unique): the parent's email and phone, `pending` / `accepted` / `declined`, the SHA-256 of the email link's token and its expiry (14 days) |

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/022-tip-voting-parent-consent
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-022-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | (t or f) | user, then the 3 TIP tables with their owner and can_alter, then t | t | t | t, then counts
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply: as this user when can_create_table and every can_alter are t; otherwise as the owner of the TIP tables
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 < $C/up.sql
# 4. Only when step 3 ran as another user: the API user writes the two new tables (replace api_user)
sudo -u postgres psql -p "$PORT" -d "$DB" -v ON_ERROR_STOP=1 -c "GRANT SELECT, INSERT, UPDATE, DELETE ON tip_votes, parent_consents TO api_user; GRANT USAGE ON SEQUENCE tip_votes_id_seq, parent_consents_id_seq TO api_user;"
# 5. Verify (read-only): 2 | 2 | t | t | t | t
psql "$DATABASE_URL" -f $C/verify.sql
```

`up.sql` refuses to run twice (it stops when `tip_votes` or `parent_consents` already exists).

**Before it is applied** the code works as today: every competition is an old one (no window fields on the admin form, no
votes, no replacing), `PUT /votes` answers `409 VOTING_NOT_OPEN`, `PUT .../submission` `409 SUBMISSION_LOCKED`
(`old_competition`), the parent-consent calls and `reward/open` `503 NEEDS_DB_CHANGE`, and gifts ship as before.
**After it**, the admin form requires a voting window on new competitions (existing ones keep none), and a gift of a
voting competition is shipped only once a parent accepted.

The API notices 022 on its own (no restart needed after applying). Undo: `down.sql` as the owner, then **restart the API**
(it remembers that 022 was there). The votes and the parents' answers are lost; `parent_verified` set by an accepted consent
stays.

### How it was tested

On the e2e databases (the Rails schema, then every change 001–022): `test/tip-voting.e2e-spec.ts` (voting window on the
admin form, replacing up to 3 uploads, votes and changes, ranking with ties, End now during voting, prizes, results, parent
consent accept / decline and shipping, an old competition) and the whole e2e suite. `test/tip-competitions.e2e-spec.ts`,
`guest`, `records`, `app-api` and `admin` also pass on a database **without** 022. Not yet run on a copy of the Dev or prod data.

## 023 XP history events

Needed so that **every XP credit has an XP history row** (see `docs/XP_AND_MONTHLY_REWARDS.md` §5 and APP_API.md "Activate a
Shield"). Four rewards changed `accounts.total_xp` without history; the 2.0 API now credits them only through `XpService`,
with these events. **Additive**: four rows in a Rails table; no existing row changes. Old XP data is not touched.

| Event key | `xp` | `category_type` | Used for |
| --- | --- | --- | --- |
| `shadow_fallback_xp` | 50 | 0 (achiever) | the 50 XP instead of a Shadow (Puzzle Mix, Training Arena, Weekly Challenge claims) |
| `campaign_reward_xp` | 0 | 3 (explorer) | Periodic / Special Arena XP prizes (the amount is on each history row) |
| `tip_reward_xp` | 0 | 3 (explorer) | TIP XP prizes, at Finalize (the amount is on each history row) |
| `monthly_reward_xp` | 0 | 0 (achiever) | monthly reward XP, collected by the student (monthly rewards, a later change) |

None is multiplied by a Shield or Booster. Each history row keeps `source_type` / `source_id` (the session or allocation) and
`base_xp`. These XP values are not Admin settings: Admin › Event Points refuses to change `shadow_fallback_xp` (fixed at 50,
the amount credited and the one the app's texts show; the API credits 50 even if the row were edited elsewhere) and keeps
the three prize events at 0 (each prize sets its own amount).

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/023-xp-history-events
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-023-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | user, then t | t, then no rows
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as this user when can_insert is t; otherwise as the owner shown)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only): 4 rows, xp 50 / 0 / 0 / 0, copies 1
psql "$DATABASE_URL" -f $C/verify.sql
```

`up.sql` refuses to run twice (it stops when one of the four keys exists).

**Apply it before deploying the code that uses it.** Without it, nothing is ever credited without history: a Shadow claim
that would give the 50 XP answers `503 NEEDS_DB_CHANGE` (rare: every Shadow already unlocked), Periodic/Special results wait and
are retried by the background check, and TIP Finalize answers 503. Every other XP flow works as before.

Undo: `down.sql`. It deletes the four events only while no XP history row uses them (history is never deleted); otherwise it
stops and changes nothing. Restart the API afterwards (it remembers that 023 was there).

### How it was tested

`check-before`, `up`, `verify`, a second `up` (refused), `down`, `up` again, and `down` refused once a history row uses an event,
on a database with the Rails schema. On the e2e databases (the Rails schema, then every change 001–023): the whole e2e suite,
with history checks for the 50 XP fallback (Puzzle Mix, Collection), Periodic prizes and TIP Finalize; `src/app-api/xp/xp.service.spec.ts`
(rewards never multiplied, history = balance, Learning badge, a missing event or a bad amount credits nothing). Not yet run on a copy
of the Dev or prod data.

## 024 Monthly reward XP collection

Needed so that students **collect a monthly XP prize** in the app (`POST /me/achievements/monthly/{allocationId}/collect`, APP_API.md
"Monthly titles"). The API credits it through `XpService.awardReward` (an XP history row with the event `monthly_reward_xp` from
023, never multiplied by a Shield) and records on the allocation when it was collected and which history row it wrote, so a second
tap credits nothing. **Additive**: two empty columns and one index on a Rails table; no existing row changes; old XP data is not
touched; Rails ignores the new columns.

| Column / index on `monthly_reward_allocations` | Meaning |
| --- | --- |
| `collected_at timestamptz` | when the student collected the XP prize (null: not collected) |
| `accounts_event_point_id bigint` | the XP history row written then (`bx_block_educational_gamification_accounts_event_points.id`) |
| `index_monthly_reward_allocations_on_account_period (account_id, year, month)` | the student's own list |

The monthly job (runs, priority, thresholds, each title once per student per month) is a later, separate change **025** (step 2b,
`docs/XP_AND_MONTHLY_REWARDS.md` §4).

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/024-monthly-reward-collect
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-024-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | t | t | user; then the pending XP prizes (expected: no rows; see below); then counts
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the table's owner: is_owner t)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only): the two columns, the index, collected 0
psql "$DATABASE_URL" -f $C/verify.sql
```

`up.sql` refuses to run without 023, and to run twice. **Pending XP prizes**: `check-before.sql` lists XP allocations still
`pending` (status 0). After 024 a student can collect those. Rails marks its XP prizes `credited` when it gives them (without
adding the XP: they stay "earned, nothing to collect"), so a pending one is unusual: decide about any listed row before applying.

Without 024 the titles, prizes, gift claims and the popup work; collecting answers `503 NEEDS_DB_CHANGE` and credits nothing.

Undo: `down.sql`. It removes the columns and the index only while no prize has been collected; otherwise it stops and changes
nothing. Restart the API afterwards (it remembers that 024 was there).

### How it was tested

`check-before`, `up` without 023 (refused), `up`, `verify`, a second `up` (refused), `down`, `up` again, and `down` refused once an
allocation is collected, on a database with the Rails schema. On the e2e databases (the Rails schema, then every change 001–024):
the whole e2e suite, with `test/monthly-achievements.e2e-spec.ts` run with and without 024 (collect once with one history row and no
Shield boost, a second and a simultaneous tap refused; without 024 nothing is credited). Not yet run on a copy of the Dev or prod data.

## 025 Monthly rewards job

Needed by the **2.0 monthly job** (`MonthlyJobService`, docs/XP_AND_MONTHLY_REWARDS.md §8) and Admin › Monthly Rewards ›
**Job & thresholds**. **Additive** on Rails tables: no reward, prize or XP changes; only stuck `processing` flags are cleared.

| Added | Meaning |
| --- | --- |
| `monthly_reward_configs.priority` (integer, unique, deferrable) | the order titles are given in; starts as Rails' order (Best Achiever 1 … Best Shadow Finder 9). A config created later goes to the end (a sequence from 100); Admin's reorder numbers them 1, 2, 3… |
| `monthly_reward_configs.criteria` (jsonb, `{}`) | each title's thresholds, set in Admin. `{}` = not set: **the title is skipped** (never given on missing thresholds) |
| `monthly_reward_runs` | one row per month: `source` (`node`, or `rails` for the months Rails already handled), `status` (`completed` / `failed`), `attempts`, `last_error`, `configs` (the settings used: the app shows them for that month), `stats`; unique `(year, month)` |
| `monthly_reward_allocations.run_id` | the run that gave the reward (null for Rails' rewards) |
| unique `index_monthly_reward_configs_on_metric_type` | one config per title (Rails checks it in Ruby only) |
| unique `index_monthly_reward_allocations_one_per_title (account_id, year, month, metric_type)` | each title at most once per student per month (a student can win several titles): the last guard against the same title twice, from the 2.0 job **or Rails' job** if it were left on |

Every month with a Rails allocation, or a config's `last_processed_*`, gets a `rails` run: the 2.0 job never processes it.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/025-monthly-reward-job
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-025-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | t | owner | t | user; then two STOP lists (expected: no rows); then information
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the tables' owner: is_owner t)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only): the columns and 4 indexes; duplicate_priorities 0, months_without_run 0, node_runs 0
psql "$DATABASE_URL" -f $C/verify.sql
```

`up.sql` refuses to run without 024 and to run twice. If `check-before.sql` lists a student with the same title twice in one
month or two configs for one title, `up.sql` cannot create the unique index and stops, changing nothing: decide about those rows first
(nothing is deleted by the change).

**The job** (no switch: Rails is no longer running, the 2.0 API is the only backend). Once 025 is applied the job checks every
10 minutes, but gives nothing while an **active** title has no thresholds (Admin shows "Waiting for thresholds"; "Process now" is
refused): the month waits, it is not given without them. So, after 025:
1. Create a config for each title (prize, Active), then **Apply proposed settings** (the agreed thresholds, numbers of winners
   and order: docs/XP_AND_MONTHLY_REWARDS.md §9) or set them by hand; check a **Preview** of last month.
2. As soon as every active title has thresholds, the job gives last month (India time) once, within 10 minutes; "Process … now"
   in Admin does it at once. A failure saves nothing and is tried again (5 attempts; then "Process now").
Rails' Sidekiq job `processing_monthly_rewards` must stay stopped.

Undo: `down.sql`. It removes what `up.sql` added only while the 2.0 job has written nothing (no `node` run, no allocation with
a run); otherwise it stops and changes nothing. Thresholds and the order set in Admin are lost by an undo.

### How it was tested

`check-before`, `up` without 024 (refused), `up` refused on a student with the same title twice in a month (listed by
`check-before`; nothing changed), `up` with two different titles in one month, `verify` (the `rails` runs of the Rails months), a
second `up` (refused), a config created afterwards (end of the order), a third title in the month accepted and the same title
twice refused by the index, `down`, `up` again, and `down` refused after a `node` run, on a database with the Rails schema. On the
e2e databases (every change 001–025): the whole e2e suite, with `test/monthly-job.e2e-spec.ts` (10 tests).
Not yet run on a copy of the Dev or prod data.

## 026 Competition prize claims

Needed so that students **claim their competition XP prizes** (Periodic Arena, Special Arena, TIP) in the app
(`POST /me/competition-prizes/{prizeId}/claim`, APP_API.md "Competition Prizes and Monthly Prizes"). Once 026 is applied,
an XP prize is only allocated when results are built / a TIP competition is finalized (status
`pending`, no XP, no history row); the claim credits it through `XpService.awardReward` (one XP history row with the event
`campaign_reward_xp` or `tip_reward_xp` from 023, never multiplied by a Shield) and records on the allocation when and with which
history row, so a second claim credits nothing. **Additive**: two empty columns and one index on each of two Rails tables; no existing
row changes; XP already credited stays credited and is never credited again; old XP data is not touched; Rails ignores the new
columns. Monthly prizes keep their own columns (024): the two flows are tracked separately.

| Column / index | Meaning |
| --- | --- |
| `campaign_reward_allocations.credited_at timestamptz`, `tip_competition_reward_allocations.credited_at timestamptz` | when the student claimed the XP prize (null: not claimed in the app) |
| `... .accounts_event_point_id bigint` (both tables) | the XP history row written then (`bx_block_educational_gamification_accounts_event_points.id`) |
| `index_campaign_reward_allocations_on_account_prizes`, `index_tip_competition_reward_allocations_on_account_prizes` `(account_id, created_at)` | the student's own list |

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/026-competition-prize-claim
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-026-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | t | t | user; then the pending XP prizes of finished competitions (expected: no rows); then counts
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the tables' owner: is_owner t)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only): four columns, two indexes, claimed 0
psql "$DATABASE_URL" -f $C/verify.sql
```

`up.sql` refuses to run without 023, and to run twice. **Pending XP prizes**: `check-before.sql` lists XP allocations still
`pending` (status 0) in competitions whose results are out. After 026 a student can claim those. Rails and the 2.0 API mark XP prizes
`credited` when they give them, so a pending one is unusual: decide about any listed row before applying.

**No switch**: applying 026 is what turns claims on. Apply it together with (or after) the app version that shows Competition
Prizes: from then on new arena and TIP XP prizes wait for the student's claim. Without 026, competition XP is credited as before,
when results are built / at Finalize, and the lists show it as `credited`.

Without 026 the lists, details and physical prize claims work; claiming XP answers `503 NEEDS_DB_CHANGE` and credits nothing.

Undo: `down.sql`. It removes the columns and the indexes only while no XP prize has been
claimed in the app; otherwise it stops and changes nothing. Restart the API afterwards (it remembers that 026 was there).

### How it was tested

`check-before`, `up` without 023 (refused), `up`, `verify`, a second `up` (refused), `down`, `up` again, and `down` refused once an
allocation is claimed, on a database with the Rails schema and 001–025. On the e2e databases (the Rails schema, then every change
001–026): the whole e2e suite, with `test/prizes.e2e-spec.ts` (both lists, filters, pages, claims; XP credited once with one history
row, simultaneous taps refused, XP credited before claims never credited again), and the claim-mode cases of
`campaign-arena.e2e-spec.ts` (results build) and `tip-competitions.e2e-spec.ts` (Finalize). Not yet run on a copy of the Dev or prod data.

## 027 Banana Rewards

Needed for the accessories an admin creates (Rewards > Banana Rewards) and the bananas students win after Lessons (APP_API.md "Banana
Rewards"). **Additive**: two new tables; no existing table or row changes. Rails does not see them; its own banana columns on `accounts`
are neither read nor written, so choices made in the old app are not carried over.

| Table | Meaning |
| --- | --- |
| `avatar_accessories` | `name` (unique, whatever the case), `label`, `active`, `position`, and where the overlay goes on the base avatar: `overlay_x`, `overlay_y`, `overlay_width` (%), `overlay_rotation` (degrees). Its images are Active Storage attachments of `record_type` `AvatarAccessory`: `image` (for the Collection) and `overlay_image` (transparent SVG / PNG). The base avatar is a file of the API, not a row |
| `banana_rewards` | one row per banana: open, claimed (`accessory_id`, `claimed_at`: the student owns the accessory; `worn`: on the avatar now) or expired (`expired_at`: ignored until the next completed Lesson) |

The database keeps the rules: one banana per Lesson session, one open banana per student, an accessory once per student, one worn
accessory per student, and an accessory somebody has cannot be deleted.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/027-banana-rewards
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-027-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | the tables' owner | can_reference and can_create: t when this user can run up.sql
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of accounts and lesson_sessions; as another user than the API's: then also the GRANTs below)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): t | 7 | t | t
psql "$DATABASE_URL" -f $C/verify.sql
```

When the API's user (here `tedix`) did not run `up.sql` itself:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON avatar_accessories, banana_rewards TO tedix;
GRANT USAGE, SELECT ON SEQUENCE avatar_accessories_id_seq, banana_rewards_id_seq TO tedix;
```

Without 027 Lessons work as before and give no banana; the new calls answer `503 NEEDS_DB_CHANGE`. After it, students get bananas once an
active accessory with both images exists: nothing is created by the change.

**Applied an earlier version of 027** (before 23 December 2026, 18:00: without the `overlay_` columns)? Run `down.sql`, then `up.sql` again, and create
the accessories again: `verify.sql` shows `overlay f` there.

Undo: `down.sql`, only while no accessory has been claimed; otherwise it stops and changes nothing. Restart the API afterwards (it
remembers that 027 was there).

### How it was tested

`check-before`, `up` as a user without the rights (refused), `up`, `verify` without and with the grants, a second `up` (refused), `down`, `up`
again, and `down` refused once an accessory is claimed, on a throwaway database with the Rails schema and 001-026. `test/banana-rewards.e2e-spec.ts`:
in a database set to the India time zone: the app before and after the change, the admin's checks, the draw, claims (also simultaneous), the avatar, and every rule of the
database. Not yet run on a copy of the Dev or prod data.

## 028 Shadow display

Needed so that a Shadow can show itself during a flow, for now the Weekly Challenge (APP_API.md "Shadow display"). Display only:
`account_shadows` (what students unlocked) and the order they unlock in are neither read nor written. **Additive**: two empty columns on a
Rails table and one new table; Rails ignores them.

| Column / table | Meaning |
| --- | --- |
| `shadows.display_pattern`, `shadows.display_line` | how it shows itself and what it says; both optional, set in Admin (Shadows > Edit) |
| `session_shadow_displays` | the Shadow a session showed: `flow` and `session_id` (one row per session), `shadow_id`, and the `pattern`, `line` and `exercise_id` it started with |

It also gives the five Shadows of the design their pattern and line, found by name: NoGo-AL, DoNada, Pingster, Mr. Doubt and BullieBullie.
**Their silhouettes must be uploaded in Admin**: until then nothing is shown.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/028-shadow-display
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-028-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | the tables' owner | t | t; then the five Shadows
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of shadows and accounts; as another user than the API's: then also the GRANTs below)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): 2 | 3 | t; then the five Shadows with their pattern
psql "$DATABASE_URL" -f $C/verify.sql
# 5. Restart the API (the Admin reads the columns once), then upload the five silhouettes: Admin > Shadows > Edit
```

When the API's user (here `tedix`) did not run `up.sql` itself:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON session_shadow_displays TO tedix;
GRANT USAGE, SELECT ON SEQUENCE session_shadow_displays_id_seq TO tedix;
```

Without 028 the Weekly Challenge works as before and shows no Shadow; choosing a pattern in Admin is refused with the reason.

Undo: `down.sql` (patterns, lines and the record of what was shown are lost; what students unlocked is not touched). Restart the API
afterwards (it remembers that 028 was there).

### How it was tested

`check-before`, `up` as a user without the rights (refused), `up`, `verify` without and with the grants, a second `up` (refused), `down`, `up`
again, on a throwaway database with the Rails schema, 001-027 and the names of the real catalogue. `test/shadow-display.e2e-spec.ts`: the
Weekly Challenge and the Admin before and after the change, the Admin's checks, one stable Shadow per student and session, every
pattern, and that the unlocking sequence is the same whichever Shadow was shown. Not yet run on a copy of the Dev or prod data.

## 029 XP history index

One index, `index_accounts_event_points_on_account_and_date`, on `(account_id, created_at)` of the XP history
(`bx_block_educational_gamification_accounts_event_points`). The table had no index on the student, so reading one student's XP read
everybody's. Made for the statistics (`GET /me/stats`, APP_API.md "Stats"), it helps every per-student read of the history (goals, sharing,
the guest's AHA). **Additive**: no row or column changes; Rails is not affected.

**The API works without it**, only slower. XP cannot be written while the index is built (a few seconds for millions of rows): apply
it at a quiet time. It gives up after 10 seconds if the table is busy, and nothing is changed then.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/029-xp-history-index
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-029-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | user | owner | (t or f) | rows | size, then the table's indexes (none on account_id, created_at)
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (can_create_index f: as the owner or the superuser)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only): t | {account_id,created_at}
psql "$DATABASE_URL" -f $C/verify.sql
```

No restart is needed. Undo: `down.sql` (drops the index).

### How it was tested

`check-before`, `up` as a user who does not own the table (refused), `up`, `verify`, a second `up` (refused), `down`, `up` again, on a throwaway
database. `test/stats.e2e-spec.ts`: the same numbers with and without the index. Speed, synthetic data (2.5 million XP rows, a student
with 4,400 sessions): `GET /me/stats` about 100 ms with it, 320 ms without. Not yet run on a copy of the Dev or prod data.

## 030 Premium grants

Two new tables for the subscriptions (phase 1; APP_API.md "Premium"). **Additive**: no existing table or row changes, and Rails does not see them.

- `premium_grants`: one row per reason for Paid Premium (`subscription`, `gift`, `prize`, `legacy`), with its start and end. The same
  subscription or prize (`source`, `source_ref`) can give Premium only once.
- `billing_audit_log`: who changed what about Premium and billing, with the values before and after. The database refuses to change or
  delete a row.

**Nobody gains or loses Premium when it is applied.** An account with `payment_premium` and no grant keeps its Paid Premium. When such an
account gets its first grant, the API first records what it had as a `legacy` grant without an end, so a subscription that ends later
cannot take it away. `accounts.payment_premium` stays as the summary for analytics, notifications and lists; the API writes it only for
accounts with a grant.

**The API works without it**, as before (`payment_premium` and the XP).

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/030-premium-grants
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-030-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | the owner of accounts | t | t | user; then the accounts and how many have Paid Premium
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of accounts; as another user than the API's: then also the GRANTs below)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): t | 5 | 2 | t; then the same two numbers as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

When the API's user (here `tedix`) did not run `up.sql` itself (no DELETE on purpose: grants are ended, never deleted):

```sql
GRANT SELECT, INSERT, UPDATE ON premium_grants TO tedix;
GRANT SELECT, INSERT ON billing_audit_log TO tedix;
GRANT USAGE, SELECT ON SEQUENCE premium_grants_id_seq, billing_audit_log_id_seq TO tedix;
```

No restart is needed. Undo: `down.sql`, only while no grant is recorded (it refuses otherwise). Restart the API after an undo.

### How it was tested

`check-before`, `up` as a user without the rights (refused), `up`, `verify` without and with the grants, a second `up` (refused), `down`, `up`
again, on a throwaway database with the Rails schema. `test/premium.e2e-spec.ts`: every account identical before and after, the same
answers of the API, legacy Premium kept after a subscription ends, grants that start and run out, the same subscription confirmed five
times at once, the audit log. `test/campaign-arena.e2e-spec.ts`: both arenas with grants. Not yet run on a copy of the Dev or prod data.

## 031 Stripe catalogue

Four new tables for Admin > Subscriptions > Products & prices and for Stripe's messages (phase 2; APP_API.md "Stripe"). **Needs 030.**
**Additive**: no existing table or row changes; the old plan and subscription tables are only read; Rails does not see the new tables.

- `billing_products`, `billing_prices`: the products and prices as last read from Stripe (active, archived, deleted and inline), and Tedix's
  own decision about each price: `review`, `published`, `off_sale`. The database itself refuses to publish a price that is archived,
  deleted, inline or of a kind Tedix cannot sell, a free price for everyone (until 036), and two prices of one product for the same period.
- `billing_sync_runs`: every reading of the catalogue. `billing_events`: Stripe's messages, each once, without their contents.

**Nothing is written to Stripe, and applying it reads nothing from Stripe**: the first reading starts when an admin presses "Read from Stripe".
**The API works without it**: the page says that the change is missing, and Stripe's messages are answered 503 (Stripe sends them again).

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/031-stripe-catalogue
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-031-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | t | user; then the number of old plans and old subscriptions
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as another user than the API's: then also the GRANTs below)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): t | 4 | t; then the same two numbers as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

When the API's user (here `tedix`) did not run `up.sql` itself (no DELETE on purpose):

```sql
GRANT SELECT, INSERT, UPDATE ON billing_products, billing_prices, billing_sync_runs, billing_events TO tedix;
GRANT USAGE, SELECT ON SEQUENCE billing_products_id_seq, billing_prices_id_seq, billing_sync_runs_id_seq, billing_events_id_seq TO tedix;
```

No restart is needed. Undo: `down.sql`, only while no price was ever published (it refuses otherwise). Restart the API after an undo.

### How it was tested

`check-before`, `up` without 030 (refused), `up` as a user without the rights (refused), `up`, `verify` without and with the grants, a second
`up` (refused), `down`, `up` again, on a throwaway database with the Rails schema. `test/stripe-catalogue.e2e-spec.ts`: a simulated Stripe that
answers as its documentation says and fails the test on any request that is not a GET; after every test, all accounts, grants, old plans and
old subscriptions are identical. Not yet run against the real Stripe account, or on a copy of the Dev or prod data.

## 032 Buying Premium

Five new tables for buying a plan on Stripe's payment page (phase 3; APP_API.md "Buying Premium"). **Needs 030 and 031.**
**Additive**: no existing table or row changes, nobody's Premium changes; the old plan and subscription tables are only read.

- `billing_customers`: the Stripe customer of an account, one for Test and one for Live.
- `billing_checkouts`: every payment page opened. At most one is open per account. The page's address is not kept.
- `billing_subscriptions`, `billing_invoices`: the subscriptions and invoices as last read from Stripe. No card, name, email or invoice address.
- `billing_test_accounts`: who sees the prices for test accounts, who added and removed them. Rows are never deleted. 036 removes this table.

**Applying it sells nothing**: buying also needs `BILLING_CHECKOUT_ENABLED=true` and a price put on sale. **The API works without it**: no plans are
shown, buying answers 503, and Stripe's messages about payments are saved as `ignored`.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/032-stripe-purchases
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-032-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | t | t | user; then the accounts, paid Premium and old subscriptions
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as another user than the API's: then also the GRANTs below)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): 5 | t; then the same three numbers as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

When the API's user (here `tedix`) did not run `up.sql` itself (no DELETE on purpose):

```sql
GRANT SELECT, INSERT, UPDATE ON billing_customers, billing_checkouts, billing_subscriptions, billing_invoices, billing_test_accounts TO tedix;
GRANT USAGE, SELECT ON SEQUENCE billing_customers_id_seq, billing_subscriptions_id_seq, billing_invoices_id_seq, billing_test_accounts_id_seq TO tedix;
```

No restart is needed. Undo: `down.sql`, only while nothing was bought (it refuses otherwise). Restart the API after an undo.

### How it was tested

`check-before`, `up` without 030 and 031 (refused), `up`, `verify` without and with the grants as a user that owns nothing, a second `up` (refused),
`down`, `up` again, on a throwaway database with the Rails schema. `test/stripe-purchases.e2e-spec.ts`: a simulated Stripe that answers as its
documentation says and fails the test on any write other than a customer or a payment page. **Not yet run against the real Stripe account**, or on a
copy of the Dev or prod data.

## 033 Payment problems

Six new columns on `billing_subscriptions` and one new table for a renewal that is not paid (phase 5; APP_API.md "Around a renewal"). **Needs 032.**
**Additive**: no existing value changes, nobody's Premium changes, nothing is sent to Stripe.

- `access_phase`, `paid_until`: why the subscription gives Premium now (`paid`, `renewal_check`, `grace`), and until when it was paid.
- `grace_started_at`, `grace_until`, and when its two emails were sent.
- `billing_settings`: one row, `grace_days` = 7; changed in Admin > Subscriptions > Settings.

**The API works without it, except buying**, which stays closed (it needs 034 too): a refused renewal could not be told from one that waits.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/033-payment-problems
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-033-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | t | t | user; then four numbers
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of billing_subscriptions)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): 6 | 7 | t; then the same four numbers as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

When the API's user (here `tedix`) did not run `up.sql` itself: `GRANT SELECT, UPDATE ON billing_settings TO tedix;`

No restart is needed. Undo: `down.sql`, only while no renewal was ever refused. Restart the API after an undo.

### How it was tested

`check-before`, `up` without 032 (refused), `up` as a user without the rights (refused), `up`, `verify` without and with the grant, a second `up` (refused),
`down`, `up` again, on a throwaway database with the Rails schema. `test/stripe-purchases.e2e-spec.ts`: a renewal that waits, one that is refused, late and
wrong messages, a Stripe that does not answer, a changed setting. Not yet run against the real Stripe account, or on a copy of the Dev or prod data.

## 034 Disputes and blocking

One new table and three new columns on `billing_subscriptions` (phase 5; APP_API.md "Bank disputes" and "Blocked accounts"). **Needs 033.**
**Additive**: no existing value changes, nobody's Premium changes, nothing is sent to Stripe.

- `billing_disputes`: the disputes about payments of subscriptions, as last read from Stripe. No evidence, name or card.
- `renewal_off_requested_at`, `renewal_off_requested_by`, `renewal_off_reason`: a renewal that Stripe still has to switch off.

**The API works without it, except buying**, which stays closed.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/034-disputes-and-blocking
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-034-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | t | t | user; then four numbers
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of billing_subscriptions)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): t | 3 | t; then the same four numbers as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

When the API's user (here `tedix`) did not run `up.sql` itself:

```sql
GRANT SELECT, INSERT, UPDATE ON billing_disputes TO tedix;
GRANT USAGE, SELECT ON SEQUENCE billing_disputes_id_seq TO tedix;
```

No restart is needed. Undo: `down.sql`, only while no dispute is recorded and no renewal waits to be switched off. Restart the API after an undo.

### How it was tested

`check-before`, `up` without 033 (refused), `up` as a user without the rights (refused), `up`, `verify` without and with the grants, a second `up` (refused),
`down`, `up` again, on a throwaway database with the Rails schema. `test/stripe-purchases.e2e-spec.ts`: questions, disputes, won, lost, late wins, parts, older
payments, missed messages, blocking with Stripe down. Not yet run against the real Stripe account, or on a copy of the Dev or prod data.

## 035 Price changes

Two new tables (phase 6; APP_API.md "A higher price for subscribers"). **Needs 034.** **Additive**: no existing table or value changes, nobody's Premium
changes, nothing is sent to Stripe or by email. Notices go out only after an admin starts a price change.

- `billing_price_changes`: which price to which, how many days before the renewal, what happens without an answer, who started and stopped it.
- `billing_price_answers`: per subscriber and renewal the text sent, the answer, the sentence agreed to, and what Stripe still has to do. **The proof of the consent: never delete it.**

**The API works without it**, buying too: only Admin > Price changes stays closed.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/035-price-changes
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-035-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | t | t | user; then four numbers
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the user who ran 031 and 032)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): 2 | 9 | t; then the same four numbers as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

When the API's user (here `tedix`) did not run `up.sql` itself:

```sql
GRANT SELECT, INSERT, UPDATE ON billing_price_changes, billing_price_answers TO tedix;
GRANT USAGE, SELECT ON SEQUENCE billing_price_changes_id_seq, billing_price_answers_id_seq TO tedix;
```

No restart is needed. Undo: `down.sql`, only while no price change was ever started. Restart the API after an undo.

### How it was tested

`up` without 034 (refused), as a user without the rights (refused), `check-before`, `up`, `verify` without and with the grants, a second `up` (refused), `down`, `up`
again, on a throwaway database with the Rails schema. `test/stripe-purchases.e2e-spec.ts`: notices, reminders, yes, no, silence, a yes taken back, Stripe down,
an archived price, a price without a yes, stopping. Not yet run against the real Stripe account, or on a copy of the Dev or prod data.

## 036 Plans for everyone

Every price on sale is for every student, a free one (ZeroTest) too. **Needs 032.** **Removes** one 2.0 table and one 2.0 column, nothing of Rails:

- `billing_test_accounts`, with its rows. Who was added and removed, and when, stays in `billing_audit_log`.
- `billing_prices.audience` ("every student" or "test accounts") and the rule `billing_prices_free` (a free price for test accounts only).

No account, subscription, invoice or Premium changes, nothing changes in Stripe, and no price goes on or off sale. A price that is on sale for test accounts
is for every student afterwards: `check-before.sql` lists them.

**Order: the new code first, then this.** The new code works before and after it; before it, only putting a free price on sale answers 503. The code
from before 036 does not work after it.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/036-plans-for-everyone
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-036-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): t | t | owner | t | user; prices on sale for test accounts; the list; then six numbers
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of billing_prices: who ran 031 and 032)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only, as the API's user): t | t | t | t; then the same six numbers as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

No GRANT and no restart are needed. Undo: `down.sql`, not while a free price is on sale (it refuses). It brings back an empty list. Then restart the API,
and as another user than the API's also run the GRANTs of 032 for `billing_test_accounts`.

### How it was tested

`up` without 032 and as a user without the rights (refused), `check-before`, `up`, `verify`, a second `up` (refused), `down` with a free price on sale (refused)
and without one, `up` again, on a throwaway database with the Rails schema. Both Stripe e2e suites run it on a running API, with both prices on sale for every student.
Not yet run on a copy of the Dev or prod data.

## 037 Student feedback (reports, ratings, feedback)

What students send from the six flows (`POST /reports`, `/ratings`, `/feedback`) and Admin › Student Feedback. **Needs no other change.** No new table;
nothing of Rails is removed or renamed.

| Table | New columns |
| --- | --- |
| `bx_block_request_management_report_problems` | `flow`, `session_id`, `exercise_id`, `status` (`new`, `in_progress`, `resolved`; the rows already there become `new`) |
| `ratings` | `flow`, `session_id` |
| `feedback_records` | `flow`, `session_id` |

Five unique indexes, only for rows with a `flow` (the 2.0 app): one report per student and exercise, micro-lesson summary or lesson summary; one rating
and one feedback per student and session. The XP events `report_a_problem`, `rate` and `feedback` (10 XP) are added only when missing.

**Order: any.** Before it, the three new routes answer 503, Admin shows the lists without flow and status, everything else works. **Restart the API
after it**: Admin reads the tables' columns once per start.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/037-student-feedback
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-037-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): three rows, ready_not_applied_yet, can_alter_table, api_can_write, api_can_use_sequence all t; note the rows
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of the tables)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only): 8 | 5 | 3 | 0 | t; then the same rows as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

No GRANT is needed: the columns belong to tables the API already writes. Undo: `down.sql` (every row stays, without its flow, session, exercise and
status), then restart the API.

### How it was tested

`check-before`, `up`, `verify`, a second `up` (refused), `up` as a user without the rights (refused), `down`, `up` again, on a throwaway database with the
Rails schema and rows of the previous app. `test/student-feedback.e2e-spec.ts` runs the API without 037, then with it. Not yet run on a copy of the Dev or
prod data.

## 038 Notifications (students, admins, emails, announcements)

Notifications in the app, the bell of Admin, the queue of emails, and Admin › Announcements (`docs/APP_API.md`, Notifications). **Needs no other change**:
what a feature needs that is not applied (TIP voting, Stripe) is left out by itself. No Rails column or row is changed or removed.

| Table | What is new |
| --- | --- |
| `notifications` (Rails) | `kind`, `data`, `dedupe_key`, `announcement_id`. Empty on the rows already there: those are not shown |
| `unified_notifications` (Rails) | `message_type` (`news`, `service`), who made it, when it was sent, stopped and withdrawn, how many students, how far the sending came, the final numbers. Empty `message_type`: saved in the old page; never sent |
| `notification_emails` | One row per email: to whom, which template, its key, state, tries, reason of failure |
| `admin_alerts`, `admin_alert_reads` | The work that waits for admins, and who read it |
| `notification_settings` | One row, written by the API at its first run: since when notifications run. Nothing older is told |

The unique indexes on `dedupe_key` are what makes a second notification or email about the same thing impossible, also with two servers.

**Order: any.** Before it the app's bell is empty, emails go out at once as today, and Admin › Announcements says that the change is missing (the old
page only saved messages; it never sent one). **Within half a minute after it notifications run, without a restart.** From then on students get
messages and emails: apply it when that is wanted. In Stripe "Send emails about upcoming renewals" stays off (Test and Live), or students get two.

```sh
cd ~/Desktop/Tedix_Backend_2.0
C=db/changes/038-notifications
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' apps/api/.env)"
DB=$(psql "$DATABASE_URL" -Atc 'SELECT current_database()'); PORT=$(psql "$DATABASE_URL" -Atc 'SHOW port'); echo "database=$DB port=$PORT"
# 1. Backup, and check that it can be read (a number above 0)
BACKUP=~/before-038-$DB-$(date +%Y%m%d-%H%M).dump
sudo -u postgres pg_dump -p "$PORT" --format=custom "$DB" > "$BACKUP" && pg_restore -l "$BACKUP" | grep -c 'TABLE DATA'
# 2. Check (read-only): two rows, every yes/no column t; then t | t; then the messages of the old page. Note the rows
psql "$DATABASE_URL" -f $C/check-before.sql
# 3. Apply (as the owner of the two tables)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f $C/up.sql
# 4. Verify (read-only): 13 | 4 | 3 | 0 | t; then the same rows as in step 2
psql "$DATABASE_URL" -f $C/verify.sql
```

Only when the owner of the tables is not the API's user (`table_owner` and `run_as` of step 2 differ), before step 4, as the owner:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON notifications, unified_notifications, notification_emails, admin_alerts, admin_alert_reads, notification_settings TO <api user>;
GRANT USAGE ON SEQUENCE notifications_id_seq, unified_notifications_id_seq, notification_emails_id_seq, admin_alerts_id_seq TO <api user>;
```

Without these rights the API behaves as before the change; nothing fails.

Undo: stop the API, `down.sql`, start the API. It deletes the notifications, emails and waiting work of 2.0; the rows from before 038 stay as they were.
It refuses while an email waits or an announcement is being sent.

### How it was tested

`check-before`, `up`, `verify`, a second `up` (refused), `down`, `up` again, `down` while an email waits (refused), with rows of the previous app, on
throwaway databases: `test/notifications.e2e-spec.ts` (it also runs the API without 038 first) and `test/notifications-premium.e2e-spec.ts`. The other
end-to-end suites run with 038 applied. Not yet run on a copy of the Dev or prod data.
