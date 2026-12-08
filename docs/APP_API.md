# App API (/api/v1)

What the Tedix app calls. Separate from the admin API (`/admin/api`): its own tokens, guard, error
format and Swagger groups ("App - Auth", "App - Signup", "App - Master Data" at `/docs`). Swagger has
every field, rule, answer and error code; this page is the overview.

## Setup

| Setting | |
| --- | --- |
| `APP_JWT_SECRET` | required for sign-up / sign-in (32+ characters, not the admin secret); without it those answer 503 |
| `APP_WEB_URL` | web app (FE) address for email links: Dev `https://tedix-fe-dev.anainfo.ai`, Production `https://tedix.eu`. Unset = the Dev address |
| `APP_EXPOSE_VERIFICATION_TOKEN` | **Dev only**, while SMTP is not set up: `true` adds `verificationToken` to the `POST /signup/complete` answer. The API refuses to start with it unless `APP_WEB_URL` is the Dev FE (`*.anainfo.ai`) or localhost |
| `SMTP_ADDRESS`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM` | the same SMTP as Rails. Without SMTP, emails go to the log. Sending also needs the `nodemailer` package: see "Before sending real email" below |
| `MAIL_FOOTER_ADDRESS`, `MAIL_TIKTOK_URL`, `MAIL_X_URL`, `MAIL_INSTAGRAM_URL` | email footer; a social icon is shown only when its link is set |
| `MAIL_REDIRECT_ALL_TO` | local only: every email goes to this inbox (ignored when `NODE_ENV=production`) |
| `TRUST_PROXY` | behind nginx: `1`, so rate limits see the real client IP |
| DB change 007 | `content_versions`, `lesson_session_items` ([DB_CHANGES.md](DB_CHANGES.md)); without it the lesson flow answers 503 `NEEDS_DB_CHANGE` |
| DB change 006 | `app_auth_tokens` ([DB_CHANGES.md](DB_CHANGES.md)); without it the auth endpoints answer 503 `NEEDS_DB_CHANGE`. The API's database user needs `REFERENCES` on `accounts` to apply it (see the 006 steps) |

## Emails

### Before sending real email: the `nodemailer` package

`nodemailer` is **not yet a dependency**: it is not in `apps/api/package.json` or `package-lock.json`.
The Docker image installs only what the lock file lists (`npm ci`), so on a server with `SMTP_ADDRESS`
set, every email fails: the log shows `The nodemailer package is not installed`, and sign-up still
works but answers `verificationEmailSent: false`. Until it is added, keep SMTP unset there (emails
go to the log) and use `APP_EXPOSE_VERIFICATION_TOKEN` on Dev.

To add it, on a machine with npm access, from the repository root:

```sh
npm install nodemailer -w apps/api
```

This updates `apps/api/package.json` and `package-lock.json` together; push both. Do not add it to
`package.json` by hand: `npm ci` refuses a lock file that does not match, and the Docker build fails.

### Templates

Templates live in `apps/api/src/mail/templates`: `layout.html` / `layout.txt` (logo, divider,
footer), one `<name>.html` + `<name>.txt` per email (the middle part) and `partials/button.html`.
Each email is sent as HTML with a plain-text copy; the images (`apps/api/src/mail/assets`, the same
PNGs Rails sends) are attached inline (`cid:`), so they show without loading anything from the web.
Subjects and button labels are in `EMAILS` in `mail/email-templates.ts`. `{{x}}` is escaped,
`{{{x}}}` is inserted as is, and a placeholder with no value is an error. The build copies the
templates and images into `dist` (`nest-cli.json` assets).

| Email | Template | Image | Link valid |
| --- | --- | --- | --- |
| Verify your email address | `verify-email` | waving bear | 24 hours |
| Reset your Tedix password | `reset-password` | bear with notepad | 30 minutes |

### Test emails (local only)

To get real emails in your inbox while developing, use a free SMTP service in your local
`apps/api/.env` only. Dev and Prod keep their own SMTP settings; nothing here changes them.

1. `npm install nodemailer -w apps/api` (once; see "Before sending real email" above).
2. Create a free account at [resend.com](https://resend.com) (3,000 emails a month, 100 a day) and an
   API key ("Sending access" is enough).
3. In `apps/api/.env`:
   ```
   MAIL_TRANSPORT=smtp
   MAIL_FROM=Tedix <onboarding@resend.dev>
   SMTP_ADDRESS=smtp.resend.com
   SMTP_PORT=465
   SMTP_USERNAME=resend
   SMTP_PASSWORD=<the API key>
   MAIL_REDIRECT_ALL_TO=<the email you signed up to Resend with>
   APP_WEB_URL=http://localhost:3000
   ```
4. Restart the API, then sign up or use "Forgot password". The log says
   `Local SMTP: every email goes to ...`; the email arrives with `[to <real recipient>]` in the subject.

Without a verified domain, Resend only delivers to your own address, which is why
`MAIL_REDIRECT_ALL_TO` is needed (it also keeps emails away from the real users in a copied database).
A Gmail account with an app password works the same way (`smtp.gmail.com`, port 465, your Gmail
address as username and `MAIL_FROM`). To see an email without sending it:
`npm run mail:preview -w apps/api` writes both emails as HTML files and prints where.

## Answers

Success: `{ "data": ... }`. Errors, always: `{ "statusCode", "code", "message", "errors"? }`.
`code` says what happened (`EMAIL_ALREADY_REGISTERED`, `TOKEN_EXPIRED`...); `errors` lists field
problems as `{ "field": ["message"] }` (422 `VALIDATION_FAILED`). 429 `RATE_LIMITED` also has
`retryAfterSeconds` and the `Retry-After` header.

## Flows

**Sign-up**
1. `GET /languages`, `/roles`, `/countries` (`isDefault`: Romania), `/countries/{id}/grades`, `/countries/{id}/cities`, `/cities/{id}/schools`.
2. Screen 1: `POST /signup/start` `{ email, password, passwordConfirmation }` → `signupToken` (30 min) and `suggestedUserName`. Don't keep the password.
3. Screen 2: `POST /signup/complete` `{ signupToken, userName, countryId, gradeId, cityId?, schoolId?, firstName?, lastName?, studentPhone?, parentPhone?, parentEmail?, teacherEmail?, appLanguageId?, notificationsAllowed }` → account created (not verified), email sent. Show "Check your mail".
4. "Send it again": `POST /signup/resend-verification` `{ email }` (one per minute).
5. The email opens `{APP_WEB_URL}/EmailLogin?token=ev_...` → `POST /signup/verify-email` `{ token }` → signed in (same answer as login) → home (or the avatar picker when `user.needsAvatarSetup`).

**Sign-in**: `POST /auth/login` `{ email, password, rememberMe }` → `accessToken` (15 min), `refreshToken`, `user`.
Send `Authorization: Bearer <accessToken>`. On 401 `ACCESS_TOKEN_INVALID`: `POST /auth/refresh` `{ refreshToken }`
→ new access AND refresh token (store both). Remember Me: keep the refresh token in persistent storage (30 days
after last use, 90 at most); otherwise session storage (24 hours). Never store the password.
`POST /auth/logout` `{ refreshToken }`; `POST /auth/logout-all` (token) for every device; `GET /auth/me`.

**Sign-in times in `user`** (login, verify-email, refresh and `GET /auth/me`, UTC ISO times):
`loginCount` (every sign-in, verify-email included), `activeSessionLoginAt` (when the current session
signed in) and `priorSessionLoginAt` (the sign-in just before it; `null` on the first one, e.g. "last
seen" / welcome back). They read the Rails columns `accounts.last_sign_in_at` and `previous_sign_in_at`.

**Forgot password**: `POST /auth/password/forgot` `{ email }` (also the "resend" of the check-your-email
screen) → email opens `{APP_WEB_URL}/CreateNewPassword?token=pr_...` → `POST /auth/password/reset/verify`
`{ token }` on load → `POST /auth/password/reset` `{ token, password, passwordConfirmation }` → go to sign-in.

## After sign-in: profile, unit and curriculum

1. `GET /me`: the student (identity, role, language, country, grade, city, school, avatar, XP, goals, sign-in
   times, onboarding flags) and `unit`. No `displayName`: use `userName` (the server still fills the
   Rails `display_name` column for Rails leaderboards and notifications).
2. `GET /me/unit`: the current unit. The saved one, from any grade of the student's country (`unit.grade` =
   that unit's grade; the account grade is `GET /me` → `grade` and never changes here). With none saved,
   the default of the account grade is assigned and saved: among its lessons that have exercises,
   Mathematics first, then the most recently created (never random). `unit: null`
   (`source: "none"`) when the grade has no playable lesson: let the student choose.
3. `GET /curriculum?gradeId=&includeMaterials=`: grade > subjects > masters > mains > units > lessons in
   position order (any grade of the country; without `gradeId`, the selected unit's grade, else the
   account grade), images, and with `includeMaterials=true` each level's cheatsheet, summary PDF and
   summary video (Materials section). `selected` points at the current unit. Per lesson: `playable`,
   `microLessonCount` and `progress` (`opened`, `completion`, `accuracy`, `status`, `activeSessionId`).
4. `PUT /me/unit` `{ unitId }` when the student picks another unit: any grade of their country (e.g. a
   Grade 9 student picks a Grade 12 unit). The account grade stays as it is.
5. Start a lesson: `POST /lessons/{lessonId}/sessions` (below). Only lessons of the student's country.

## Lesson flow

One Swagger group, **App - Lesson** (code: `src/app-api/lesson/`): the session, its micro lessons and their
exercises. Exercises are graded by the server. The app sends what the user chose; it never receives the correct
answers in advance and never reports whether an answer is right. Needs DB change 007.

1. `POST /lessons/{lessonId}/sessions` `{ restart? }`: starts a session (201) or resumes the one active in the
   last 24 hours (200, `session.resumed: true`). The micro lessons and exercises are frozen for the session:
   admin edits made later do not change it, and the same content, option order and generated numbers come
   back after an app restart (`GET /lesson-sessions/{sid}`). Continue at `session.nextExerciseId`.
2. Per micro lesson: `POST .../micro-lessons/{mlId}/opened` when shown; `POST .../micro-lessons/{mlId}/summary-viewed`
   when the summary video played to the end (50 XP once per micro lesson, ever).
3. Per exercise, `POST /lesson-sessions/{sid}/exercises/{eid}/answer` `{ requestId, answer, timeSpentSeconds }` on
   every Check. `result`: `correct` (finished), `wrong` (show Retry; the server counts retries), `step_correct`
   (Tap and Pair, Find the Mistake: keep going). After a wrong answer: `hint` (the next right answer still gives
   5 XP), `solution` (finishes with 0 XP, returns the solution and the correct answer), `skip` (0 XP).
   Memory cards: `reveal` (0 XP, not graded).
4. `POST /lesson-sessions/{sid}/complete` when every exercise is finished (result screen, Rails grade 1 to 10),
   or `exit` to leave early. `GET /lesson-sessions/{sid}/history`: what was answered.

**XP**: 10 when the first answer is right, 5 when right after a wrong answer (with or without Hint), 0 for
Solution and Skip; boosters and shields apply as in Rails. A repeated `requestId` (a UUID per tap, reused
when retrying a failed request) returns the first result: nothing is counted twice.

**Option keys** are opaque strings such as `kR4tVb8QmZ2`. Use them exactly as `content` gives them: they
are fixed for a session (also after resume and in history), differ in every other session, and say
nothing about the answer (not the correct option, a pair or a position). Any other key gets 422
`VALIDATION_FAILED`. `correctAnswer`, `result.finalAnswer` and `exercise.steps` use the same keys.

**Answers** by `content.type.kind`:

| Kind | Types | `answer` |
| --- | --- | --- |
| choice | MCQ, Challenge, True/False, Multiple Choice | `{ optionKeys: ["kR4tVb8QmZ2"] }` |
| blanks | Fill in the Blank, Sequence | `{ blanks: ["kP0aW7sLx3N", "kD9eT2yHq5C"] }` (a tile key per blank, in order) |
| match | Match the Column | `{ pairs: [{ left: "kM1nB6vC8xZ", right: "kF5gH3jK7lQ" }] }` (every left item) |
| pairs | Tap and Pair | `{ pair: ["kW2eR9tY4uI", "kO6pA1sD3fG"] }` (one step per pair; `steps.matchedPairs` lists the pairs found) |
| mistake | Find the Mistake | `{ step: "target", optionKey }`, then `{ step: "reason", optionKey }` (`steps.targetFound` after step 1) |
| value | Number Pattern, Shape Pattern, Rule Discovery | `{ value: "12" }` (numbers: "2,5" = "2.5") |
| numberLine | Number Line | `{ points: [{ key: "kN4mQ7wE1rT", value: "-3" }] }` (every point) |
| memory | Memory Card | none: `reveal` |

Lessons include the exercises of their micro lessons that are not AHA and not challenge-only, in micro
lesson then exercise order. The server also writes the Rails rows (`lesson_sessions`, `lesson_attempts`,
`accounts_event_points`, `lesson_progresses`), so daily goals, grades and monthly winners keep working.
Answer XP rows carry the Rails metadata (`source_type: "LessonAttempt"`, `source_id` = the `lesson_attempts`
id, `session_id`, `lesson_id`, `is_retry`) and the event's description, so Rails reports count them.

## Regular and Template exercises

Every exercise is one of two kinds, and the same rule applies in the lesson flow, Challenge and AHA:

- **Regular**: shown exactly as saved, every time.
- **Template** (`questionbank_type = 'template'` with at least one variable): new values every time a student gets it (a new lesson session item, a new Challenge or AHA attempt). The question, answers, hint and solution of one attempt always use the same values, and the answer is checked against them.

The app never sees variables or `{{placeholders}}`, only the filled text. LaTeX is unchanged by this: a value in a LaTeX argument gets its own braces (`\frac{{a}}{{b}}` with 12 and 4 is sent as `\frac{12}{4}`), and numbers in double braces (`\frac{{1}}{{2}}`) are LaTeX grouping, not placeholders. A Regular exercise that still has `{{name}}` placeholders is left out until it is fixed in the admin panel.

## Challenge and AHA

Same content shape, answer forms and opaque option keys as the lesson flow. Grading is on the server. An attempt is carried by `attemptToken` (signed, valid 24 hours, only for the account that got it): send it with every answer, hint and solution call of that exercise.

| Call | What it does |
|---|---|
| `GET /aha` | The newest AHA exercise of the current unit (`GET /me/unit`, any grade). `404 NO_EXERCISE` when there is none. |
| `POST /challenges` `{lessonId?, microLessonId?, unitId?}` | A random Challenge exercise there (as Rails `challenge_assessment`), in the student's country. `404 NO_EXERCISE` when there is none. |
| `POST /exercise-attempts/answer` `{attemptToken, answer}` | `{result, steps, attemptToken, correctAnswer?}`. For Tap & Pair and Find the Mistake, send the returned `attemptToken` with the next step. |
| `POST /exercise-attempts/hint` `{attemptToken}` | `{hint}` with the values of this attempt. |
| `POST /exercise-attempts/solution` `{attemptToken}` | `{solution, correctAnswer, back?}` (`back`: memory cards). |

Each `GET /aha` or `POST /challenges` starts a new attempt, so a Template gets new values; a Regular exercise is the same each time. `400 ATTEMPT_INVALID`: the token is expired, changed or from another account: get the exercise again.
XP for Challenge and AHA is not given by these calls yet (Rails gives it on submit); it will be added with the agreed XP events.

## Puzzle Mix

The Challenge exercises (Challenge tick) of one lesson, asked one after another until **5 are answered
correctly**; then a **Shadow** is claimed, once per lesson. Replaces the old AI/Python generator: a Template
exercise gets new values for every run, a Regular one is asked exactly as saved. Grading is on the server,
with the lesson flow's answer forms, opaque option keys and `requestId` retries. Needs DB changes 007 and 008.

Named like the lesson flow (`/lessons/{lessonId}/sessions`, `/lesson-sessions/{sessionId}/...`).

| Call | What it does |
|---|---|
| `GET /puzzle-mix/lessons?unitId=` | The unit's lessons (unit from `GET /curriculum`): Challenge exercises (`available`), Shadow already earned, run in progress |
| `POST /puzzle-mix/{lessonId}/sessions` `{restart?}` | Resumes the run of this lesson (200), or starts one (201): up to 10 questions, shuffled and frozen. One run at a time: another lesson's run is ended (`replaced`) |
| `GET /puzzle-mix-sessions/current` | The latest run (any status), or `null` (as Rails `current_session`) |
| `GET /puzzle-mix-sessions/{sessionId}` | A run with its questions (`questions[].exerciseId`) and progress |
| `POST /puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/answer` `{requestId, answer, timeSpentSeconds?}` | Check an answer: `correct`, `wrong` (Retry), `step_correct` |
| `.../exercises/{exerciseId}/hint`, `.../solution`, `.../skip` `{requestId, timeSpentSeconds?}` | After a wrong answer only |
| `POST /puzzle-mix-sessions/{sessionId}/exit` | Leave early; XP earned stays, no Shadow |
| `POST /puzzle-mix-sessions/{sessionId}/shadow` | After a completed run: the next Shadow (or 50 XP when all are unlocked). `409 SHADOW_ALREADY_UNLOCKED` for a lesson already rewarded |

As in the lesson flow, a question is named by its `exerciseId`: each exercise is asked at most once per run.

Rules:

- **Questions**: in order: act on `session.nextExerciseId` (another exercise answers `409 NOT_CURRENT_QUESTION`).
  Up to 10 per run, each exercise once (a Template with values drawn for the run). A lesson with fewer usable
  exercises gives a shorter run: with 3, the run has 3 questions and `targetCorrect` becomes 3. Memory
  cards and AHA exercises are not used. No Challenge exercise: `422 PUZZLE_NOT_AVAILABLE`.
- **End**: the run completes by itself at `targetCorrect` correct answers (`status: completed`). When every
  question is finished without them, it ends as `exited` with `endedReason: out_of_questions` (the app's
  "Incomplete" screen). `progress.stillPossible: false` says early that 5 can no longer be reached.
- **XP**: 10 for a correct first answer, 5 after a wrong answer (with or without Hint), 0 for Solution and Skip.
  Awarded as Rails competitions (`competition_question_correct_*`, `competition_type: puzzle_mix`), booster and
  shield included (`xpCredited`).
- **Time**: no time limit and no timeout. The count-up clock is the app's; send `timeSpentSeconds` with each
  call (300 counted at most per call). `session.timeSpentSeconds` lets the app resume its clock.
- **Resume**: a run in progress is kept until it ends, is exited or replaced, whatever the time.
- **Shadow**: once per lesson per user, however many times the lesson is completed (`session.shadow.canClaim`).

## Tokens

| Token | Lifetime | Rules |
| --- | --- | --- |
| access (JWT) | 15 minutes | ends at once on logout, password change or suspension |
| refresh | 24 hours, or 30 days after last use with Remember Me (90 days at most) | new one on every refresh; reusing a replaced one after 30 s ends the session; within 30 s: 409 `REFRESH_TOKEN_ROTATED` (use the newest) |
| sign-up | 30 minutes | encrypted; holds the email and the password hash between the two screens |
| email verification | 24 hours | single use, only the newest link works |
| password reset | 30 minutes | single use, only the newest link works; resetting ends every session |

Only hashes of refresh, verification and reset tokens are stored.

## Limits

Sign-in: 10 per 15 minutes for an email from one IP, 50 per IP. Sign-up: 20 per hour per IP (each screen).
Verification / reset emails: 1 per minute and 5 per hour per address (each kind), 20 per hour per IP.
Link checks: 30 per 15 minutes per IP. Counters are in memory (one server).

## Changes for the app (frontend)

- New addresses (above) and the `{ data }` / `{ code }` answers; `Authorization: Bearer` instead of the `token` header.
- Screen 1 keeps the `signupToken`, not the password (`localStorage.signUpData` must not hold it).
- `EmailLogin?token=`: call `signup/verify-email` and go home with the returned session.
- `CreateNewPassword?token=`: only `token` now (no `otp_code`); verify on load, then reset.
- Remember Me: store the refresh token, never the password (remove the `email` / `password` cookies).
- Teacher: shown from `/roles` with `signupEnabled: false`; `roleId` can be left out (Student).
- Send `notificationsAllowed` (Allow / Block) and `appLanguageId` (the language selector).
- `cityId` is optional; `countryId` and `gradeId` come from the lists (no fixed 138).
- Lesson flow: option keys are opaque strings from `content` (for example `kR4tVb8QmZ2`), not `g1o1`: send them back unchanged and never derive anything from them; Tap and Pair progress is `steps.matchedPairs` (card key pairs).
- `user.activeSessionLoginAt` / `user.priorSessionLoginAt` (formerly `lastSignInAt` / `previousSignInAt`): the current session's sign-in time and the one before it.
