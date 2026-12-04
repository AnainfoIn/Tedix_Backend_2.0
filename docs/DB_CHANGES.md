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

There is no 004: an earlier draft (a template column on exercises) was dropped before it was applied
anywhere; templates use the existing Rails columns instead.

When a change is applied, write the date in the table above.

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

## Not a database change: Lego Build

The 12th exercise type of the design (Lego Build Problem) has no question type the student app
knows, so it stays switched off in the type picker until the app supports it (decided
2026-11-26). Turning it on later needs a new question type (14) in Rails and the app; no table
change.
