# App API (/api/v1)

What the Tedix app calls. Separate from the admin API (`/admin/api`): its own tokens, guard, error
format and Swagger groups ("App - Auth", "App - Signup", "App - Master Data" at `/docs`). Swagger has
every field, rule, answer and error code; this page is the overview.

## Dates and times: India time

The whole application uses **one time zone, India (`Asia/Kolkata`, IST, UTC+05:30, no summer time)**, as Rails
(`config.time_zone`): the API (`APP_TIME_ZONE`, `apps/api/src/common/time-zone.ts`), the admin (`apps/admin/src/time.ts`: it
shows and takes India time whatever the admin's computer is set to) and every day, week and month the API counts: Weekly
Challenge weeks (Monday 00:00 to Sunday 23:59:59) and the old monthly Shadow rule, Puzzle Mix days, Training Arena daily XP, campaign
start days, the streak and the daily goal, admin date filters, analytics. Times in the API are instants: ISO strings in UTC
(`2026-12-20T18:30:00.000Z` is Monday 21 Dec 00:00 IST); the app shows them in India time.

## Setup

| Setting | |
| --- | --- |
| `APP_JWT_SECRET` | required for sign-up / sign-in (32+ characters, not the admin secret); without it those answer 503 |
| `APP_WEB_URL` | web app (FE) address for email links: Dev `https://tedix-fe-dev.anainfo.ai`, Production `https://tedix.eu`. Unset = the Dev address |
| `APP_EXPOSE_VERIFICATION_TOKEN` | **Dev only**, while SMTP is not set up: `true` adds `verificationToken` to the `POST /signup/complete` answer. The API refuses to start with it unless `APP_WEB_URL` is the Dev FE (`*.anainfo.ai`) or localhost |
| `SMTP_ADDRESS`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM` | the same SMTP as Rails. Without SMTP, emails go to the log. See "Sending real email" below |
| `MAIL_FOOTER_ADDRESS`, `MAIL_TIKTOK_URL`, `MAIL_X_URL`, `MAIL_INSTAGRAM_URL` | email footer; a social icon is shown only when its link is set |
| `MAIL_REDIRECT_ALL_TO` | local only: every email goes to this inbox (ignored when `NODE_ENV=production`) |
| `TRUST_PROXY` | behind nginx: `1`, so rate limits see the real client IP |
| `API_PUBLIC_URL` | optional: this API's public address, for share links (`https://api.example.com`). Unset = the host of the request; only needed where the proxy does not pass the host on |
| `GOOGLE_CLIENT_ID` | Google sign-in: the OAuth **Web** client ID of the web app (`…apps.googleusercontent.com`; not a secret, no client secret needed). Without it the Google endpoints answer 503. In Google Cloud Console, the client's "Authorized JavaScript origins" must list the web app address |
| `STRIPE_SECRET_KEY` | The Stripe key of one account, Test or Live (`sk_...`, or better a restricted `rk_...`). Never sent to a browser or the app. For the catalogue it needs only **read** on Products, Prices and Subscriptions; for buying also **read** on Invoices, Payment Methods, Setup Intents, Charges and Disputes and **write** on Customers, Checkout Sessions, Subscriptions and (only for "New amount" in Admin) Prices |
| `STRIPE_WEBHOOK_SECRET` | The signing secret (`whsec_...`) of the webhook address `/api/v1/webhooks/stripe`. Without it that address answers 503 and the catalogue is updated once a day or by hand; buying stays closed |
| `BILLING_CHECKOUT_ENABLED` | `true` opens buying ("Buying Premium"). **Off when it is not set.** Switched off again, nobody can buy, and existing subscriptions go on |
| `APP_CHECKOUT_PATH` | the page of the web app Stripe sends the student back to; `/Subscription` when not set |
| DB change 007 | `content_versions`, `lesson_session_items` ([DB_CHANGES.md](DB_CHANGES.md)); without it the Lesson answers 503 `NEEDS_DB_CHANGE` |
| DB change 006 | `app_auth_tokens` ([DB_CHANGES.md](DB_CHANGES.md)); without it the auth endpoints answer 503 `NEEDS_DB_CHANGE`. The API's database user needs `REFERENCES` on `accounts` to apply it (see the 006 steps) |

## Emails

### Sending real email

`nodemailer` is a dependency of `apps/api`. With `SMTP_ADDRESS` set emails are sent; without it they go to the log (use
`APP_EXPOSE_VERIFICATION_TOKEN` on Dev).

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
| Please confirm your child's Tedix prize (to the parent) | `parent-consent` | bear with notepad | 14 days |

### Test emails (local only)

To get real emails in your inbox while developing, use a free SMTP service in your local
`apps/api/.env` only. Dev and Prod keep their own SMTP settings; nothing here changes them.

1. `npm install` (once).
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

**Sign in with Google** (web: Google Identity Services, the "Sign in with Google" button or One Tap, for the Web client ID)
1. `POST /auth/google` `{ idToken, rememberMe }` with the button's `credential`. The API checks the token itself (Google's signature,
   issuer, our client ID, expiry, verified email); nothing else in it is trusted.
2. `status: signed_in` → `session` (the same as login) → home.
3. `status: profile_required` → the sign-up profile screen, prefilled from `prefill` (the email is Google's and not editable) →
   `POST /signup/google/complete` `{ signupToken, userName, countryId, gradeId, …the same fields as /signup/complete, rememberMe }`
   → signed in (201). No verification email: Google verified the address. Nothing is created until this call.

How the account is chosen: by the linked Google account (Rails' `social_identities`, provider `google`), then by the email:
- a verified account: linked and signed in, but only for Gmail and Google Workspace addresses (where Google owns the address).
  Other addresses answer 409 `GOOGLE_LINK_NEEDS_PASSWORD`: sign in with the password, then `POST /auth/google/link` `{ idToken }`;
- a sign-up still waiting for email verification: `profile_required` with its details as `prefill`. On complete it becomes
  verified, its old verification link stops working and its password (chosen by whoever started that sign-up) is replaced:
  the user signs in with Google, or sets a password with "Forgot password". No data is cleared;
- a verified account without a profile (Rails created Google accounts before their profile): `profile_required`, then the profile is added;
- no account: `profile_required`; complete creates a verified account (Rails' `SocialAccount`, `password_source` `social_auto`).

A Google account (`social_auto`) can't sign in with a password (403 `PASSWORD_LOGIN_NOT_AVAILABLE`) until "Forgot password" sets one.
Suspended accounts: 403 `ACCOUNT_DISABLED`, as with login.

**Sign-in times in `user`** (login, verify-email, refresh and `GET /auth/me`, UTC ISO times):
`loginCount` (every sign-in, verify-email included), `activeSessionLoginAt` (when the current session
signed in) and `priorSessionLoginAt` (the sign-in just before it; `null` on the first one, e.g. "last
seen" / welcome back). They read the Rails columns `accounts.last_sign_in_at` and `previous_sign_in_at`.

**Forgot password**: `POST /auth/password/forgot` `{ email }` (also the "resend" of the check-your-email
screen) → email opens `{APP_WEB_URL}/CreateNewPassword?token=pr_...` → `POST /auth/password/reset/verify`
`{ token }` on load → `POST /auth/password/reset` `{ token, password, passwordConfirmation }` → go to sign-in.

## After sign-in: profile, unit and curriculum

1. `GET /me`: the student (`isGuest`: false; true for a guest, see "Guest Flow") (identity, role, language, country, grade, city, school, avatar, XP, goals, sign-in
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
   Each unit also has `backgroundImage`: a link, or `null` (optional; Admin › Curriculum › Unit › Background image). When there
   is one, show it behind the unit's lesson list, filling the area without stretching (CSS `cover`, centred); with `null` keep the
   normal background. It is a portrait JPG or PNG for a phone screen: 9:16, best 1080 × 1920 pixels, at least 720 × 1280, up to
   5 MB. No DB change: it is a file of the unit, like its icon.
4. `PUT /me/unit` `{ unitId }` when the student picks another unit: any grade of their country (e.g. a
   Grade 9 student picks a Grade 12 unit). The account grade stays as it is.
5. Start a lesson: `POST /lessons/{lessonId}/sessions` (below). Only lessons of the student's country.

### Search (the magnifier on Home)

`GET /curriculum/search?q=&type=&page=&perPage=`: the names of every grade, subject, master, main, unit and lesson of the student's
country (from the profile, never from the request; all its grades). Guests too. Micro lessons are not searched.

- **Match**: every word of `q` (1 to 100 characters, so "9" finds Grade 9) is in the item's own name; capital letters, accents and
  word order do not matter ("multimi" finds "Mulțimi").
- **Answer**: `{ query, total, groups: [{ type, total, page, perPage, hasMore, items }] }`, the groups from grade to lesson, without the
  empty ones; nothing found is `groups: []`, not an error. Without `type` each group has its 3 best matches; "see all" is the same
  call with `type` (`page`, `perPage` up to 50).
- **Item**: `id`, `name`, `path` (`{ id, name }` of each level above, `null` for the others) and, for lessons, `playable` (as in
  `GET /curriculum`; `false`: no exercises yet).
- **Order in a group**: the exact name, names that start with the text, names with a word that starts with it, the others; then the grade
  `GET /curriculum` opens by default; then the curriculum's order. A subject taught in several grades is one result per grade.
- **What a tap can do**: a grade to a main: open the curriculum there; a unit: `PUT /me/unit` (not for guests); a lesson: its `path.unit`,
  then start it. Search while typing with a short wait (about 300 ms) and drop answers of an older text.
- No DB change: it reads the curriculum tables as they are.

## Streak and daily goal

The profile's "Your streak" screen (the flame). No DB change: the days come from the completed sessions themselves.

| Call | What it does |
|---|---|
| `GET /me/streak?month=YYYY-MM` | `currentStreak`, `longestStreak`, `streakStartedOn`, `lastActiveOn`, `todayActive`; `streakGoal` (`days`, `reached`, `rewarded`, `options` 2/4/7/10); `dailyGoal` (`lessons`, `completedToday`, `reached`, `rewarded`, `options` 1-4); `calendar` (`month`, `activeDays` of that month, YYYY-MM-DD). Without `month`: the current month. Guests too |
| `PATCH /me` `{ dailyGoal, streakGoal }` | Change the goals at any time (Profile): `dailyGoal` 1, 2, 3 or 4 lessons, `streakGoal` 2, 4, 7 or 10 days; other values `422`. Stored as the Rails enum (`super_easy`… / `easy`…), so the old app shows them too |

`GET /me` → `goals` also has `dailyLessons`, `streakDays`, `currentStreak` and `streakActiveDates` (the days of the current streak).

**On the result screen** (no extra call): the answer that completes a session, in every flow (Lesson, Puzzle Mix, Training Arena,
Weekly Challenge, Periodic and Special Arena), has `goals`: `currentStreak` (after this completion), `streakExtended` (true when it was
the first session completed today: the streak started or went up by one now), `dailyGoalXp` and `streakGoalXp` (the XP each goal gave
now, 0 when none). Every other answer has `goals: null` (also if the check could not run; the session is completed anyway). A Lesson
without exercises completes when its last micro lesson is opened: that answer (`.../micro-lessons/{id}/opened`) has `goals` too.

Rules:

- **Active day**: a day (India time, midnight to midnight) with at least one **completed** learning session: Lesson, Puzzle Mix, Training
  Arena, Weekly Challenge, Periodic or Special Arena, in this app or the old one. Counted once however many. Exited, timed-out and restarted
  sessions do not count, and **signing in does not count** (Rails counted sign-ins; 2.0 no longer writes `streak_active_dates` or `medals`).
- **Streak**: active days in a row ending today, or yesterday while today is still open. A whole day without one resets it to 0; the next
  active day starts it again at 1. It keeps counting after the goal is reached.
- **Daily goal**: different Lessons completed today (repeating a lesson counts once; other flows do not count here).
- **Defaults**: 1 lesson a day and 2 days (also the database defaults).
- **XP** (the existing event points, not boosted by Shields, as other rewards): when a completed session reaches a goal, in the same
  transaction: the daily goal event matching the goal (`daily_goal_1_lesson` 10 … `daily_goal_4_lessons` 40) **once a day**, and the
  streak goal event (`streak_goal_2_days` 20, `_4_days` 50, `_7_days` 100, `_10_days` 150) **once per streak** (metadata
  `streak_started_on`). A goal changed later counts from the next completed session; a streak that already passed a new, lower goal gets
  that goal's XP at its next active day. Both are written to accounts_event_points like every other XP.

## Exercise flows: one shape (Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic and Special Arena)

The six flows are sessions of exercises and answer their common routes with the same names and shapes
(code: `src/app-api/common/exercise-session*.ts`); Swagger shows a response example for each.

| | The same in all of them | Only in one flow |
| --- | --- | --- |
| Routes | `GET {flow}-sessions/current`, `GET {flow}-sessions/{sessionId}`, `POST .../pause`, `POST .../exit`, `POST .../exercises/{exerciseId}/answer` `{ requestId, answer }`, `.../hint`, `.../solution`, `.../skip` `{ requestId }` | start: `POST /lessons/{lessonId}/sessions`, `/puzzle-mix/{lessonId}/sessions`, `/training-arena/{unitId}/sessions` (`{ restart? }`), `/weekly-challenges/{challengeId}/sessions` (no body: attempted once), `/periodic-arena/campaigns/{campaignId}/sessions`, `/special-arena/campaigns/{campaignId}/sessions` (no body: played once). Lesson: `micro-lessons/{microLessonId}/opened`, `micro-lessons/{microLessonId}/summary-viewed`, `exercises/{exerciseId}/shown`, pause `{ exerciseId? }`. Puzzle Mix, Training Arena: the list (`/puzzle-mix/lessons`, `/training-arena/units`), `shadow`. Weekly Challenge: the list (`/weekly-challenges`), `/weekly-challenges/progress`, `/weekly-challenges/shadow`. Periodic / Special Arena: `/{arena}/access`, the list (`/{arena}/campaigns`), `/{arena}/campaigns/{campaignId}/leaderboard` |
| `session` | `sessionId`, `status`, `endedReason`, `paused`, `pausedAt`, `resumed` (start), `startedAt`, `completedAt`, `languageId`, `nextExerciseId`, `nextPosition`, `xpEarned`, `timeSpentSeconds`, `timeSpent`, `progress` | `lessonId` (Lesson, Puzzle Mix) or `unitId`; Lesson `maxXp`, `grade` (result screen, null until completed), `minutes`, `bananaReward` (see "Banana Rewards"); Puzzle Mix and Training Arena `targetCorrect`, `shadow` (`earned`, `unlocked`, `canClaim`, `lessonUnlocked` / `unitUnlocked`); Training Arena `timeLimitSeconds`, `remainingSeconds`, `xp` (`entry`, `answers`, `total`); Weekly Challenge `challengeId`, `title`, `lessonId`, `timeLimitSeconds`, `remainingSeconds`, `endsAt`, `windowEndsAt`, `countsForProgress`; Periodic / Special Arena `campaignId`, `campaignName`, `xp` (`entry`, `answers`, `total`), `timeLimitSeconds`, `remainingSeconds`, `endsAt`, `campaignEndsAt` |
| `session.progress` | `total`, `answered`, `remaining`, `correct`, `correctFirstTry`, `correctAfterRetry`, `solutionViewed`, `skipped` | Lesson `completion` (%); Puzzle Mix and Training Arena `stillPossible` |
| Exercises | `exercises[]`: `exerciseId`, `position`, `state`, `attempts`, `retryCount`, `hintUsed`, `xpAwarded`, `timeSpentSeconds`, `steps`, `microLessonId`, `template`, `gradable`, `content`, `result` (finished) | Lesson groups them as `microLessons[].exercises[]`; Training Arena, Weekly Challenge and the arenas add `lessonId` |
| Action result | `result`, `exercise` (the state above, without content), `xpAwarded`, `xpCredited`, `hint`, `solution`, `correctAnswer`, `session` | Lesson `back` (memory card, `result: revealed`); Training Arena `result: time_up`; Weekly Challenge `result: time_up`, `challenge_ended`; Periodic / Special Arena `result: time_up`, `campaign_ended` |
| Start (Puzzle Mix, Training Arena, Weekly Challenge, the arenas) | `{ availability, session, exercises }`; `availability.available` | Lesson: `{ session, microLessons }` (a lesson without content is `422 LESSON_NOT_AVAILABLE`) |
| Errors | `SESSION_CLOSED`, `SESSION_PAUSED`, `EXERCISE_CLOSED`, `REQUEST_ID_REUSED`, `RETRY_REQUIRED` | `NOT_CURRENT_EXERCISE` (Puzzle Mix, Training Arena, Weekly Challenge: exercises in order); Lesson `NOT_GRADABLE`; Weekly Challenge `ALREADY_ATTEMPTED`, `CHALLENGE_NOT_AVAILABLE`; the arenas `ALREADY_ATTEMPTED`, `CAMPAIGN_NOT_AVAILABLE`, `402 PAYMENT_REQUIRED` |

The 9 routes above (start included) are the same in each flow; then each has its own: the Lesson 3 (`opened`,
`summary-viewed`, `shown`: 12 routes), Puzzle Mix and Training Arena 2 (the list and `shadow`: 11 routes). All three end by themselves: the Lesson and Training
Arena when the last exercise is finished, Puzzle Mix at 5 correct answers; `exit` (leaving early) answers the
session in all three. A Lesson memory card is answered like any exercise, with `{ "reveal": true }`. The list calls give
`exerciseCount` (exercises per run). `shown` is the Lesson's only: there theory and videos sit between the
exercises; in Puzzle Mix and Training Arena the exercises come one after another (and in Training Arena a
call that restarts the clock would bypass the 5 minutes).

## The six flows compared (what is the same, what differs on purpose)

| | Lesson | Puzzle Mix | Training Arena | Weekly Challenge | Periodic Arena | Special Arena |
|---|---|---|---|---|---|---|
| Questions frozen at start (content versions, Template values per item) | yes | yes | yes | yes (the admin's exercises, in order) | yes (the campaign's frozen 20, same for all) | yes (same) |
| Entry | free | free | free | free | profile complete; 3 free competitions for life, then Premium (Paid, or Learning: 1000 XP) | profile complete; Premium (Paid, or Learning: 1000 XP) and 5 Shadows |
| Sessions | one open per lesson | one open per lesson | one open per unit | **one per challenge, ever** | **one per campaign, ever** | **one per campaign, ever** |
| Countdown | none | none | **5 min of active time** (pause stops it) | **5 min of active time** (pause stops it) | **5 min of active time** per attempt (pause stops it) | same as Periodic |
| Live window (admin) | none | none | **none** | start → end (7 days at most) | from_date → to_date (countdown to start shown) | same as Periodic |
| Ends | last exercise | 5 correct, or out of questions | 15th question, or 5 min used (`time_limit`) | all exercises, 5 min (`time_limit`), window (`window_ended`), closed (`challenge_closed`) | all 20, 5 min (`time_limit`), end (`campaign_ended`), closed (`campaign_closed`) | same as Periodic |
| Resume after the app was away | paused: nothing counted; no pause call: 60 s of the time away at most | same | same, never past the 5 minutes | same, while the live window is open | same, while the campaign is live | same as Periodic |
| Joining XP | — | — | 20 (`training_competition_joined`, 2 a day) | — | `main_stage_competition_joined`, once per campaign | `special_arena_competition_joined`, once per campaign |
| Answer XP | lesson keys | 10 / 5 | 10 / 5 | 10 / 5 | 10 / 5 | 10 / 5 |
| Reward | lesson grade | Shadow (lesson) | Shadow (unit, 10 correct) | Shadow per 2 consecutive correct challenges | league, leaderboard, campaign prizes (best of 3 attempts) | same as Periodic |
| Subject tier updated when it ends | — | yes | yes | — | yes | yes |

Shared by all: server-side grading, opaque option keys, retries with Hint / Solution / Skip after a wrong answer, a repeated
`requestId` answering its first response (never twice the XP), time counted by the server (one stretch at most 5 minutes; Rails
attempt rows at most 300 s), every read checking expiry first (a session past its time is ended even if the app never comes back).

**Subject tier.** When a Puzzle Mix or arena session ends (completed, timed out, left, closed, restarted), the student's tier of
each subject in it is updated as Rails `SessionTierUpdateService` does (`student_subject_tiers`, one `tier_histories` row per
session and subject; 100 points for a first-try answer, less after retries or a hint, 0 for Solution / Skip; Puzzle Mix up to
20 % less for the time; tier 1 at 80 %+ ... 5 under 20 %). The Rails profile shows them (`subject_tiers`). Rails runs it only when
it finalizes a session itself; the old app's attempt rows never carried the subject, so no tier exists yet on the copy of prod
data: they start with the 2.0 flows. A failure there is logged and never fails the call. A session Rails finalizes itself
(campaign auto-close) is counted by Rails once, never twice.

## Lesson

One Swagger group, **App - Lesson** (code: `src/app-api/lesson/`): the session, its micro lessons and their
exercises. Exercises are graded by the server. The app sends what the user chose; it never receives the correct
answers in advance and never reports whether an answer is right. Needs DB changes 007 and 011.

1. `POST /lessons/{lessonId}/sessions` `{ restart? }`: starts a session (201) or resumes the open one, paused or
   not, however long ago (200, `session.resumed: true`; sessions never expire). The micro lessons and exercises are frozen for the session:
   admin edits made later do not change it, and the same content, option order and generated numbers come
   back after an app restart (`GET /lesson-sessions/{sid}`). Continue at `session.nextExerciseId`.
2. Per micro lesson: `POST .../micro-lessons/{mlId}/opened` when shown; `POST .../micro-lessons/{mlId}/summary-viewed`
   when the summary video played to the end (50 XP once per micro lesson, ever).
3. Per exercise, `POST /lesson-sessions/{sid}/exercises/{eid}/shown` when it appears on screen (its clock starts;
   again after going back to theory or a video), then `POST /lesson-sessions/{sid}/exercises/{eid}/answer` `{ requestId, answer }` on
   every Check. `result`: `correct` (finished), `wrong` (show Retry; the server counts retries), `step_correct`
   (Tap and Pair, Find the Mistake: keep going). After a wrong answer: `hint` (the next right answer still gives
   5 XP), `solution` (finishes with 0 XP, returns the solution and the correct answer), `skip` (0 XP).
   Memory cards: `answer` with `{ "reveal": true }` (`result: revealed`, the back in `back`, 0 XP, not graded).
4. The Lesson completes by itself when its last exercise is finished: that answer's `session.status` is `completed`,
   with `grade` (Rails grade 1 to 10) and `minutes` for the result screen; daily goals count it. A Lesson without
   exercises completes when its last micro lesson is `opened`. `summary-viewed` still works after completion (the
   video can come after the last exercise). `exit` leaves early. What was answered: `GET /lesson-sessions/{sid}`
   (every exercise with its `result` once finished). `GET /lesson-sessions/current`: the latest Lesson, any status,
   or `null` (see "The current call" below).
5. `POST /lesson-sessions/{sid}/pause` `{ exerciseId? }` when the app goes to the background or the
   Lesson screen is left (see "Time and pause" below).

**XP**: 10 when the first answer is right, 5 when right after a wrong answer (with or without Hint), 0 for
Solution and Skip; an active Shield multiplies it (see "Activate a Shield"). A repeated `requestId` (a UUID per tap, reused
when retrying a failed request) returns the first result: nothing is counted twice.

**Option keys** are opaque strings such as `kR4tVb8QmZ2`. Use them exactly as `content` gives them: they
are fixed for a session (also after resume and in finished results), differ in every other session, and say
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
| memory | Memory Card | `{ reveal: true }` (Lesson: turns the card over, not graded) |

**Drawing a Number Line** (`content` of kind `numberLine`, in every flow):

```json
"line": { "min": 0, "max": 10 },
"points": [{ "key": "kN4mQ7wE1rT", "label": "a", "position": 2 }, { "key": "kD9eT2yHq5C", "label": "b", "position": 6 }]
```

- `line`: whole numbers, one tick each. From 0 to at least 10, one past the furthest point; it starts below 0 only when a point is negative.
- A marker goes at `(position - min) / (max - min)` of the line's width. Its text is the app's: `?`, or `a = ?` from `label` (formatted
  text, as every option). `position` `null` (not set in Admin): no marker.
- `position` is the value the student has to read. It is sent because the marker cannot be drawn without it: never show it as text, in
  an accessibility label or in a log before the exercise is finished. Answers are checked by the server as before, and every point needs one.

Lessons include the exercises of their micro lessons that are not AHA and not challenge-only, in micro
lesson then exercise order. The server also writes the Rails rows (`lesson_sessions`, `lesson_attempts`,
`accounts_event_points`, `lesson_progresses`), so daily goals, grades and monthly winners keep working.
Answer XP rows carry the Rails metadata (`source_type: "LessonAttempt"`, `source_id` = the `lesson_attempts`
id, `session_id`, `lesson_id`, `is_retry`) and the event's description, so Rails reports count them.

## Regular and Template exercises

Every exercise is one of two kinds, and the same rule applies in the Lesson and the AHA of Explore:

- **Regular**: shown exactly as saved, every time.
- **Template** (`questionbank_type = 'template'` with at least one variable): new values every time a student gets it (a new lesson session item, a new AHA attempt). The question, answers, hint and solution of one attempt always use the same values, and the answer is checked against them.

The app never sees variables or `{{placeholders}}`, only the filled text. LaTeX is unchanged by this: a value in a LaTeX argument gets its own braces (`\frac{{a}}{{b}}` with 12 and 4 is sent as `\frac{12}{4}`), and numbers in double braces (`\frac{{1}}{{2}}`) are LaTeX grouping, not placeholders. A Regular exercise that still has `{{name}}` placeholders is left out until it is fixed in the admin panel.

## Puzzle Mix

The Challenge exercises (Challenge tick) of **1 to 5 lessons of one unit**, asked one after another until **5 are
answered correctly**; then a **Shadow** is claimed, each lesson once a day. Replaces the old AI/Python generator: a
Template exercise gets new values for every run, a Regular one is asked exactly as saved. Grading is on the server,
with the Lesson's answer forms, opaque option keys and `requestId` retries. Needs DB changes 007, 008, 011 and 017.

| Call | What it does |
|---|---|
| `GET /puzzle-mix/lessons?unitId=` | The unit's lessons (unit from `GET /curriculum`): `availability` and `available` of each alone (see Availability below), `selectable` (can be picked in a mix), `shadowUsedToday` and `shadowAvailableAt`, run in progress; `maxLessons` (5) and `activeSessions` (every open run with its `lessonIds`) |
| `POST /puzzle-mix/sessions` `{lessonIds, restart?}` | Resumes the run of this selection, in any order (200), or starts one (201): 10 questions split over the lessons and frozen. A selection where no run can be made: 200 with `availability`, `session: null`. `422` (`errors.lessonIds`): none, more than 5, or lessons of different units |
| `POST /puzzle-mix/{lessonId}/sessions` `{restart?}` | The same for one lesson |
| `GET /puzzle-mix-sessions/current` | The latest run (any status), or `null` (see "The current call" below) |
| `GET /puzzle-mix-sessions/{sessionId}` | A run with its exercises (`exercises[].exerciseId`, `lessonId`) and progress |
| `POST /puzzle-mix-sessions/{sessionId}/exercises/{exerciseId}/answer` `{requestId, answer}` | Check an answer: `correct`, `wrong` (Retry), `step_correct` |
| `.../exercises/{exerciseId}/hint`, `.../solution`, `.../skip` `{requestId}` | After a wrong answer only |
| `POST /puzzle-mix-sessions/{sessionId}/pause` | App to the background or screen left: the clock stops (see "Time and pause") |
| `POST /puzzle-mix-sessions/{sessionId}/exit` | Leave early; XP earned stays, no Shadow |
| `POST /puzzle-mix-sessions/{sessionId}/shadow` | After a completed run: the next Shadow (or 50 XP when all are unlocked, with an XP history row `shadow_fallback_xp`; `503 NEEDS_DB_CHANGE` without DB change 023). Refusals: see "Shadow" below |


Rules:

- **Selection**: show the lessons with `selectable: true`. `available` is about a run of that lesson alone: a lesson with 4
  Regular exercises is not `available`, but can be picked with others. The same lesson twice counts once.
- **Questions**: always 10, from the Challenge exercises of all the lessons' micro lessons (see "Choosing the
  questions" below), in order: act on `session.nextExerciseId` (`409 NOT_CURRENT_EXERCISE` otherwise).
- **End**: the run completes by itself at 5 correct answers (`targetCorrect`, never lowered; a correct answer
  after retries counts, each question once) (`status: completed`). When every
  question is finished without them, it ends as `exited` with `endedReason: out_of_questions` (the app's
  "Incomplete" screen). `progress.stillPossible: false` says early that 5 can no longer be reached.
- **Result per lesson**: `session.lessons[]` (`lessonId`, `name`, `planned`, `answered`, `correct`), in curriculum order.
  `planned: 0`: the lesson had nothing to ask and the others took its share.
- **XP**: 10 for a correct first answer, 5 after a wrong answer (with or without Hint), 0 for Solution and Skip.
  Awarded as Rails competitions (`competition_question_correct_*`, `competition_type: puzzle_mix`, the question's own
  lesson), multiplied while a Shield is active (`xpCredited`).
- **Time**: no time limit and no timeout; the server counts the active time (see "Time and pause").
  `session.timeSpentSeconds` lets the app resume its count-up clock.
- **Resume**: a run in progress is kept until it ends, is exited or restarted, whatever the time. One open run per
  **selection**: 1.1 and 1.1 + 1.2 can both be open (`activeSessions`). `restart: true` ends the run of that selection only
  (`restarted`). An old Rails run of one of the lessons still open is ended (`replaced`) when 2.0 starts one.
- **Shadow**: each lesson once a day. See below.

### Shadow: each lesson once a day

- A completed run gives **one** Shadow when at least one of its lessons has not given one that day **and** has a correct answer
  in the run. The claim uses up **every** lesson of the run for that day (not those with `planned: 0`).
- It is always the next Shadow in album order: the next day the same lesson gives the next one, not the same one again.
- The **day** is the one the run was **completed**, in **India time** (`PUZZLE_DAY_TIME_ZONE` = `Asia/Kolkata`, the application's one time zone), however late it is claimed. A run
  completed on Monday and claimed on Tuesday uses Monday; Tuesday's Shadow is still there.
- A run of lessons already used can be played as often as wanted: XP, no Shadow.
- Every Shadow already unlocked: 50 XP instead, at most **once a day per student** (Puzzle Mix claims).
- Training Arena (per unit) and Weekly Challenge Shadows have their own rules and do not use a lesson up.

`session.shadow`: `earned` (completed), `unlocked` (this run gave it), `canClaim`, `lessonUnlocked` (every lesson of the run is
used that day), `lessonsUsedToday`, `availableAt` (the next midnight India time when they are all used today, else `null`) and
`blockedReason`. A refused claim has the same reason in `errors.reason`:

| `blockedReason` | Claim answers | When |
| --- | --- | --- |
| `session` | `409 SHADOW_ALREADY_UNLOCKED` | this run's Shadow was already claimed |
| `lesson_today` | `409 SHADOW_ALREADY_UNLOCKED`, `errors.shadowAvailableAt` while that day lasts | all its lessons gave a Shadow that day |
| `no_correct_answer` | `409 SHADOW_NOT_EARNED` | its unused lessons have no correct answer |
| `daily_xp` | `409 SHADOW_ALREADY_UNLOCKED` | every Shadow is unlocked and that day's 50 XP were claimed |
| `null`, not completed | `409 SESSION_NOT_COMPLETED` | fewer than 5 correct answers |

## Training Arena

The Challenge exercises (Challenge tick) of **all the lessons and micro lessons of one unit**, 15 per run, asked
one after another. With **at least 10 correct answers** (a correct answer after retries counts; each question
once) the run earns a **Shadow**, once per unit. Same building blocks as Puzzle Mix (frozen questions, grading
on the server, opaque option keys, `requestId` retries, Template values drawn per run). Needs DB changes 007 and 012.
The app browses the curriculum (`GET /curriculum`) down to a unit only, then uses these calls.

| Call | What it does |
|---|---|
| `GET /training-arena/units?mainId=` | The main's units: `availability` and `available` of each (see Availability below), Shadow already earned, run in progress (`activeSessionId`) |
| `POST /training-arena/{unitId}/sessions` `{restart?}` | Resumes the unit's run in progress (200), or starts one (201): 15 questions, shuffled and frozen, plus the joining XP. A unit where no run can be made: 200 with `availability`, `session: null` |
| `GET /training-arena-sessions/current` | The latest training run (any status), or `null` (see "The current call" below) |
| `GET /training-arena-sessions/{sessionId}` | A run with its exercises (`exercises[].exerciseId`, `lessonId`, `microLessonId`, `timeSpentSeconds`) and progress |
| `POST /training-arena-sessions/{sessionId}/exercises/{exerciseId}/answer` `{requestId, answer}` | Check an answer: `correct`, `wrong` (Retry), `step_correct`, or `time_up` (the 5 minutes ran out first: not checked, the run is ended) |
| `.../exercises/{exerciseId}/hint`, `.../solution`, `.../skip` `{requestId}` | After a wrong answer only |
| `POST /training-arena-sessions/{sessionId}/pause` | App to the background or screen left: the clock stops, `remainingSeconds` is kept |
| `POST /training-arena-sessions/{sessionId}/exit` | Leave early; XP earned stays, no Shadow |
| `POST /training-arena-sessions/{sessionId}/shadow` | After a completed run with 10+ correct: the next Shadow (or 50 XP when all are unlocked). `409 SHADOW_NOT_EARNED` under 10; `409 SHADOW_ALREADY_UNLOCKED` (`errors.reason`: `session` or `unit`) |

Rules:

- **Questions**: always 15, from the Challenge exercises of all the micro lessons of every lesson of the unit
  (lessons of the user's country; see "Choosing the questions" below), in order: act on `session.nextExerciseId`
  (`409 NOT_CURRENT_EXERCISE` otherwise).
- **End**: the run completes only when all 15 questions are finished (correct, Solution or Skip),
  whatever the score (`status: completed`, `endedReason: completed`), or it ends when its 5 minutes are used up
  (`status: timeout`, `endedReason: time_limit`; no Shadow, XP earned stays). `progress.stillPossible: false` says the
  10 can no longer be reached (the run goes on, for XP). `shadow.earned` / `shadow.canClaim` say whether to show the claim.
- **Runs per unit**: one run in progress per student and unit; several units can each have one. Starting a unit
  again resumes its run (`resumed: true`); `restart: true` ends it (`endedReason: restarted`) and starts a new one.
  Runs of other units are never touched. A run is resumed with the active time it had left, however long ago it
  was left; a run whose 5 minutes are used up is never resumed (start begins a new one). There is no admin live
  window (unlike Main Stage and Special arenas). An old Rails run of the unit still open is ended (`replaced`) when
  2.0 starts one.
- **XP**: joining 20 (`training_competition_joined`, at most 2 a day, Rails day in Asia/Kolkata, as Rails); 10 for a
  correct first answer, 5 after a wrong answer (with or without Hint), 0 for Solution and Skip
  (`competition_question_correct_*`, `competition_type: training`, `source_type: ArenaSession`). `session.xp`:
  `entry`, `answers`, `total` (base XP); `xpCredited` per answer: multiplied while a Shield is active.
- **Time**: **5 minutes of active time** per run (`session.timeLimitSeconds` 300), counted by the server (see "Time
  and pause"). `session.remainingSeconds` is the time left: the app runs its countdown from it while the run is on
  screen and takes the server's value after every call. Kept per exercise (`exercises[].timeSpentSeconds`) and per
  run (`session.timeSpentSeconds`, `timeSpent`).
- **Shadow**: once per unit per user, Rails training runs included (`shadow.unitUnlocked`).
- **Data for Monthly Rewards**: Rails rows as Rails writes them: `arena_sessions` (`arena_type` 0, `unit_id`,
  `status`, `completed_at`, `shadow_unlocked`, `total_questions`), one `arena_attempts` row per finished question
  (`status`, `is_retry`, `retry_count`, `xp_earned`, `time_taken_in_seconds`, snapshot with `sub_category_id`) and
  the XP events above. Training Champion and Best Shadow Finder read them unchanged.


## Collection (Shadows and Shields)

Profile > Collection: the Shadows album (one page per Shield) and the Shields ("App - Collection" in Swagger). Activating a Shield needs DB change 016; the rest needs none.

| Call | What it does |
| --- | --- |
| `GET /collection` | `summary` (Shadows and Shields: `unlocked` / `total`), `activeBoost` (the Shield boosting XP now, or `null`) and `currentShieldId` and every Shield with its `status`, `progress`, `boost` and `categories`, each with its Shadows: all in sequence |
| `POST /shields/{shieldId}/claim` | "Claim": unlocks a Shield whose Shadows are all unlocked. Answers the Shield, now with its content and image, and the new `summary`. `409 SHIELD_NOT_COMPLETE` (`errors.shadows`: `4 of 6`) otherwise |
| `POST /shields/{shieldId}/activate` | "Activate": starts the XP boost of a claimed Shield. No body. Answers `newlyActivated`, `activeBoost` and the Shield. `409 SHIELD_NOT_CLAIMED`, `SHIELD_ALREADY_USED`, `SHIELD_BOOST_RUNNING` |

- **Structure**: `shields[]` → `categories[]` → `shadows[]`. `position` (Shield, category) and `slot` (Shadow, counted through the whole
  Shield) are the sequence, from 1, the order Shadows are earned in. One call has everything; nothing is repeated.
- **Current Shield**: `currentShieldId` is the first active Shield with a Shadow still to earn. It moves on as soon as all Shadows are
  earned; the finished Shield stays `claimable` until claimed. `null`: every Shadow is earned. Claim and activation never change it.
- **Guests**: `403 ACCOUNT_REQUIRED` on all three routes. Shadows earned as a guest are there after registering.
- **Final catalogue**: Shields, Shadow Categories and Shadows are predefined. Admins only edit names, the Shadow tagline, content and
  images; the change shows at once to everyone, and progress is not touched. Creating, deleting and reordering answer 405; changing a
  Shield's effect, `active`, a category's Shield or a Shadow's category answers 422. A replaced image is kept (attachment
  `previous_image`, listed as `previousImages` in the admin).
- **Status of a Shield**: `coming_soon` (no Shadows yet), `locked`, `claimable` (every Shadow unlocked, not claimed) and `unlocked`
  (claimed: kept for good, whatever changes later).
- **Locked items stay secret**: a locked Shadow has only `id`, `slot` (its number in the album) and `unlocked: false`; a Shield not
  claimed has no `content` and no `imageUrl`. The app draws its placeholder.
- **Nothing is earned here**: Shadows come from Puzzle Mix, Training Arena and Weekly Challenge (their `.../shadow` calls, the next
  Shadow in album order). Call `GET /collection` again after one of those claims.
- **Claim is safe to repeat**: two taps or two devices unlock the Shield once; a repeat answers 200 with `newlyUnlocked: false`.
- **Inactive Shields** are hidden, except from students who already have the Shield or one of its Shadows; they cannot be claimed.
- **Rails rows**: one `account_shields` row as Rails' `shields/:id/unlock` (`unlocked_at`, `active = false`, not activated). Claiming
  does not start the XP boost. The API's database user needs `INSERT` and `UPDATE` on `account_shields` (and `USAGE` on its id
  sequence).
- `content` is cleaned HTML (formatting and safe links only), here and in the `.../shadow` answers.

### Activate a Shield (XP boost)

- **Rules** (Rails `shields/:id/activate`): the Shield is claimed; each Shield is activated **once, ever**; **one Shield at a time**.
  The boost starts at once and lasts the Shield's duration (days, weeks or calendar months). It cannot be paused or stopped.
- **`boost.status`**: `locked` (not claimed), `available`, `active`, `expired` (used). Show "Activate" when `boost.canActivate`.
  Run the countdown from `remainingSeconds` and call `GET /collection` again at 0.
- **Safe to repeat**: while the Shield is active, another tap answers 200 with `newlyActivated: false` and the same times. Activations
  of one student run one after the other (the account row is locked): two taps or two devices start one boost.
- **What is multiplied**: the XP of Lessons (answers and summary videos), Puzzle Mix, Training Arena, Weekly Challenge, Periodic and
  Special Arena (answers and joining XP). **Not** multiplied: the 50 XP given when no Shadow is left, monthly, campaign and TIP
  prizes, penalties. An XP event of another kind is never boosted unless it is added to `BOOSTED_XP_KEYS` (`xp/xp.service.ts`).
- **The Shield is the only multiplier**: the 2.0 API has no Boosters (removed: not used by the app). Old Rails booster rows are
  ignored; history rows written by the API never name a booster.
- **Every XP change has a history row** (DB change 023): all XP goes through `XpService` (`xp/xp.service.ts`), which writes the
  history row and changes `total_xp` and the Learning badge (1000 XP) in the same transaction as the action that earned it.
  Rewards (the 50 XP instead of a Shadow, Periodic/Special and TIP XP prizes, monthly prizes) use `awardReward`: never multiplied,
  the source (session or allocation) in the row's metadata (`source_type`, `source_id`, `base_xp`). Without change 023 a reward is
  refused (`503 NEEDS_DB_CHANGE`) rather than credited without history.
- **Base and credited XP**: `xpAwarded`, `xpEarned` and `session.xp` are the base XP (10 / 5); `xpCredited` is what was added to the
  account. The XP history (`accounts_event_points`) keeps the credited XP in `xp` and, when boosted, `base_xp`, `xp_multiplier`, `boost`,
  `shield_id` and `account_shield_id` in its metadata.
- **Leaderboards**: the main leaderboard ranks `accounts.total_xp` (boosted; Rails' job rebuilds the ranks). The ranking and prizes of
  a campaign, and the monthly rewards, use the base XP of the attempts as in Rails: a Shield does not buy a place in a competition.
- **The end is automatic**: the server compares `active_until` with its clock at every award and read, so XP stops being multiplied at
  that moment even if nobody opens the app. A job clears the `active` flag every 5 minutes (Rails `ExpireAccountShieldsWorker`). XP
  earned during the boost stays.
- **Record**: the student's `account_shields` row: `shield_id`, `xp_multiplier` (saved at the activation, so editing the Shield never
  changes a running boost), `activated_at`, `active_until`, `active`.

## Premium (Freemium, Learning Premium, Paid Premium)

"App - Subscription" in Swagger; code: `src/app-api/entitlements/`. One place decides what a student has, and every flow asks it.

| | How | Ends |
| --- | --- | --- |
| Freemium | by default | |
| Learning Premium | 1,000 XP or more now (`accounts.total_xp`) | when the XP falls below 1,000 (the inactivity penalty) |
| Paid Premium | a subscription, a gift or a prize (`premium_grants`, DB change 030), or `payment_premium` from before the grants (`legacy`) | with the last grant that counts; `legacy` never |

Learning and Paid Premium give **the same**. Premium changes two things only; **everything else is unlimited for everybody**:

| | Freemium | Learning or Paid Premium |
| --- | --- | --- |
| Periodic Arena | 3 competitions in all, 3 attempts each | every competition, 3 attempts each |
| Special Arena | closed, whatever the Shadows | open with 5 Shadows |

| Call | What it does |
| --- | --- |
| `GET /me/premium` | `tier` (`freemium`, `learning`, `paid`; `paid` when both), `premium`, `learning` (`active`, `xp`, `xpNeeded`), `paid` (`active`, `sources`, `until`), and what it opens: `periodicArena` (`unlimited`, `freeCompetitions`, `attemptsPerCompetition`), `specialArena` (`unlocked`, `shadows`, `shadowsNeeded`). Guests: `403 ACCOUNT_REQUIRED` |
| `GET /me` | `premium`: `active` and `tier` |

- The app never sends whether a student has Premium. The server reads it again, in the same transaction, when a competition starts.
- Premium ends on time even when no job runs: the grants' dates are compared with the database's clock at every read. A job brings
  `accounts.payment_premium` (analytics, notifications, lists) up to date every minute.
- A competition entered with Premium or a free entry stays playable, all 3 attempts, when Premium ends.
- A Shadow counts as soon as it is in the Collection (`account_shadows`); there is no separate claim for a Shadow.
- Only `PremiumGrantsService` gives and ends Paid Premium, always with a row in `billing_audit_log`.
- A subscription of the previous app that still runs also counts, until it ends there: the two systems never take each other's Premium away.

## Stripe (products, prices, messages)

DB change 031. Code: `src/app-api/billing/`, `src/admin/billing/`; Admin > Subscriptions > Products & prices (the Admin role only). **The catalogue only
reads Stripe**: `StripeReader` can send GET requests only, to a fixed list of addresses, always with the same API version
(`STRIPE_API_VERSION`). No id is written in the code: the products and prices are the ones of the account of `STRIPE_SECRET_KEY`.

**What is read** (docs.stripe.com/api, checked on 2026-12-25):

| Stripe says | So Tedix |
| --- | --- |
| The price list answers active prices only; `active=false` lists the inactive ones | reads both lists, for prices and for products |
| Inline prices (`price_data`) are in no list | finds them on the subscriptions and through the old plans, and reads each by its id. An inline price used only for a one-time payment stays unknown |
| At most 100 objects a page, the next page from the last id (`starting_after`) while `has_more` | reads to the end; a page that fails or does not move forward stops the reading and nothing is saved |
| Subscriptions are listed without the cancelled ones unless `status=all` | asks for all; keeps only the **number** per price and state, no customer or subscription id |
| `currency_options` is answered only when asked for | asks for it |

An object can move from one list to the other during the reading: whatever is missing is asked for by its id, and counts as deleted only when
Stripe says it does not exist. When none of the known prices exists any more, the key is of another account: nothing is changed.

**What Tedix can sell**: a price in the catalogue, active, recurring by month or year, `per_unit`, `licensed`, with a whole `unit_amount`, in one
currency of `CURRENCIES` (EUR, RON, USD, GBP, HUF, PLN, CHF, CZK), free or at least Stripe's smallest charge. Every other price is shown with **all** its reasons:
`inline`, `one_time`, `metered`, `tiered`, `customer_chooses`, `transform_quantity`, `no_whole_amount`, `several_currencies`, `interval`, `currency`, `below_minimum`.

**What appears in the app**: nothing by itself. A price is `review` until an admin puts it on sale (password or 2FA code; the amount is read from Stripe
again and must be the one shown on the page). One price per product and period. What is on sale is for every student, a free price too (036; before it a free price
answers 503). A price that is archived or
deleted in Stripe, or whose product is, goes off sale by itself and never comes back by itself. Subscribers are never touched.

**When**: "Read from Stripe" in Admin, once a day after that, and within moments of a message about a product or price. All in `billing_sync_runs`; changes
and decisions in `billing_audit_log`.

| Call | What it does |
| --- | --- |
| `POST /api/v1/webhooks/stripe` | Stripe only. Checks the signature over the exact bytes (5 minutes at most) and the mode, saves the message once, answers `200 { received: true }`, then reads from Stripe. `product.*` and `price.*` are used here, payments in "Buying Premium"; others are saved as `ignored`. Needs a **snapshot** destination |
| `GET /admin/api/billing/catalogue` | The page: products, prices, reasons, numbers of subscriptions, the old plans |
| `POST /admin/api/billing/catalogue/sync` | Read now |
| `POST /admin/api/billing/prices/{id}/publish`, `/take-off-sale` | On sale, off sale (Tedix only) |
| `POST /admin/api/billing/prices/{id}/archive`, `/activate` `{currentPassword \| code}` | **In Stripe**: archive a price, or make it active again. Its subscribers keep it. Refused while it is on sale or a price change needs it, and by Stripe for the default price of a product |
| `POST /admin/api/billing/products/{id}/seen`, `/prices/{id}/seen` | Clear a "changed in Stripe" mark |

The old Admin pages of plans and user subscriptions are read-only now, and for the Admin role only: creating or switching off a plan there changed
the real product and price in Stripe.

## Buying Premium

DB change 032. Code: `src/app-api/billing/`; "App - Subscription" in Swagger. The student pays on **Stripe's own page** (Checkout): Tedix never sees the card.
Off until `BILLING_CHECKOUT_ENABLED=true`, both Stripe settings are there and an admin has put a price on sale.

| Call | What it does |
| --- | --- |
| `GET /billing/plans` | `available`, and the plans this student can buy: `id`, `name`, `amount`, `currency`, `interval`, `free`, `renewsAt` (the first renewal, if bought now) |
| `POST /me/subscription/checkout` `{planId, confirmAlreadyPremium?}` | A payment page: send the browser to `url`. Again: the same page while it is open (one hour). `409 SUBSCRIPTION_EXISTS`, `CHECKOUT_PROCESSING`, `PAYMENT_DISPUTED`, `ALREADY_PREMIUM` (tell the student, then `confirmAlreadyPremium: true`), `404 PLAN_NOT_AVAILABLE`, `502 STRIPE_UNAVAILABLE`, `503 CHECKOUT_NOT_AVAILABLE` |
| `GET /me/subscription/checkout/{id}` | After the page: `status` `open`, `processing`, `completed`, `failed`, `expired`, `review` |
| `GET /me/subscription` | `state` `none`, `processing`, `active`, `renewing`, `cancelling`, `payment_problem`, `checking`, `ended`; `plan`, `startedAt`, `renewsAt`, `endsAt`, `payment`, `disputed`, `priceChange` (a higher price that needs an answer), and `actions` (`cancel`, `resume`, `changeCard`: which buttons to show) |
| `GET`, `POST /admin/api/billing/settings` `{graceDays}` | The days of the grace period |
| `GET /admin/api/billing/subscribers` `?page&view=review&search&state` | Who bought what, and what needs attention; `search`: email, user name, account number or Stripe id |
| `GET /admin/api/billing/subscribers/{id}`; `POST .../read`, `.../checked`, `.../renewal-off` `{only?}` | One subscriber: invoices, disputes, what gives Premium, price questions, history. Read it from Stripe now; a second subscription was looked at; renewal off (`only`: not the other one) |
| `POST /admin/api/billing/messages/retry` | Handle the failed messages of Stripe again |
| `GET`, `POST /admin/api/billing/premium` `{account, until, reason, another?}`; `POST .../{id}/end` `{reason}` | Who has Paid Premium and why; give a gift (the student gets an email), end a gift or a prize. Never a subscription or `legacy` |
| `GET /admin/api/billing/history` `?page&search&action` | The audit log: who changed what, before and after |
| `GET /admin/api/billing/previous-app`; `POST .../compare` | The subscriptions of the previous app; compared with Stripe on request. Read only |

**What opens Premium**: only what the server reads from Stripe with its own key: the subscription is active, its invoice is paid, and both are exactly the
price the student chose. Coming back from the page, or a message by itself, opens nothing. The server reads when a message comes, when the app asks after
the page, and every 5 minutes for pages without an answer. Reading twice, late or in another order gives the same result, and one email.

| In Stripe | Premium |
| --- | --- |
| Active and paid | until the end of the period (see "Around a renewal") |
| Renewal switched off | until the end of the paid period |
| Cancelled at once | until the end of the period already paid |
| First payment on its way | nothing yet |
| Renewal not charged yet, or refused | see "Around a renewal" |
| Unpaid after every try, paused, never paid | ends now. Premium from elsewhere (a gift, `legacy`, 1,000 XP) stays |
| Another price or amount, a discount, or made directly in Stripe | none; the student sees `checking`, Admin > Subscribers says why |

### Around a renewal: three different things

Each needs an **answer of Stripe** about the subscription and its invoice. A message, or a message that did not come, opens and extends nothing: it only makes the
server ask. When Stripe does not answer, nothing is given.

| `access_phase` | Stripe says | Premium |
| --- | --- | --- |
| `paid` | `active`, the invoice is paid | to the end of the paid period. When it renews, one hour more: the time to ask Stripe what happened to the renewal |
| `renewal_check` | `active`, and the invoice of the renewal is not charged yet (`draft` or `open`) | 72 hours from the renewal date at most. **Not a grace period**: nothing was refused, no email. Usually an hour; Stripe waits up to 72 when a webhook address of the account does not answer `invoice.created` (docs.stripe.com/billing/subscriptions/webhooks) |
| `grace` | `past_due`: the renewal was refused | the days set in Admin > Subscriptions > Settings (7 by default, 0 to 30), from the **first** refusal. Later tries and later invoices do not start it again; only a payment does |

- The regular check (every 5 minutes) asks as soon as a period is over, then every hour while the renewal is not settled.
- A subscription that was never paid gets neither. Paid time is never shortened. Stripe's `unpaid`, `canceled` and `paused` end it, also inside the grace period:
  Stripe's own retry time (Billing > Revenue recovery) should not be shorter than the grace days.
- The end of a grace period is fixed when it starts: a new setting never changes a date a student was told. Emails: when it starts and when it has ended, once.
- `GET /me/subscription`: `renewing`, and `payment_problem` with `payment.premiumUntil` and `payment.invoiceId` (its page: `GET /me/subscription/invoices/{id}`).
  Show these dates, not `paid.until` of `GET /me/premium`.
- Buying needs DB changes 032, 033 and 034.

### Bank disputes

DB change 034. Code: `dispute.service.ts`. Tedix only **reads** disputes; they are answered in Stripe. The way from a dispute to its subscription is the one of
docs.stripe.com/billing/subscriptions/webhooks (payment, invoice, subscription). A message only makes the server read the dispute.

| Stripe says | Tedix |
| --- | --- |
| `warning_*`: a question of the bank, no money moved | shown in Admin > Subscribers > Needs attention. Nothing else |
| `needs_response`, `under_review` | renewal off, once (Stripe would go on charging). Paid Premium stays while the bank decides. The student gets an email, cannot switch renewal on or buy (`409 PAYMENT_DISPUTED`) until then |
| `lost` (also while an appeal runs) | the bank gave the money back: the Premium of **exactly that payment** ends, the subscription ends in Stripe, one email. Stripe still calls the invoice "paid", so the dispute is what counts. A clearly smaller amount than the invoice (under 90%), or an older payment: only the renewal goes |
| `won`, also late | the paid time counts again. Renewal stays off until the student switches it on |
| `prevented` | settled early, mostly by a refund: renewal off, an admin looks at it |

Gifts, prizes, `legacy` and Learning Premium are never touched. Missed messages: open disputes are read daily, and Stripe's list of the last 30 days every 6 hours.

### Blocked accounts

A suspended student cannot sign in, so cannot switch a renewal off: **the admin decides it when suspending** (`POST /admin/api/app_users/{id}/suspend`
`{until, renewal: "off" | "keep"}`; `renewal` is required when `GET /admin/api/app_users/{id}` shows one).

- `off`: as when the student does it. Paid time stays, a period that is not paid ends now, an email says why. The suspension never waits for Stripe: when
  Stripe does not answer, the wish is saved and tried again every 5 minutes.
- `keep`: nothing changes in Stripe. Suspended without an end day and still renewing: under "Needs attention".
- An open payment page is closed. Reactivating does not switch renewal on again; the student can.
- Any time: `POST /admin/api/billing/subscribers/{id}/renewal-off` (Subscribers > "Turn renewal off").


**What is written to Stripe**: `StripeWriter` can create a customer (email and account number only), open or close a payment page, and on a subscription
switch the renewal, set the card, end it, or set another existing price from the next renewal on (only after the student's yes, or to take it back: "A higher
price for subscribers"). It can create a price, archive one and make it active again when an admin asks for it. It cannot change products, amounts, periods, discounts or invoices, and it cannot refund.

**Two installations with one Stripe account** (Dev and a laptop): every purchase carries the host of `APP_WEB_URL`, and the others ignore it.

**An account** whose subscription renews, or with a payment page that can still be paid, cannot be deleted (`409 SUBSCRIPTION_ACTIVE`). See "Living with a subscription".

**In Stripe** (needs approval, one webhook address per mode): events `product.created`, `product.updated`, `product.deleted`, `price.created`, `price.updated`,
`price.deleted`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`,
`customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`,
`customer.subscription.resumed`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `invoice.finalization_failed`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
`charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`.

## Living with a subscription

No further DB change. Code: `subscription-manage.service.ts`. The student never sends a subscription, customer, card or Stripe id: everything is found from
the sign-in. Stripe is changed first, then read again and saved.

| Call | What it does |
| --- | --- |
| `POST /me/subscription/cancel` | Renewal off. Premium until the end of the paid period, nothing more is charged. A period that is **not paid** (a refused renewal, or an invoice waiting to be charged) ends now: switching off only the next renewal would let Stripe charge this one. With two subscriptions by mistake, both. Again: nothing changes. An email confirms it |
| `POST /me/subscription/resume` | Renewal on again, before the paid period ends, at the same price; nothing is charged now. `409 RESUME_NOT_POSSIBLE` when the end was set in Stripe; `409 PRICE_ANSWER_NEEDED` when it only renews at a new price |
| `GET /me/subscription/card` | Type, brand, last 4 digits, expiry. Read from Stripe each time, not stored |
| `POST /me/subscription/card` | Stripe's page for another card (one hour); returns with `?card=success` or `?card=cancelled` |
| `POST /me/subscription/card/confirm` | After `success`: the new card is charged from now on. Also done by Stripe's message when the student never comes back |
| `GET /me/subscription/invoices`, `/{id}` | The student's invoices; `{id}` gives fresh links to the invoice and its PDF (never stored: they expire, and whoever has one can open it) |

All answer `404 NO_SUBSCRIPTION` without an open subscription (the invoices: an empty list) and `502 STRIPE_UNAVAILABLE` when Stripe does not answer.
They work also while buying is switched off.

**Subscriptions of the previous app** (`previous-app.service.ts`) keep their Premium and are shown in `GET /me/subscription` with `previousApp: true`. Only when
Stripe confirms that the subscription belongs to the student's own customer:

- `cancel` and `resume` switch its renewal in Stripe. The card and the invoices are not here (`409 PREVIOUS_APP_SUBSCRIPTION`).
- After a paid renewal the old row gets the later `end_date`, and `auto_renewal` follows Stripe. **Never** an earlier end, another status, or
  `payment_premium` switched off: the previous app goes on reading its own row as before.
- While one runs, a second one cannot be bought here (`409 SUBSCRIPTION_EXISTS`).

**Deleting the account** (`POST /me/delete`): renewal off first; then `409 PREMIUM_REMAINING` with `errors.until`; tell the student, send `endPremium: true`: the
subscription ends in Stripe, and only then the account is deleted. An admin can delete it once the subscription has ended.

Refunds are out of scope: they are made in the Stripe Dashboard. How to check all of this with the real Stripe: docs/STRIPE_TEST_MODE.md.

## A higher price for subscribers

DB change 035. Code: `price-change.service.ts`, `price-change.rules.ts`; Admin > Subscriptions > Price changes. **Nobody pays more without a saved yes** to
exactly that amount, from exactly that renewal. Silence is not a yes. New students simply pay the price on sale.

1. The admin makes the new price: Products & prices > "New amount" (`POST /admin/api/billing/prices/{id}/new-amount` `{amount, currentPassword | code}`) creates
   a price in Stripe like the old one, with another amount; an existing price is never changed. The key needs to write Prices. Then the admin takes the old price off sale, puts the new one on sale for every student, and starts the change: `POST /admin/api/billing/price-changes`
   `{fromPriceId, toPriceId, noticeDays, noAnswer, seen, currentPassword | code}`. Same product, currency, period and tax setting; only higher. Nothing changes in Stripe.
2. Each subscriber gets an email `noticeDays` (30 to 90) to `noticeDays` + 7 days before the renewal, and `priceChange` in `GET /me/subscription`. Reminders 14 and
   3 days before. A renewal that is nearer when the change starts, or a notice that could not be sent in time: the old price once more, asked before the next one.
3. The student answers in the app. The email only links to the page: opening it answers nothing.

| Answer | `noAnswer: end` | `noAnswer: keep` |
| --- | --- | --- |
| Yes | the new price from the renewal | the new price from the renewal |
| No | renewal off, nothing charged, Premium until the paid period ends | the old price stays |
| None, 24 hours before the renewal | as a no | as a no |

| Call | What it does |
| --- | --- |
| `GET /me/subscription` | `priceChange`: `state` `asked`, `accepted`, `declined`, `no_answer`; both amounts, `from`, `answerBy`, `withoutAnswer`, `text` (as in the email), `statement` (what is agreed to), `pending`, `actions` |
| `POST /me/subscription/price-change/accept` | `{id, newAmount, currency}` as they were shown. Nothing is charged now. Also switches the renewal on |
| `POST /me/subscription/price-change/decline` | The same body. Also takes a yes back, until the renewal |

Errors: `409 PRICE_CHANGE_DIFFERENT` (another amount than the one asked), `409 PRICE_CHANGE_CLOSED`, `409 RESUME_NOT_POSSIBLE` (a disputed payment), `404 NOT_FOUND`.

**In Stripe** the item of the subscription gets the new price with `proration_behavior: none`. With the same period Stripe charges nothing now, keeps the
renewal date and bills the new amount at the next renewal (docs.stripe.com/api/subscriptions/update, docs.stripe.com/billing/subscriptions/prorations#disable-prorations).
No subscription schedule is used: with one attached, Stripe wants every other change (renewal off, the card) made on the schedule.

**When something fails, the student pays the old price or nothing:**

- The answer is saved first, then Stripe is asked. Stripe down: `pending: true`, tried again every 5 minutes. When the renewal comes first, it costs the old price.
- A yes taken back while the old price is archived in Stripe: the renewal goes off.
- A price in Stripe without a yes (set in the Dashboard): under "Needs attention", and its payment does not extend Premium by itself.
- Suspended, disputed, not paid, or already not renewing: not asked.

**The proof**: `billing_price_answers` keeps the text sent, when, the answer, when, and the sentence agreed to; a yes and a no are also in `billing_audit_log`, which
cannot be changed. The emails are in English. **Before the first use a lawyer must confirm** the notice period, the texts, their language, what happens without an answer, and who agrees for a student under 18.

**Stopping** a change (`POST .../price-changes/{id}/stop`): nobody else is asked, who has not answered keeps the old price, a yes already given stays.

## Stats (average grade and activity)

Profile > Collection > Stats ("App - Stats" in Swagger; code: `src/app-api/stats/`). Read only, counted from the student's sessions and
XP history when asked for: always current, nothing stored, and opening the screen never changes anything. DB change 029 only makes it faster.

| Call | What it does |
| --- | --- |
| `GET /me/stats/overview` | The Collection tab: `averageGrade` of the whole history, `comparison` with a month ago, and the totals `lessonsFinished` and `challengesBeaten` |
| `GET /me/stats?period=&date=` | "Detailed stats": one `week` (default, Monday to Sunday), `month` or `year` (calendar). `date`: any day of it (YYYY-MM-DD), today by default |

The second one answers `period` (`type`, `from`, `to`, `inProgress`), `navigation` (`previous` / `next`: the `date` to ask for with the
arrows, `null` at the end), `averageGrade`, `xpEarned`, `lessonsFinished`, `minutesSpent`, `challengesBeaten`, `comparison` with the
period before (`averageGrade`, `change`, `trend`: `up`, `down`, `same`) and `best` (`unit`, `from`, `to`, `averageGrade`): the best day of a week, week
of a month or month of a year.

- **Guests**: `403 ACCOUNT_REQUIRED`. What a guest did is there after registering.
- **Numbers and dates only**: the app writes the texts ("Saturday, 21 Nov was your best grade"). Grades already have one decimal.
- **No data**: counts are 0; `averageGrade`, `comparison` (needs both grades) and `best` are `null`. Show "–", never a 0 grade.
- **Range**: from the period of the student's first recorded activity (never before the account was created) to the current one. Anything else:
  `422 PERIOD_OUT_OF_RANGE` with `errors.allowedFrom` / `errors.allowedTo` (YYYY-MM-DD). Days are India time, as everywhere.

| Statistic | Rule |
| --- | --- |
| Average grade | The completed Lessons' grades (the result screen's, 1 to 10). A repeated Lesson counts once, with its best grade in the period (as "Performer of the Month") |
| Lessons finished | Different completed Lessons; a repeat counts once per period |
| Minutes spent | The active time on exercises in all six flows (see "Time and pause"), unfinished questions and sessions left early included, on the day the question was finished (or last worked on). Seconds are added first, then rounded down |
| XP earned | Everything added to the XP history: all flows, goals, shares, prizes, the Shield's boost. The inactivity penalty is not subtracted |
| Challenges beaten | Completed Puzzle Mix runs with 5 right answers, Training Arena runs with at least 10, Weekly Challenges with all right. Every run counts. Periodic and Special Arena are competitions: their XP and minutes count, but not here |

A Lesson done in two weeks counts in each of them and once in their month, so weeks do not always add up to the month. The minutes
are the ones already saved: the statistics never add the 60 seconds of a lost pause themselves.

**Sessions of the old app** have only their answer rows: each exercise counts once in the grade, by its first row; the time of an answer is
at most 5 minutes (as the clock of this API) and at most the time since the answer before it, because the old app saved some answers twice.
XP the old app gave without a history row is not in `xpEarned`, so old periods can show less than the total XP.

**A new activity** is added in one place, `stats/stats.sources.ts`, with its tables and what beating it means.

## Banana Rewards (avatar accessories)

After a completed **Lesson** (no other flow) the result screen sometimes shows a banana: the student opens it, picks one accessory
(glasses, a helmet...) and can wear it on the avatar in the Profile. "App - Banana Rewards" in Swagger; code:
`src/app-api/banana-rewards/`. Needs DB change 027: before it `bananaReward` is always `null` and the three accessory calls answer
`503 NEEDS_DB_CHANGE`. An admin creates the accessories (Rewards > Banana Rewards): name, label, listing image, overlay and its position.

| Call | What it does |
| --- | --- |
| the answer that completes the Lesson: `session.bananaReward` (a Lesson without exercises: `bananaReward` of `opened`) | `{ id }`: show the Banana icon. `null`: no banana. `GET /lesson-sessions/{sid}` and `/current` give it again while it can be claimed |
| `GET /accessories` | `summary` (`claimed` / `total`), `baseAvatar`, and `accessories` in the admin's order: `id`, `name`, `label`, `imageUrl` (the listing image), `overlay` (`imageUrl`, `x`, `y`, `width`, `rotation`), `claimed`, `claimedAt`, `worn`. For the banana's screen and for the Profile |
| `POST /banana-rewards/{rewardId}/claim` `{ accessoryId }` | Claims one accessory with `claimed: false`. The same call again answers `newlyClaimed: false`. `409 BANANA_ALREADY_USED`, `BANANA_EXPIRED`, `ACCESSORY_ALREADY_CLAIMED`; `404` when the accessory is not offered any more |
| `PUT /me/avatar/accessory` `{ accessoryId }` | Wears a claimed accessory instead of the one worn; `null` takes it off. `409 ACCESSORY_NOT_CLAIMED` |
| `GET /me` | `avatar.base` (the base avatar, as `baseAvatar`) and `avatar.accessory`: the one worn, or `null` |
| `GET /avatar/base.svg` | The base avatar itself. Public, no token; use the address in `baseAvatar.url` (a path: put the API's address before it) |

- **When**: the server draws once when a Lesson attempt completes; every completed attempt counts, also of the same Lesson. Left,
  restarted and unfinished attempts do not. The chance grows with each completed Lesson since the last banana: 1 in 5, 1 in 4, 1 in 3,
  1 in 2, then certain. So a banana comes after 1 to 5 Lessons, each equally likely (3 on average). The first count starts when the first
  accessory was created.
- **An ignored banana is not kept**: it can be claimed until the student completes their next Lesson; then it is gone and a new draw is made.
- **Never** for guests (`403 ACCOUNT_REQUIRED` on the calls), for an account without a profile, or when every accessory is claimed.
- **One banana, one accessory**, kept for good. Claiming does not put it on the avatar. No XP is given.
- **Offered** are the active accessories with both images. One switched off stays with the students who have it, and they can still wear it.
- **The avatar wearing an accessory** is put together by the app, never stored: the base avatar (one file, the same for all) and the
  accessory's transparent overlay on it. All numbers are relative to the avatar, so it works at any size:

  ```html
  <div style="position: relative; width: 160px; aspect-ratio: 80 / 80">        <!-- baseAvatar.width / height -->
    <img src="{API}{baseAvatar.url}" style="width: 100%; height: 100%">
    <img src="{overlay.imageUrl}" style="position: absolute; max-width: none; height: auto;
         left: {x}%; top: {y}%; width: {width}%; transform: translate(-50%, -50%) rotate({rotation}deg)">
  </div>
  ```

  `x` / `y` are the overlay's centre; it may reach outside the avatar (a hammer, horns), so do not clip the box. The overlay is a
  transparent SVG or PNG and works in an `<img>`.
- **Colour**: for now always the default blue, which the `<img>` above shows. Later, for the student's colour: put the base SVG's text into the
  page instead of the `<img>` and set the variables of `baseAvatar.colors` on it (`--avatar-body`, `--avatar-light`, `--avatar-accent`; each has its
  `default`). The overlays, their positions and this API stay as they are.
- A draw that fails is logged and gives no banana; the Lesson completes with its XP all the same.

## Sharing (XP for shares)

`POST /shares` ("App - Shares, Reports, Ratings and Feedback" in Swagger; guests too, while their 3 minutes run). Needs DB change 021. The app opens the share
sheet itself and calls this once the student has shared; nothing is uploaded here (a public link: see "Share images" below).

| Body | |
| --- | --- |
| `requestId` | A new UUID per share tap; the same one when retrying |
| `type` | `EXERCISE_IMAGE` (an exercise of the session) or `RESULT` (the result screen of the finished session) |
| `flow` | `lesson`, `puzzle_mix`, `training_arena`, `weekly_challenge`, `periodic_arena`, `special_arena` |
| `sessionId` | The session of that flow (`session.sessionId`) |
| `exerciseId` | `EXERCISE_IMAGE` only (required there) |

Answer: `shareId`, `rewarded`, `alreadyRewarded`, `xpAwarded`, `xpCredited`, `replayed`. Errors: `404 NOT_FOUND` (not the student's
session of that flow, or the exercise is not in it), `409 SESSION_NOT_COMPLETED` (a result before the session ends),
`409 REQUEST_ID_REUSED`, `503 NEEDS_DB_CHANGE`.

- **XP**: the Rails share events and their XP (10, socializer): `lesson_question_shared` / `lesson_scorecard_shared` for the Lesson,
  `competition_question_shared` / `competition_scorecard_shared` for the other flows. Not multiplied by a Shield.
- **Once per item**: an exercise image earns once per student, flow and exercise; a result once per student, flow and activity (the
  lesson, the unit of a Puzzle Mix or Training Arena, the weekly challenge, the campaign), however many sessions. Shares rewarded
  before (previous app, or the older once-per-session rule) count. Sharing it again is saved without XP (`alreadyRewarded: true`).
  **No daily cap** and no other limit for now.
- **Retries**: the same `requestId` answers the first answer (`replayed: true`): never two rows, never twice the XP. Shares of one
  student are serialised: two taps or two devices give the XP once.
- **Rails rows**: one `share_records` row per share (`share_record_type`, `flow_type`, `challenge_type`, the session, lesson, micro
  lesson, weekly challenge or campaign, and `account_event_point_id` when rewarded), plus 021's `request_id`, `flow`, `session_id`,
  `exercise_id` and `reward_key` (on the rewarded one).

### Share images (public links)

The app makes the picture. Where the share sheet takes files (`navigator.canShare({ files })`: most phones), it shares the file itself
and calls `POST /shares`. For "Copy link", Facebook, X or a desktop browser it needs a public address:

1. **Ask first** (`Authorization: Bearer <accessToken>` on both calls; `exerciseId` only for `EXERCISE_IMAGE`):

   ```
   GET /api/v1/share-images?type=EXERCISE_IMAGE&flow=lesson&sessionId=4001&exerciseId=812
   GET /api/v1/share-images?type=RESULT&flow=lesson&sessionId=4001
   ```

   `200` with the links: go to step 3 and make no image. `200` with `{ "data": null }`: step 2.

   ```json
   { "data": { "shareUrl": "https://<api>/api/v1/s/k3f9x0c1m8q2v7b5n4t6w1z0a9d8", "imageUrl": "https://<api>/api/v1/s/k3f9x0c1m8q2v7b5n4t6w1z0a9d8.jpg", "width": 1200, "height": 630 } }
   ```

2. **Make the image and send it** as `multipart/form-data` (let the browser set `Content-Type`; do not set it by hand):

   ```js
   const form = new FormData();
   form.append('type', 'EXERCISE_IMAGE');   // or 'RESULT', without exerciseId
   form.append('flow', 'lesson');
   form.append('sessionId', '4001');
   form.append('exerciseId', '812');
   form.append('image', blob, 'share.jpg'); // the field must be named "image"
   await fetch(`${API}/api/v1/share-images`, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, body: form });
   ```

   `201` (stored) or `200` (there was one already; the image sent now is not used):

   ```json
   { "data": { "shareUrl": "https://<api>/api/v1/s/k3f9x0c1m8q2v7b5n4t6w1z0a9d8", "imageUrl": "https://<api>/api/v1/s/k3f9x0c1m8q2v7b5n4t6w1z0a9d8.jpg", "width": 1200, "height": 630, "created": true } }
   ```

3. **Share `shareUrl`**, then `POST /shares` for the XP. `share-images` gives no XP and saves no share.

An error, as everywhere: `{ "statusCode": 422, "code": "VALIDATION_FAILED", "message": "The image must be a JPG or PNG", "errors": { "image": ["The image must be a JPG or PNG"] } }`.

| Status | `code` | When |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | The file is in another field than `image`, or there is more than one |
| 401 | `ACCESS_TOKEN_INVALID`, `SESSION_REVOKED` | Refresh the token, or sign in again |
| 403 | `ACCOUNT_REQUIRED` | A guest: share the file directly |
| 404 | `NOT_FOUND` | Not the student's session of that flow, or the exercise is not in it (POST only; GET answers `null`) |
| 409 | `SESSION_NOT_COMPLETED` | `RESULT` before the session is finished |
| 413 | `INVALID_REQUEST` | Over 1 MB |
| 422 | `VALIDATION_FAILED` | A field is missing or wrong (`errors.<field>`), or the image: not JPG or PNG, cut off, or its sides out of range (`errors.image`) |
| 429 | `RATE_LIMITED` | `retryAfterSeconds` (also in the `Retry-After` header) |
| 500 | `INTERNAL_ERROR` | The storage did not take it: nothing was saved, send it again |
| 503 | `SERVICE_NOT_CONFIGURED` | No file storage on this server |

- **The image**: JPG or PNG by its content, up to 1 MB, each side 200 to 3000 px. Best for previews: 1200 x 630 JPG under 600 KB.
  Anyone with the link sees it: **never the student's name, email or photo in it**.
- **Once per item** (student, session, type, exercise): when there is an image already, its links are answered (`200`, `created: false`)
  and nothing is stored, also for taps or devices at the same moment (the second one waits for the first upload, at most about 25 seconds). 50 new ones in 24 hours, 40 requests per 15 minutes.
- **`shareUrl`** (`/api/v1/s/<code>`): a public page with the Open Graph and X tags, the picture and "Open Tedix" (`APP_WEB_URL`), in the
  student's app language (Romanian or English), `noindex`. **`imageUrl`** (`.jpg` / `.png`): the picture, given by the API: the bucket stays private.
- **Lifetime**: until the account is deleted or an admin removes the image (Admin › Shares: the share and its XP stay). The link stops at
  once; a browser that saw the picture may show it for up to an hour, and social platforms may keep their own copy of a preview for a while.
- **Storage**: no table: an Active Storage file with record type `ShareImage`, record id = the account, name `share_image:<flow>:<session>:<exercise or result>`;
  the file's random 28-character key is the code.

**Files to delete.** The file of a removed image, of a deleted account (also the previous app's share pictures and their resized copies) and of
a failed upload is kept as record type `ShareImageCleanup` until the storage confirms that it is gone: tried at once, then every 5 minutes to 6
hours, without end. (After a failed upload: first after 10 minutes, as the storage may still finish it.) Admin's
`DELETE /share_records/{id}/image` answers `{ "data": { "removed": true, "fileDeleted": false } }` when the file is still pending. Each failure
is logged as `[ShareImageFiles] File <key> ... is NOT deleted yet`. What is pending now (`deleting...`; `uploading:...` is an upload going on):

```sql
SELECT a.record_id AS account_id, a.name, a.created_at AS pending_since, b.key, b.service_name, b.metadata::json -> 'cleanup' AS cleanup
FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id
WHERE a.record_type = 'ShareImageCleanup' ORDER BY a.created_at;
```

## Reports, ratings and feedback

"App - Shares, Reports, Ratings and Feedback" in Swagger, with `POST /shares`. The same calls for all six flows (`lesson`, `puzzle_mix`, `training_arena`,
`weekly_challenge`, `periodic_arena`, `special_arena`). Needs DB change 037 (`503 NEEDS_DB_CHANGE` until then). A guest gets
`403 ACCOUNT_REQUIRED`. The app decides when to show each button (Flag and Share after an answer, Flag after a summary was watched);
whether the answer was right is neither asked nor stored.

| Call | Body | When |
| --- | --- | --- |
| `POST /reports` | `flow`, `sessionId`, `target`, `reasons` (one or more), `otherText` (with `OTHER`, up to 500) | Any time in the session or after it |
| `GET /reports` | the same `flow`, `sessionId`, `target` and id as query | When Flag is opened: the saved `{ id, reasons, otherText }`, or `null` |
| `POST /ratings` | `flow`, `sessionId`, `rate` (1 to 5) | The session has ended (else `409 SESSION_NOT_COMPLETED`) |
| `POST /feedback` | `flow`, `sessionId`, `text` (up to 1,000) | The same |

| `target` | Also send | Reasons |
| --- | --- | --- |
| `EXERCISE` | `exerciseId` | `QUESTION_UNCLEAR`, `CORRECT_ANSWER_MISSING`, `MARKED_ANSWER_WRONG`, `SOLUTION_UNCLEAR`, `HINT_UNCLEAR`, `CONTENT_NOT_DISPLAYED`, `OTHER` |
| `MICRO_LESSON_SUMMARY` (Lesson only) | `microLessonId` | `VIDEO_NOT_LOADING`, `VIDEO_POOR_QUALITY`, `AUDIO_MISSING`, `AUDIO_INCORRECT`, `AUDIO_OUT_OF_SYNC`, `DISPLAY_PROBLEM`, `OTHER` |
| `LESSON_SUMMARY` (Lesson only) | nothing | the same as a micro lesson's |

- **One report per student and item**, whatever the session or flow. The student can see, add, change and remove reasons: load the
  saved ones with `GET /reports`, then send the **full** new choice, which **replaces** the saved one (a reason left out is removed; at
  least one stays). A changed report is New again for Admin; an unchanged one keeps its status.
- **One rating and one feedback per session**: sending it again replaces it.
- **XP**: 10 each (`report_a_problem`, `rate`, `feedback`, philantropist), never multiplied by a Shield, only when something is sent for
  the first time. Report: once per item, for at most **5 different items a day** (India time); past that a report is saved without XP
  (`dailyLimitReached`) and an update never earns it later. Rating and feedback: once per activity, as a shared result.
- **Answer**: `id`, `created`, `xpAwarded`, `alreadyRewarded` (reports: `dailyLimitReached` too). A second tap or a retry gives
  `created: false, xpAwarded: 0`.
- The XP history remembers what was rewarded (`metadata.item`, `metadata.activity`), so a record deleted in Admin never earns again. The
  previous app's lesson ratings and feedback count; its reports do not say which exercise they were about, so they cannot.
- **Admin**: Student Feedback (Reports with a status, Feedback, Ratings, Shares).
- A deleted account keeps its reasons and stars; the texts it wrote are removed.

## Weekly Challenge

One AHA exercise an admin picked for a grade and week (Admin > Weekly Challenges: Grade > Unit > AHA exercise; challenges
saved before that rule keep their several exercises, asked in order), asked **once per student**, with **5 minutes of active time**
and only **inside the challenge's live window**. Same building blocks as Puzzle Mix and Training Arena (frozen
exercises, grading on the server, opaque option keys, `requestId` retries, Template values drawn per session, the
shared exercise actions in `common/competition-run.ts`). Needs DB changes 007, 010 and 013.

| Call | What it does |
|---|---|
| `GET /weekly-challenges` | The published challenges live now (start ≤ now < end) of the user's country and grade (the profile's grade; several can be live at once), ending soonest first: `exerciseCount`, `windowRemainingSeconds`, `availability`, the user's `attempt` (`sessionId`, `status`, `endedReason`, `completed`), `canStart`, `canResume` |
| `POST /weekly-challenges/{challengeId}/sessions` | The first call creates the user's one session (201); later calls resume it (200) while it has active time left and the window is open; once it ended `409 ALREADY_ATTEMPTED` (`errors.sessionId`, `errors.endedReason`). Not live: `409 CHALLENGE_NOT_AVAILABLE` (`errors.reason`: `not_started`, `ended`, `closed`). No exercise can be asked: 200 with `availability: NO_EXERCISES`, `session: null` |
| `GET /weekly-challenge-sessions/current`, `GET /weekly-challenge-sessions/{sessionId}` | As the other flows |
| `POST /weekly-challenge-sessions/{sessionId}/exercises/{exerciseId}/answer` `{requestId, answer}`, `.../hint`, `.../solution`, `.../skip` | As the other flows; `result: time_up` (the 5 minutes of active time ran out first) or `challenge_ended` (the live window ended, or the challenge was closed, first): the action is not taken, the session is ended |
| `POST /weekly-challenge-sessions/{sessionId}/pause` | Counts the stretch to the exercise on screen, then stops the active time (the live window keeps running) |
| `POST /weekly-challenge-sessions/{sessionId}/exit` | Final: answers and XP stay, it does not count, it cannot be attempted again |
| `GET /weekly-challenges/progress` | The Weekly Shadow: `rule` (`TWO_CONSECUTIVE_CORRECT`), `progressToNextShadow` (0 or 1), `recent` (the latest challenges with `result`: `CORRECT`, `INCORRECT`, `MISSED`, `PENDING`), `shadowsEarned` (all), `shadowsClaimed`, `unclaimedShadows`, `canClaim`; deprecated: `month`, `completedChallenges` |
| `POST /weekly-challenges/shadow` | Claims one Shadow earned and not claimed: the next Shadow, or 50 XP when all are unlocked. Nothing to claim: `409 SHADOW_NOT_EARNED` |

Rules:

- **Challenges**: **one per grade and week**, Monday 00:00 to Sunday 23:59:59 India time, published by an admin for a week
  that has not started: it goes **live by itself** on Monday and ends by itself after Sunday. A student sees the live
  challenges of their country and grade only; a challenge of another country or grade answers `404 NOT_FOUND`. The admin can
  edit a scheduled one until it goes live; once live it can only be **closed** (force-close; closed is final and keeps the
  grade's week). Closing ends the sessions in progress at once.
- **One attempt**: opening a challenge creates the student's one session (two taps or two devices: still one); it can be
  resumed while its time is left, never started again.
- **Two clocks**, both on the server (`common/challenge-clock.ts`): **5 minutes of active time**, counted as in every flow
  (the stretch between calls goes to the exercise on screen; paused time never counts; a session opened again without a
  pause call gets 60 s of the time away at most), and **the live window** (`week_end_date`, real time). The student can
  resume the session while the window is open. It ends at whichever comes first: the 5 minutes (`status: timeout`,
  `endedReason: time_limit`) or the end of the window (`timeout`, `window_ended`); an admin closing the challenge ends it at
  once (`timeout`, `challenge_closed`). Every call checks them (list, start, get, pause, exit, actions); a read counts no time
  unless it ends the session. `session.remainingSeconds` is the active time left, never past the window; `endsAt` the end if
  the student keeps going now. An ended session keeps its answers, XP and time.
- **End**: completed when every exercise is finished (correct, Solution or Skip), whatever the score (`completed`).
  `countsForProgress: true` only when completed **correctly**: every exercise's final answer right (a right answer after a
  retry counts; Solution or Skip do not). `exit` leaves for good (`exited`, `exited`).
- **XP**: 10 for a correct first answer, 5 after a wrong answer (with or without Hint), 0 for Solution and Skip; no joining XP
  (`competition_question_correct_*`, `competition_type: weekly_challenge`, `source_type: WeeklyChallengeSession`).
  A repeated `requestId` answers the first response: never twice the XP.
- **Weekly Shadow**: **two consecutive challenges completed correctly = 1 Shadow** to claim. The challenges are those of the
  student's country and grade, in week order; a week with no challenge for the grade is no gap. A challenge **missed** (its
  week ended, or it was closed, unplayed) or done **incorrectly** (Solution, Skip, time out, exit, window end, close)
  **resets** the progress to 0; the one live now and not done yet keeps it. After a Shadow the count starts again. The rule
  counts the challenges from the week of Monday 21 Dec 2026 (`WEEKLY_SHADOW_RULE_FROM`, India time; an optional
  `WEEKLY_SHADOW_RULE_FROM` setting can move it outside production only, used by the tests). Challenges of earlier weeks keep the **old monthly rule**
  (2 completed in a calendar month = 1 Shadow), so no Shadow earned under it is lost. Every Shadow earned and not claimed stays
  claimable; claims are serialised per student. A claim marks one completed session `shadow_unlocked` (where Rails looks), and
  a Shadow the old app already gave (a session marked `shadow_unlocked`) counts as claimed, so it is never given twice. Old
  Rails sessions count when completed with their attempt row. The old app's own progress (Rails `progress_for`) is a
  different rule: 2.0 is the one the new app uses.
- **Data for Monthly Rewards**: Rails rows as Rails writes them: `arena_sessions` (`arena_type` 0, `unit_id`,
  `status`, `completed_at`, `shadow_unlocked`, `total_questions`), one `arena_attempts` row per finished question
  (`status`, `is_retry`, `retry_count`, `xp_earned`, `time_taken_in_seconds`, snapshot with `sub_category_id`) and
  the XP events above. Training Champion and Best Shadow Finder read them unchanged.

## Weekly Challenge

One AHA exercise an admin picked for a grade and week (Admin > Weekly Challenges: Grade > Unit > AHA exercise; challenges
saved before that rule keep their several exercises, asked in order), asked **once per student**, with **5 minutes of active time**
and only **inside the challenge's live window**. Same building blocks as Puzzle Mix and Training Arena (frozen
exercises, grading on the server, opaque option keys, `requestId` retries, Template values drawn per session, the
shared exercise actions in `common/competition-run.ts`). Needs DB changes 007, 010 and 013.

| Call | What it does |
|---|---|
| `GET /weekly-challenges` | The published challenges live now (start ≤ now < end) of the user's country and grade (the profile's grade; several can be live at once), ending soonest first: `exerciseCount`, `windowRemainingSeconds`, `availability`, the user's `attempt` (`sessionId`, `status`, `endedReason`, `completed`), `canStart`, `canResume` |
| `POST /weekly-challenges/{challengeId}/sessions` | The first call creates the user's one session (201); later calls resume it (200) while it has active time left and the window is open; once it ended `409 ALREADY_ATTEMPTED` (`errors.sessionId`, `errors.endedReason`). Not live: `409 CHALLENGE_NOT_AVAILABLE` (`errors.reason`: `not_started`, `ended`, `closed`). No exercise can be asked: 200 with `availability: NO_EXERCISES`, `session: null` |
| `GET /weekly-challenge-sessions/current`, `GET /weekly-challenge-sessions/{sessionId}` | As the other flows |
| `POST /weekly-challenge-sessions/{sessionId}/exercises/{exerciseId}/answer` `{requestId, answer}`, `.../hint`, `.../solution`, `.../skip` | As the other flows; `result: time_up` (the 5 minutes of active time ran out first) or `challenge_ended` (the live window ended, or the challenge was closed, first): the action is not taken, the session is ended |
| `POST /weekly-challenge-sessions/{sessionId}/pause` | Counts the stretch to the exercise on screen, then stops the active time (the live window keeps running) |
| `POST /weekly-challenge-sessions/{sessionId}/exit` | Final: answers and XP stay, it does not count, it cannot be attempted again |
| `GET /weekly-challenges/progress` | The Weekly Shadow: `rule` (`TWO_CONSECUTIVE_CORRECT`), `progressToNextShadow` (0 or 1), `recent` (the latest challenges with `result`: `CORRECT`, `INCORRECT`, `MISSED`, `PENDING`), `shadowsEarned` (all), `shadowsClaimed`, `unclaimedShadows`, `canClaim`; deprecated: `month`, `completedChallenges` |
| `POST /weekly-challenges/shadow` | Claims one Shadow earned and not claimed: the next Shadow, or 50 XP when all are unlocked. Nothing to claim: `409 SHADOW_NOT_EARNED` |

Rules:

- **Challenges**: **one per grade and week**, Monday 00:00 to Sunday 23:59:59 India time, published by an admin for a week
  that has not started: it goes **live by itself** on Monday and ends by itself after Sunday. A student sees the live
  challenges of their country and grade only; a challenge of another country or grade answers `404 NOT_FOUND`. The admin can
  edit a scheduled one until it goes live; once live it can only be **closed** (force-close; closed is final and keeps the
  grade's week). Closing ends the sessions in progress at once.
- **One attempt**: opening a challenge creates the student's one session (two taps or two devices: still one); it can be
  resumed while its time is left, never started again.
- **Two clocks**, both on the server (`common/challenge-clock.ts`): **5 minutes of active time**, counted as in every flow
  (the stretch between calls goes to the exercise on screen; paused time never counts; a session opened again without a
  pause call gets 60 s of the time away at most), and **the live window** (`week_end_date`, real time). The student can
  resume the session while the window is open. It ends at whichever comes first: the 5 minutes (`status: timeout`,
  `endedReason: time_limit`) or the end of the window (`timeout`, `window_ended`); an admin closing the challenge ends it at
  once (`timeout`, `challenge_closed`). Every call checks them (list, start, get, pause, exit, actions); a read counts no time
  unless it ends the session. `session.remainingSeconds` is the active time left, never past the window; `endsAt` the end if
  the student keeps going now. An ended session keeps its answers, XP and time.
- **End**: completed when every exercise is finished (correct, Solution or Skip), whatever the score (`completed`).
  `countsForProgress: true` only when completed **correctly**: every exercise's final answer right (a right answer after a
  retry counts; Solution or Skip do not). `exit` leaves for good (`exited`, `exited`).
- **XP**: 10 for a correct first answer, 5 after a wrong answer (with or without Hint), 0 for Solution and Skip; no joining XP
  (`competition_question_correct_*`, `competition_type: weekly_challenge`, `source_type: WeeklyChallengeSession`).
  A repeated `requestId` answers the first response: never twice the XP.
- **Monthly progress**: only completed challenges count, each challenge once, whatever its number of exercises (3 exercises
  in week 1 and 2 in week 2 = 2). The month is the calendar month in India time (Asia/Kolkata), by completion time. Every 2
  completed challenges in a month earn 1 Shadow (4 = 2); a Shadow earned and not claimed stays claimable after the month ends.
  Claims are serialised per student. Challenges completed in the old Rails app count too, once each, when their attempt
  row exists (Rails could mark a session completed without an answer); a Shadow the old app already gave (a session marked
  `shadow_unlocked`) counts as claimed in its month, so it is never given twice. The old app's own progress (Rails
  `progress_for`: correct answers since the last Shadow, no monthly reset) is a different rule: the two can show
  different numbers for the same student; 2.0 is the one the new app uses.
- **Data for Monthly Rewards**: Rails rows as Rails writes them: `weekly_challenge_sessions` (`status`, `completed_at`,
  `shadow_unlocked`), one `weekly_challenge_attempts` row per finished exercise (`status`, `is_retry`, `retry_count`,
  `xp_earned`, `time_taken_in_seconds` at most 300, snapshot with `sub_category_id`). Finest Weekly Challenger and the profile
  report read them unchanged. The old Rails app expects one attempt row per session: its own Shadow progress would count a
  2.0 session once per row.

## Shadow display (a Shadow shown during a flow)

A Shadow can show itself while a student plays: before the start, over a question, before an answer is sent, or after a mistake. **For now
only in the Weekly Challenge.** Code: `src/app-api/shadow-display/`, made for every flow. Needs DB change 028: before it
`shadowDisplay` is always `null`.

**It is not the Shadow reward.** Which Shadow is shown and what the student does with it never unlocks one, and never changes answers, XP,
time or progress. The reward stays `POST /weekly-challenges/shadow`: the next Shadow of the sequence, whichever was shown.

`shadowDisplay` (or `null`: show nothing) is in `GET /weekly-challenges` (each challenge: the intro screen needs it before the start) and,
next to `session`, in start, `GET /weekly-challenge-sessions/{sid}` and `/current`. **One Shadow per session**, random per student
and challenge, and the same on every call.

| Field | Use |
| --- | --- |
| `name`, `silhouetteUrl`, `line` | Who speaks and what it says. Show only the silhouette: the student may not have unlocked this Shadow. It is a transparent PNG and can be half see-through: give it a light background on a dark screen |
| `pattern` | How it shows itself (below) |
| `moment`, `delayMs`, `durationMs`, `pausesTimer` | When it appears, after how long, for how long (`null`: until the student acts), and whether the timer stops |
| `exerciseId` | Show it on this question only; `null`: not tied to one |
| `pending` | `false`: its moment has passed (the app was opened again): do not show it |
| `actions` | The buttons: `key`, `label`, `style`, and `reply`, a short message after the tap |

| `pattern` | When | What to do |
| --- | --- | --- |
| `SET_INTENTION` | Intro screen (`BEFORE_START`) | Show the line and the two answers, none picked. Start stays disabled until one is picked (`focus` or `pass`; both start normally) |
| `START_OR_LATER` | Intro screen (`BEFORE_START`) | The start button is `start` ("Start now"); below it the link `later`: leave the screen and show its `reply`. No session was created, so nothing is lost |
| `DISTRACTION` | `delayMs` after the question `exerciseId` appears (`ON_QUESTION`) | A bubble over the question. `close`, or it leaves after `durationMs`. Tapping the bubble itself is the action `open` (empty label): show its `reply`. Do not show it when the question is already answered |
| `CONFIRM_ANSWER` | The first answer to `exerciseId`, on Check, before it is sent (`BEFORE_SUBMIT`) | Keep the answer, call `pause`, show the bubble. `confirm`: call start, send the answer. `change`: call start, hide the bubble, leave the answer marked; the student sends it or another one. Ask only once |
| `AFTER_MISTAKE` | `delayMs` after the first `result: wrong` of the session (`AFTER_MISTAKE`) | A bubble with `defy`. Simply going on closes it too. Never offer to give up here |

- `CONFIRM_ANSWER` stops the timer with the calls that exist: `pause`, then `POST /weekly-challenges/{id}/sessions` (start resumes). An
  answer sent while paused is `409 SESSION_PAUSED`. It appears for right and wrong answers alike: the app does not know which it is.
- Show it once: remember on the device that it was shown; after a restart `pending` says whether its moment has passed.
- The texts are in English for now (no translations yet).
- **Which Shadows**: those with a pattern, a line and a silhouette (Admin > Shadows > Edit > During a flow), of an active Shield, unlocked
  by the student or not. Stored when the session starts: an admin's change counts for sessions started later.
- **Another flow** (Puzzle Mix, Training Arena): add its name to `DisplayFlow`, then call `upcoming` where the intro is loaded, `freeze`
  where the session is created and `ofSession` where it is read. No database or Admin change. **Another pattern**: add it to
  `shadow-patterns.ts`; Admin and Swagger list it by themselves, the app must learn to show it.

## Periodic Arena and Special Arena

Competitions an admin runs as **campaigns** (Admin > Campaigns, `arena_type` periodic or special), with **the same flow for
both**; only the entry differs. Each arena has its own Swagger group ("App - Periodic Arena", "App - Special Arena") and
paths (`/periodic-arena...`, `/special-arena...`); the routes are otherwise identical. Same building blocks as Weekly
Challenge (frozen questions, grading on the server, opaque option keys, `requestId` retries, the shared exercise actions,
two server clocks that never pause). Needs DB changes 007, 012, 014 and 018. `{arena}` below is `periodic-arena` or `special-arena`.

| Call | What it does |
|---|---|
| `GET /{arena}/access` | What the entry needs: `canEnter`, `reason` (`PROFILE_REQUIRED`, `SUBSCRIBED`, `FREE_ENTRY`, `FREE_ENTRIES_USED`, `SUBSCRIPTION_REQUIRED`, `SHADOWS_REQUIRED`), `subscription` (`active` = Premium, `paid`, `learning`, `learningProgress`: XP against 1000, Shadows against 5 for Special Arena / 0 for Periodic), `freeEntries` (`limit`, `used`, `left`), `usesFreeEntry`, `profile` (`complete`, `missing`: `firstName`, `lastName`, `city`, `school`) |
| `GET /{arena}/campaigns` | `access`, `serverTime`, `featuredCampaignId` (the main card: the live one ending soonest that can still be played, else the next upcoming one), and the campaigns by section: `sections.liveNotAttempted`, `liveAttempted` (ending soonest first), `upcoming` (the next one first, with the countdown `startsInSeconds`), `closed` (the 5 latest ended ones the student played; `closedTotal`). `campaigns` is the list of before the sections (live, then upcoming), kept for now |
| `GET /{arena}/campaigns/{campaignId}` | One campaign in the same shape |
| `GET /{arena}/results?page=&perPage=` | Every ended campaign the student played, the latest first, in the same shape |
| `POST /{arena}/campaigns/{campaignId}/sessions` `{attemptNumber?}` | An attempt in progress is resumed (200), with or without a body. Otherwise the first call starts attempt 1 (201): the joining XP, a free entry when one is used; `{ "attemptNumber": 2 }` or 3 starts the next one (201), nothing charged. Without it, or with a number that is not the next one, or with none left: `409 ALREADY_ATTEMPTED` (`errors.attemptsUsed`, `attemptsLeft`, `nextAttempt`, and `sessionId`, `endedReason` of the last one), so a repeated call never uses up an attempt. Then, nothing created or used before all pass: live (`409 CAMPAIGN_NOT_AVAILABLE`, `errors.reason` `not_started` with `errors.startsInSeconds` / `startsAt`, `ended`, `closed`), questions available (200 `availability: NO_QUESTIONS`, `session: null`), the profile, for every new attempt (`403 PROFILE_REQUIRED`, `errors.missing`), the entry for attempt 1 (`402 PAYMENT_REQUIRED`, `errors.reason` `FREE_ENTRIES_USED` / `SUBSCRIPTION_REQUIRED`; Special Arena with Premium but fewer than 5 Shadows: `403 SHADOWS_REQUIRED`, `errors.shadows`, `errors.shadowsNeeded`) |
| `POST /{arena}/campaigns/{campaignId}/prize/claim` | The delivery address of a gift won (the body of the TIP claim): the prize becomes `claimed`, an admin ships it. `409 REWARD_NOT_CLAIMABLE` for an XP prize or a second claim |
| `GET /{arena}-sessions/current`, `GET /{arena}-sessions/{sessionId}`, `.../pause`, `.../exit`, `.../exercises/{exerciseId}/answer` `{requestId, answer}`, `.../hint`, `.../solution`, `.../skip` | As the other flows; `result: time_up` (the 5 minutes of active time ran out first) or `campaign_ended` (the campaign ended or was closed first): the action is not taken, the session is ended. Pause stops the active time (not the campaign's end) |
| `GET /{arena}/campaigns/{campaignId}/leaderboard` | Each student once, with their best attempt: score, then time, lowest first, and the `league`. **Only once the campaign has ended or was closed**: before, `409 LEADERBOARD_NOT_READY` (`errors.endsAt`), and the student sees only their own score and league in the campaign. `finalized` once its results are built. The top 50 and the student's own row (`me`) |
| `GET /sponsors?placement=&type=` | ("App - Sponsors") Active sponsors: `placement` (`periodic_arena`, `special_arena`, `puzzle_mix`, `weekly_challenge`, `training_arena`, `global`, `selected_page`, `general_logo`, `dedicated_logo`, `notification`), `type` (`sponsor`, `partner`); the student's city first, then country, then newest |

A campaign, the same fields in every section and in both arenas:

| Field | What it says |
|---|---|
| `state` | `upcoming`, `live`, `ended` |
| `attempts` | `max` 3, `used` (the one in progress included), `left`, `next` (the number to send; null while one is in progress or when none is left), `nextSeconds` (the time it would have: 300, or less near the end), `list` (every attempt, `best` on the one that counts) |
| `attempt`, `bestAttempt` | The latest attempt; the best one that has ended |
| `league` | `name` (`CHALLENGER`, `ELITE`, `LEGEND`), `official`, `next` and `pointsToNext`; null until the first attempt ends |
| `resultStatus` | `NONE`, `PROVISIONAL` (attempts left), `WAITING` (all 3 used, still live), `CALCULATING` (ended, a minute or so), `FINAL` |
| `result` | With `FINAL`: `rank`, `participants`, `league`, `score`, `timeSeconds`, `attemptsUsed`, `bestAttemptNumber`, `prize` (`rewardType`, `type` `XP` / `PHYSICAL`, `name`, `imageUrl`, `xpAmount`, `status`, `canClaim`, `trackingNumber`) or null |
| `canStart`, `canResume` | Show Play, or Continue |

Rules:

- **Profile.** Both arenas need the **first name, last name, city and school** in the profile, checked for every new attempt
  (`403 PROFILE_REQUIRED`, `errors.missing`).
- **Entry.** **Premium** is the **Paid** or the **Learning Premium** (see "Premium"); both count the same. Periodic Arena: **3 free competitions per account for life**
  (`accounts.freemium_arena_attempts_count`, as Rails; one per campaign entered, taken with attempt 1, whatever the attempts),
  then Premium; a Premium student never uses a free entry. Special Arena: Premium **and 5 unlocked Shadows** (every unlocked
  Shadow counts, whichever flow gave it; the 50 XP given instead of one do not), **no free entry**. Resuming never costs anything.
- **Leaderboard.** Shown once the campaign has ended or was closed; while it is live the student sees only their own score
  and league.
- **Campaigns.** Live from `from_date` to `to_date` once published; before that listed as upcoming (countdown, not playable).
  Drafts are never shown. Students see the campaigns of their country, grade, city and school, each only when the campaign names some (none named =
  everyone). A campaign of another arena or audience answers `404 NOT_FOUND`. An admin closing a live campaign ends it at once.
- **Questions.** The campaign's **20**, the **same for every student, in the same order**, frozen by the admin from the
  lessons picked (only exercises with the Challenge tick; fewer than 20: the Templates among them generate the rest, never
  past the different questions their ranges allow; a selection that cannot make 20 is refused in the admin). A Template's
  values are drawn per attempt, a different question for each of its slots and, while its ranges allow, none the student
  had in an earlier attempt. Every attempt asks the same exercises. A campaign made in the old admin gets its 20 at
  the first student's start; if its lessons cannot make them, start answers `NO_QUESTIONS` and nothing is used.
- **Admin: choosing the lessons.** Admin > Campaigns follows the weekly challenge chain, several choices at every level:
  Countries > Grades > Subjects (required), then Masters > Mains > Units (optional, to narrow). With countries, grades and
  subjects picked, the lessons are selected automatically: the lessons with Challenge exercises that ran in the last 3 months,
  the 10 most recent (Rails `auto_lessons_by_subject`); when none ran then, the most recent ones. The admin can tick or untick
  any eligible lesson (Customised / Reset to automatic); lessons without Challenge exercises cannot be picked. Saved as Rails
  `lesson_selection_mode` `manual` when masters, mains and units are all picked, else `auto`. Only sponsors that are Active and
  inside their contract today can be added to a campaign.
- **3 attempts, the best one counts.** Up to 3 per student and campaign while it is live, one after the other, each its own
  session (two taps or two devices: still one). Starting uses the attempt, however it ends; its score stays. The best one: the
  highest score, then the lowest time, then the earlier one. It decides the league, the rank and the prizes.
- **Two clocks**, as the Weekly Challenge (`common/challenge-clock.ts`): **5 minutes of active time** per attempt (paused time
  never counts; opened again without a pause call, 60 s of the time away at most; `timeout`, `time_limit`) and **the
  campaign's end** (real time; `timeout`, `campaign_ended`): an attempt started 2 minutes before the end has 2 minutes, and an
  attempt can be resumed while the campaign is live. An admin closing it ends its attempts at once (`timeout`,
  `campaign_closed`). Every call checks them first; an attempt nobody comes back to is ended when the results are built
  (`completedAt` is the campaign's end, not when it was noticed). `remainingSeconds` is the active time left, never past the
  end; `endsAt` the end if the student keeps going now. Completed when all 20 are finished (correct, Solution or Skip). `exit`
  ends the attempt.
- **Score and time.** 10 for a correct first answer, 5 after a wrong one, 0 for Solution and Skip, never boosted. The time is
  the **active time** used up to the last finished question, paused time not counted (`timeSeconds`).
- **League.** The best score as a share of the maximum (10 per question): 80 % or more `LEGEND`, 50 % `ELITE`, below
  `CHALLENGER`. Only the student's own score counts: other students never change it and it never falls. It is there as soon as
  an attempt ends (`session.league`), and becomes official at the end. Prizes go by rank and reward type, not by league.
- **XP.** The joining XP once per campaign, with attempt 1 (`main_stage_competition_joined` / `special_arena_competition_joined`,
  50 on the copy of prod, metadata `source_type: ArenaSession`, `campaign_id`). The answers' XP as they are given
  (`competition_type` `main_stage` / `special_arena`), but in attempts 2 and 3 only what goes past the best earlier attempt:
  a campaign credits its best score, not the sum (90, 140, 120 credit 90 + 50 + 0). `xpAwarded` is the answer's score,
  `xpCredited` what reached the account (0 possible); `session.xp`: `entry`, `answers` (the score), `credited`, `total`. A
  repeated `requestId` answers the first response: never twice the XP.
- **Subject tier.** From attempt 1 only: the next ones repeat questions whose solutions were shown.
- **Results: built by the API** (`campaign-results.service.ts`), no Rails job. Every minute, and when a student opens a campaign
  that has just ended, each one that is over gets in one transaction: its open attempts ended, the status Closed, the official
  leaderboard (`campaign_leaderboards`, with the league), the winners (`campaign_reward_allocations`) and
  `leaderboard_finalized`. A failure saves nothing and is tried again. Campaigns that ended before change 018 are left as they are.
- **Winners.** Each student competes with the best attempt and wins one prize at most; a place whose winner has one already goes
  to the next eligible student. In this order: XP Points Ranking (score above 0); Quick Solver (completed, every answer right the
  first time, lowest time); Five in a Row (completed, longest run of at least 5); Best per Minute (completed, at least 3 right the
  first time). Deleted accounts win nothing. XP prizes are added to the total XP at once, without boosts, with an XP history row
  (`campaign_reward_xp`, the allocation as source; DB change 023); gifts wait for the address.
- **Rails data.** `arena_sessions` (`arena_type` 1 / 2, `campaign_id`, `free_arena_pass` when a free entry was used) and one
  `arena_attempts` row per finished question, as before. The Rails leaderboard job must not run for these campaigns: it adds up
  every attempt. Rails' auto-close may close a campaign first; its results are still built here.
- **Sponsors.** A sponsor shows only while it is **active**: the admin's Active switch on **and** today inside its contract
  dates (India time). Both are checked on every call: switching a sponsor off hides it at once, in `/sponsors` and in the
  campaigns' `sponsors`.

## The current call (Lesson, Puzzle Mix, Training Arena, Weekly Challenge, the arenas)

`GET /lesson-sessions/current`, `GET /puzzle-mix-sessions/current` and `GET /training-arena-sessions/current` answer
the user's latest session of that flow, of any status (in progress, completed or ended), in the same shape as that
flow's `GET .../{sessionId}` (Lesson: `{ session, microLessons }`; Puzzle Mix, Training Arena: `{ session, exercises }`),
or `data: null` when there is none. Sessions of the old Rails flows are not included.

They come from Rails `puzzle_mix/current_session`, which the old app called after every answer: Rails answers did not
carry the run's progress, XP or time. In 2.0 every action answers the whole `session` and `GET .../{sessionId}` gives
a session by id, so the flows do not need `current`. It is kept, in all three flows alike, for a Home screen
"continue where you left off" (the last session, whichever lesson or unit). To find the open session of one lesson or
unit, use `activeSessionId` (curriculum for the Lesson; `GET /puzzle-mix/lessons`, `GET /training-arena/units`).

## Puzzle Mix and Training Arena: choosing the questions, availability, freeze and unlock

The same rules for both (`common/question-plan.ts`); only the scope and the numbers differ:

| | Puzzle Mix | Training Arena |
| --- | --- | --- |
| Exercises from | all micro lessons of the 1 to 5 selected lessons | all micro lessons of all lessons of the selected unit |
| Questions per run | 10 | 15 |
| Shadow | 5 correct, each lesson once a day | 10 correct, once per unit |
| Run ends | at 5 correct (as Rails), or after the 10th question (`out_of_questions`) | after the 15th question, whatever the score |

**Choosing the questions** (when a run starts):

1. The usable Challenge exercises: Challenge tick, not AHA, not memory cards, with a right answer marked;
   a Template only if it can make a question.
2. More than needed: a random 10 (15) of them, each once, so runs differ. Exactly as many: all, shuffled.
3. Fewer: each once, and **Templates make up the rest** with other values: the Challenge Templates, taking turns
   (several Templates share the extra questions evenly); when the lesson (unit) has no Challenge Template, its
   other Templates (Exercise tick only) are used. Each extra question differs from the ones that Template already
   made in the run; a Template with few possible questions repeats one only when it has no new one left.
4. No Challenge exercise but Templates in the lesson (unit): the whole run is made from those Templates.
5. The whole run is shuffled. A Regular exercise is never asked twice (it would be the same question).

**Several lessons** (Puzzle Mix, `planMix`): the same sources, lesson by lesson.

1. Each lesson gets an equal share: 10 / 5+5 / 4+3+3 / 3+3+2+2 / 2+2+2+2+2 (the remainder to the first in curriculum order),
   from its own Challenge exercises first, then its own Templates (rules 3 and 4).
2. What a lesson cannot fill goes to the others, one question at a time, to the one with the fewest so far. 2 Regular exercises,
   12, and a lesson with a Template: 2, 4, 4.
3. A Template repeats a question only when no selected lesson can make a new one.
4. Not shuffled as a whole: the lessons take turns, in a new random order each round, so a run that ends at its 5th correct
   answer has asked every lesson.
5. `AVAILABLE` when one of the lessons has a Template, or their Regular exercises together reach 10: two lessons that cannot run
   alone can run together.

So the same exercise (a Template) can appear more than once in a run, with other values each time. The URLs still
use `exerciseId`: it always means the current question (`session.nextExerciseId`, `nextPosition`); use
`exercises[].position` to tell them apart. A repeated `requestId` returns the response of the question it was
sent for. An exerciseId whose questions are all finished answers `409 EXERCISE_CLOSED`; one that only comes later
`409 NOT_CURRENT_EXERCISE`.

**Availability** (never an error; the curriculum is not affected):

| `availability` | When | App |
| --- | --- | --- |
| `AVAILABLE` | enough Challenge exercises, or Templates to make up the run | start it |
| `CHALLENGE_EXERCISES_NOT_AVAILABLE` | no usable Challenge exercise and no Template in the lesson (unit) | show a message for this lesson (unit) |
| `NOT_ENOUGH_EXERCISES` | some Regular Challenge exercises, fewer than 10 (15), and no Template to make up the rest | show a message (the content team can add exercises or a Template) |

The list calls (`GET /puzzle-mix/lessons`, `GET /training-arena/units`) give it per lesson (unit) with
`available`, `challengeExercises`, `fillTemplates` and `fillFrom`. Start gives it
as `availability` and, when it is not `AVAILABLE`, answers 200 with `session: null` and `exercises: []`, without
starting or ending anything (a run in progress stays, even with `restart: true`). `404 NOT_FOUND` only for a lesson
(unit) that does not exist in the user's country.

**Freeze**: the questions of a run (content versions, Template values) are fixed when it starts. Resuming gives the
same questions in the same order, with their state, retries and time, even if the exercises were edited, unticked or
deleted since, and even if the lesson (unit) is no longer available (`availability` is then `AVAILABLE` with null
counts: nothing was counted). Only a new run (or `restart` when a run can be made) picks new questions.

**Unlock**: `shadow.canClaim` is true when the run is completed with at least 5 (10) different questions answered
correctly (a correct answer after retries counts; Solution and Skip do not), and the lesson's (unit's) Shadow was not
earned before (Puzzle Mix: that day, see "Shadow: each lesson once a day"). The claim is refused with `SESSION_NOT_COMPLETED`, `SHADOW_NOT_EARNED` (Training Arena, under 10) or
`SHADOW_ALREADY_UNLOCKED` (`errors.reason`: `session`, `lesson_today` / `unit`). Every Shadow already unlocked: 50 XP instead.

## Time and pause (Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic and Special Arena)

**The server counts the time from its own clock, for exercises only; the app sends no seconds** (`timeSpentSeconds`
in a body is accepted and ignored, for older app builds). Lesson theory, videos and summaries are not timed. Each
session has a time mark. An exercise call (answer, hint, solution, skip) counts the seconds since the mark to
that exercise, at most 300 for one stretch (a phone left open on a question does not add hours), and moves the mark.
In Puzzle Mix, Training Arena, Weekly Challenge and the arenas the questions come one after another, so `pause` and `exit`
count the stretch to the current question. In the Lesson, where theory sits between exercises, `shown` starts an exercise's clock
(also `opened` and `summary-viewed` move the mark without counting anything), and `pause` counts the stretch only
when it names the exercise on screen (`{ exerciseId }`); `exit` counts nothing.

**Pause and resume** (the same in every flow: Lesson, Puzzle Mix, Training Arena, Weekly Challenge, Periodic and Special Arena):

| When | App sends | Server |
| --- | --- | --- |
| App goes to the background, Home, back, Pause button | `POST .../pause` (Lesson: `{ exerciseId }` on an exercise, nothing on theory or a video) | counts the stretch, then stops the clock (`session.paused: true`). Never an error, also for a paused or ended session |
| App comes back to the foreground | nothing | stays paused: the screen shows the session paused |
| The student opens the flow again (lesson, Puzzle Mix lesson, Training Arena unit, the challenge or competition) | the start call (`POST /lessons/{id}/sessions` ...) | resumes the same session with the same questions (`resumed: true`, `paused: false`); paused time is not counted |
| An action while paused | (any) | `409 SESSION_PAUSED`: call start, then retry with the same `requestId` |

**Network failure or app closed without the pause call** (the session stayed active): on the next start, every flow counts
at most 60 seconds of the gap as time still on screen (to the next open exercise), the rest as time away; a 5-minute flow
never past its remaining time. A session whose 5 minutes of active time are used up ends as `timeout` (`time_limit`) and is
never resumed. Lesson, Puzzle Mix and Training Arena have no wall-clock limit: a session can be resumed days later. Weekly
Challenge, Periodic and Special Arena also end with their live window (real time). The app should open the flow again with
its start call when it comes back (after a background tab, too): an action sent right after a long gap counts that gap, up to
5 minutes, as time on screen. Sessions do not expire (the Lesson's former 24-hour expiry is gone).

Where it is kept: `*_session_items.time_spent_seconds` per exercise (all retries), and the Rails attempt row when the exercise is finished (`lesson_attempts` in
full; `puzzle_mix_attempts` and `arena_attempts` at most 300, the Rails validation). Leaderboards are not changed
by this.

## Tokens

| Token | Lifetime | Rules |
| --- | --- | --- |
| access (JWT) | 15 minutes | ends at once on logout, password change or suspension |
| refresh | 24 hours, or 30 days after last use with Remember Me (90 days at most) | new one on every refresh; reusing a replaced one after 30 s ends the session; within 30 s: 409 `REFRESH_TOKEN_ROTATED` (use the newest) |
| sign-up | 30 minutes | encrypted; holds the email and the password hash between the two screens |
| Google sign-up (`sg_`) | 30 minutes | encrypted; holds the Google-verified email and Google user id until the profile screen is sent; never accepted where an email sign-up token is expected, or the other way round |
| email verification | 24 hours | single use, only the newest link works |
| password reset | 30 minutes | single use, only the newest link works; resetting ends every session |

Only hashes of refresh, verification and reset tokens are stored.

## TIP Competitions

Creative competitions an admin runs (Admin > TIP Competitions): students read the brief (text, an image or a video)
and send **one entry** (an image or a video, with a description) **while the competition is live**. After it ends the
admin rewards and ranks the entries, then finalizes; only then do students see the results and claim gifts. No session
and no clock: the entry is one call. Competitions with a **voting window** (DB change 022, see "TIP voting" below) add
replacing the entry, student voting and a ranking by votes; competitions without one work exactly as described here.

| Call | What it does |
|---|---|
| `GET /tip-competitions?filter=all\|live\|past\|mine&page&perPage` | Started, published or closed competitions (drafts and scheduled ones are hidden), live first (ending soonest first), then the latest ended. Each: `state` (`live`, `in_review`, `results`), `startsAt`, `endsAt`, `remainingSeconds` (0 unless live), `participants`, `submitted`, `canSubmit` |
| `GET /tip-competitions/{competitionId}` | The same plus `content` (`text`, or `file` with `type` image / video and its `url`), `mySubmission`, `myResult` (once final), `othersVisible`. Hidden ones: `404 NOT_FOUND` |
| `POST /tip-competitions/{competitionId}/submission` (multipart: `file`, `description`) | The student's one entry (201, the detail). `file`: JPEG or PNG up to 5 MB, or MP4, MOV or WebM up to 50 MB, checked by its first bytes too (a renamed file is refused); `description`: 1–1000 characters. Not live: `409 TIP_COMPETITION_NOT_OPEN` (`errors.reason`: `not_started`, `ended`, `closed`); a second entry: `409 ALREADY_SUBMITTED`; over 50 MB: `413`; storage not set up: `503 SERVICE_NOT_CONFIGURED` |
| `GET /tip-competitions/{competitionId}/submissions?page&perPage` | Other students' entries, newest first (never the student's own): `userName`, `favoriteColor`, `description`, `media`. While live, only after sending an entry: otherwise `403 TIP_ENTRIES_HIDDEN` |
| `GET /tip-competitions/{competitionId}/results` | `final: false` and no winners until the admin finalizes; then `winners` by rank (top 50: `rank`, author, `isMe`, `prize` gift or XP, the entry) and `me` |
| `POST /tip-competitions/{competitionId}/reward/claim` `{fullName, email, phone, addressLine1, addressLine2?, city, country, postalCode}` | Claims a gift once the results are final (200, the student's result with `rewardStatus: claimed`). XP rewards are credited on finalize: nothing to claim. Not final, an XP reward or already claimed: `409 REWARD_NOT_CLAIMABLE`; no reward: `404` |

Rules:

- **Admin**: creates a Draft, publishes it with a start and end. Until it starts it can be edited (once anyone has
  submitted, the name, content and start are fixed). **Once live nothing can be edited** (not the end, not the
  description, not the status): the only action is **End now** (the competition page), which closes it and sets its end
  to now. Once closed or past its end, it stays as it is; a competition past its end is closed when the admin opens it
  (and by the Rails job).
- **End now during uploads**: the entry and End now take the competition row in turn, so an entry is either saved before
  the end or refused (`409 TIP_COMPETITION_NOT_OPEN`, `closed`) with its uploaded file removed. Entries already sent stay.
- **One entry per student**: also enforced by the database's unique index (two devices: one entry, the other
  `ALREADY_SUBMITTED`). An entry cannot be edited or removed by the student.
- **Review** (after the end): the admin gives entries a gift or XP and orders them (rank 1 is the winner, arrows to move
  up or down). Nothing is visible to students, nothing credited, nothing claimable until **Finalize**.
- **Finalize**: credits each XP reward to the student's `total_xp` (and the Learning badge at 1000 XP) with an XP history row
  (`tip_reward_xp`, the allocation as source; DB change 023: without it Finalize answers 503), publishes the
  ranking and opens gift claims. After it the competition, the rewards and the ranking cannot change; the admin only
  ships and delivers claimed gifts (`rewardStatus`: `pending`, `claimed`, `shipped` with `trackingNumber`, `delivered`;
  XP: `credited`).
- **Others' entries** are hidden while live until the student sends their own (no copying); after the end everyone can
  see them. The old app showed them to everyone at any time.

### TIP voting (DB change 022)

A competition with a voting window (the admin sets it on new competitions: it starts at or after the end of submissions)
runs **submissions → voting → prizes → results**, one after another. Competitions without a window ("old" ones, all those
created before 022) keep the review flow above. Every competition answer carries:

| Field | Meaning |
|---|---|
| `mode` | `voting` or `review` (old) |
| `phase` | Voting: `submission`, `waiting` (submissions over, voting not started), `voting`, `counting` (voting over, prizes being given), `results`. Old: `submission`, `review`, `results` |
| `votingStartsAt`, `votingEndsAt` | The window (`null` on old ones) |
| `phaseEndsAt`, `phaseRemainingSeconds` | The countdown of the current phase (`null` / 0 when nothing is timed) |
| `canVote`, `myVotesCount` | Whether the student can vote now, and how many entries they picked |

The phase follows the dates, also after Rails' job closes the competition at the end of submissions.

| Call | What it does |
|---|---|
| `GET /tip-competitions?filter=...\|voting` | `voting`: competitions in their voting phase (they come right after the live ones in `all`). Guests can list and open competitions too |
| `POST /tip-competitions/{id}/submission` | As above; a voting competition also needs a complete profile (first and last name, city, school): `403 PROFILE_REQUIRED` with `errors.missing` |
| `PUT /tip-competitions/{id}/submission` (multipart: `file`, `description?`) | Replaces the entry's file (and description when sent): 3 uploads in all, only during submissions and before the entry's first vote. `mySubmission.uploads`, `uploadsLeft`, `canReplace`, `replaceBlockedReason`. Refused: `409 SUBMISSION_LOCKED`, `errors.reason` `old_competition`, `not_open`, `has_votes`, `no_uploads_left` |
| `GET /tip-competitions/{id}/submissions` | From voting on, every entry but the student's own, visible to everyone (no entry needed), in an order of its own for each student, with `votedByMe`. The author's details are in the answer; the app does not show them while voting. No vote counts until the results |
| `PUT /tip-competitions/{id}/votes` `{ "submissionIds": [a, b, c] }` | Exactly 3 other entries (all of them when there are fewer than 3), never the student's own. Replaces the student's earlier votes: they can be changed until voting ends. Answers `myVotes` (`submissionIds`, `required`, `canVote`). Any registered student can vote. Not in voting: `409 VOTING_NOT_OPEN`; a wrong set: `422` with `errors.submissionIds` |
| `GET /tip-competitions/{id}/results` | After finalize, also `ranking`: every entry (top 50) with `place`, `votes`, author, `isMe`, `prize` (or `null`), the entry; `winners` carry `votes` and `place` too |
| `POST /tip-competitions/{id}/reward/open` | The student opened their prize chest (`myResult.opened`) |

`myResult` adds `place`, `votes`, `opened` and, for a gift, `parentConsent`.

Rules:

- **Ranking**: most votes first; equal votes, the earlier entry (its first upload) first.
- **Prizes**: after voting ends the admin gives gifts or XP on the competition page, with the entries in vote order (same
  steps as the review flow: assign, order, finalize). There is no fixed number of winners. Results are shown only after
  finalize.
- **End now**: during submissions it ends them (the voting window stays as planned); during waiting or voting it ends the
  voting at once (the votes so far count).
- **Physical prizes need a parent**: a gift of a voting competition is shipped only after a parent accepted (see "Parent
  consent"). The student can claim the address before; the admin's Ship waits. Old competitions ship as before.

### Parent consent (physical prizes)

One consent per student account (DB change 022). The student enters a parent's email and phone; the parent gets an email
with a link valid 14 days to the app's `APP_PARENT_CONSENT_PATH` page (default `/ParentConsent?token=`), and accepts or
declines there without signing in. Accepting sets the profile's `parent_verified` (as Rails). Email only: no SMS.

| Call | What it does |
|---|---|
| `GET /me/parent-consent` | `status` (`not_requested`, `pending`, `accepted`, `declined`), `parentEmail`, `parentPhone`, `requestedAt`, `decidedAt` |
| `PUT /me/parent-consent` `{ parentEmail, parentPhone }` | Sends (or sends again) the email: `status: pending`, `emailSent`, `resendAvailableInSeconds`. Not the student's own email (`422`). An accepted consent for the same email is kept. Limits: 1 a minute, 5 a day per student (`429 RATE_LIMITED`) |
| `POST /parent-consent/view` `{ token }` | The parent's page: `childFirstName`, `status`, `expiresAt`, `canDecide`, what is kept and why. `400 TOKEN_INVALID` / `TOKEN_EXPIRED` |
| `POST /parent-consent/decide` `{ token, decision: accept \| decline }` | Answers once: the same answer again returns the same result; the other one `409 PARENT_CONSENT_DECIDED`. Expired: `400 TOKEN_EXPIRED` (the student sends a new one) |

On Dev (`APP_EXPOSE_VERIFICATION_TOKEN=true`) the `PUT` answer also has `consentToken`, so the parent page can be tested
without the email.

## Monthly titles (Achievements)

Profile › Achievements › "Monthly titles" ("Student of the Month"). All 9 titles every time, each with its unique `metricKey`
(Rails `metric_type`; the app has the names, texts and images): `best_focused_student`, `improver_of_month`,
`finest_weekly_challenger`, `best_puzzle_mixer`, `training_champion`, `challenger_of_month` (shown as **Most Consistent**),
`performer_of_month`, `best_achiever`, `best_shadow_finder`. A title won in the period has `highlight: true` (colour); the others
are black and white. Only the student's own rewards (no list of other winners). An account is needed (no guests).

| Call | What it does |
|---|---|
| `GET /me/achievements/monthly` | No filter: **last month** (India time); the current month when the account is newer. `?year=&month=`: that month. `?year=`: the whole year (`earnedCount` and `wins` per title, `period.months`) |
| `GET /me/achievements/monthly/{year}/{month}/{metricKey}` | One title in one month: that month's prize and the student's reward (for a tap on a title) |
| `POST /me/achievements/monthly/{allocationId}/collect` | An XP prize: adds it to the total XP once, with an XP history row (`monthly_reward_xp`), never multiplied by a Shield. Answers the title and `collected { xp, totalXp }` |
| `POST /me/achievements/monthly/{allocationId}/claim` | A gift: the delivery details (the same body as TIP). Shipped after a parent's consent (`PUT /me/parent-consent`) |
| `POST /me/achievements/monthly/popup/seen` | Hides the "new monthly reward" popup (`showPopup`); nothing else changes |

- **Months**: from the month the account was created to the current month (`availableRange`), in every view and filter. Anything
  else: `422 PERIOD_OUT_OF_RANGE`, with `errors.allowedFrom` / `errors.allowedTo` (`YYYY-MM`). A year view starts at the
  account's month. `month` needs `year`.
- **`period.status`**: `in_progress` (the current month: today's active prizes, `offered` per title; titles are given after it
  ends), `completed` (titles given), `not_processed` (a past month with no titles given yet).
- **`prize`** / **`criteria`** / **`offered`**: the current month: today's active settings (`offered: false`, `prize: null` for an
  inactive title). A month the 2.0 job processed: the settings it used, for every title. A month of the previous app: only the
  prize actually won, as kept with the reward (type, XP, gift name and image); titles not won have `prize: null`, `offered: null`.
  Today's settings are never shown for past months. `criteria`: the title's thresholds (null when not known or not set).
- **`reward.status`**: XP `ready_to_collect` (`canCollect`), `collected`, `credited_legacy` (an old prize of the previous app:
  earned, nothing to collect); gift `claim_required` (`canClaim`), `claimed`, `shipped` (with `trackingNumber`), `delivered`;
  `parentConsent` for gifts.
- **Collect**: `409 ALREADY_COLLECTED` (a second or simultaneous tap credits nothing), `409 REWARD_NOT_CLAIMABLE` (a gift, or an
  old XP prize), `404` for another student's reward; `503 NEEDS_DB_CHANGE` without db changes 023 / 024 (nothing credited).


## Competition Prizes and Monthly Prizes (Achievements)

Profile › Achievements has two prize sections, two separate lists with **the same claim rules**:

- **Competition Prizes**: the student's Periodic Arena, Special Arena and TIP prizes (rows of `campaign_reward_allocations` and
  `tip_competition_reward_allocations`), once the results are out (arena results built / TIP rewards finalized).
- **Monthly Prizes**: the prizes won with monthly titles (`monthly_reward_allocations`).

Each table keeps its own rows and its own XP event (`campaign_reward_xp`, `tip_reward_xp`, `monthly_reward_xp`); nothing is mixed.
The **Monthly titles** list above only shows which titles were won (and keeps its current answer): a prize's claim never changes a
title's `earned` / `highlight`.

| Call | What it does |
|---|---|
| `GET /me/competition-prizes` | The list. `?source=periodic\|special\|tip`, `?type=xp\|gift`, `?status=to_claim\|claimed\|all` (default all), `?page=`, `?perPage=` (default 10, at most 50) |
| `GET /me/competition-prizes/{prizeId}` | One prize. `prizeId` is the source and the table's id: `periodic-55`, `special-7`, `tip-12` |
| `POST /me/competition-prizes/{prizeId}/claim` | XP: no body; the XP is added once. Physical prize: the delivery details (the same body as TIP) |
| `GET /me/monthly-prizes` | The list. The same filters, without `source` |
| `GET /me/monthly-prizes/{prizeId}` | One prize (`prizeId`: the allocation id) |
| `POST /me/monthly-prizes/{prizeId}/claim` | As above |

- **The standard claim**: an XP prize is allocated `to_claim` (no XP, no XP history yet); the claim adds it to the account's XP
  through the common XP service, with **exactly one** XP history row (the allocation as `source_type` / `source_id`), never
  multiplied by a Shield, and answers `credited { xp, totalXp }`. A second claim, or two taps at once: `409 ALREADY_CLAIMED`,
  nothing added. A physical prize: the delivery details make it `claimed`; an admin ships it after a parent's consent (`PUT
  /me/parent-consent`; `parentConsent` on the prize) and marks it `delivered`. A missing or invalid body: `422`.
- **`status`**: `to_claim` (`canClaim`), `credited` (XP added), `claimed`, `shipped` (`trackingNumber`), `delivered`, and
  `not_claimable` (an old XP prize of the previous app, marked credited by Rails without the XP: earned, nothing to claim).
- **Order and paging**: prizes waiting to be claimed first, then the newest. `summary { toClaim, xpToClaim, giftsToClaim }` counts
  every waiting prize whatever the filter (a badge, a "Claim" banner). `total` and `hasMore` are for the filter. Suggested UI: the
  Achievements tab shows the first few (`perPage=3`, waiting ones first) with **View all** when `hasMore`; the full list loads page by
  page. The list grows by up to 9 monthly prizes a month plus competition prizes, so it is paged rather than returned whole.
- **Competition XP** (DB change 026, no server switch): once 026 is applied, Periodic / Special Arena and TIP XP prizes are allocated
  pending and credited when claimed here. Before 026 they are still credited when results are built / at Finalize, and listed as
  `credited`. Monthly XP is always claimed (Step 2).
- **Other screens agree**: the arena result's `prize` and TIP's `myResult` carry the same `prizeId` and `canClaim` (also for a pending
  XP prize). The older claims stay: `POST /{arena}/campaigns/{id}/prize/claim` and `POST /tip-competitions/{id}/reward/claim` (gifts
  only; an XP prize answers `REWARD_NOT_CLAIMABLE`), `POST /me/achievements/monthly/{allocationId}/collect` and `.../claim`; they
  use the same claim code, so a prize claimed one way is claimed for the other.
- **Errors**: `404 NOT_FOUND` (not the student's, not public yet, or a `prizeId` of another arena), `409 ALREADY_CLAIMED`,
  `409 REWARD_NOT_CLAIMABLE` (`not_claimable`), `503 NEEDS_DB_CHANGE` (claiming XP without DB change 026 for competitions or 024 for
  monthly prizes: nothing is credited).
## About Us, Authors & Contributors, Terms & Conditions and Contact Us

Settings > About. Sponsors are listed by `GET /sponsors` (above). No DB change.

| Call | What it does |
|---|---|
| `GET /pages/about-us?languageId=` | The About Us page in a language (no sign-in needed) |
| `GET /pages/authors-and-contributors?languageId=` | The Authors & Contributors page in a language (no sign-in needed) |
| `GET /pages/terms?languageId=` | The published Terms & Conditions in a language (no sign-in needed) |
| `POST /contact` `{message, name?}` | A signed-in student writes to Tedix (201) |

Rules:

- **Language**: `languageId` when sent (the student's `appLanguage.id` from `GET /me`; before sign-in, the language chosen
  in the app). Without it, the app language of the account whose access token is sent; without a valid token, Romanian
  (the pages are public, so a wrong or expired token is no error). An unknown id answers 422. The Romanian page is the original; every other language is its
  translation, managed in Admin > Legal & About. A translation is shown when it exists and was written for the current
  original; otherwise the Romanian original is shown with `fallback: true` (the app may say the page is not available in
  the student's language yet). `language` is the language of `content`.
- **About Us**: machine translations are shown too. A page saved per language in the old admin counts as that language's
  translation until a new one is saved (as the admin shows it). An old page that only holds a copy of the Romanian text is
  not a translation: the answer has `fallback: true`, and Admin shows the language as missing, so "Translate" fills it.
- **Authors & Contributors**: machine translations are shown too; saved changes are live at once.
- **Terms & Conditions**: a legal text, so only translations an admin wrote or checked (`edited`, `reviewed`) are shown,
  never machine translations; and only the published version, never the admin's draft. `publishedAt` is when it was
  published; `version` changes when the text students can see changes, in any language (a hidden machine translation
  does not count).
- **Content** is HTML from the admin's editor, cleaned on the way out: paragraphs, bold, italic, underline, strike-through,
  lists, quotes, headings, Quill alignment classes, and links to http, https, mailto and tel (they open in a new tab).
  Everything else (scripts, styles, images, iframes, event handlers, other link types) is removed. Show it as rich text.
  Answers may be cached for 5 minutes (`Cache-Control`), but not when the language comes from the account.
  `404 NOT_FOUND` when the page has not been written yet.
- **Contact Us**: signed in only. The form (as the prototype) has Name, Email and Message. **Email** is the account's own
  (verified) email from `GET /me`, shown read-only: the answer goes there (`replyTo`), and the API takes no email (an
  `email` field from an older app is ignored), so nobody can write in someone else's name; to get answers elsewhere, the
  student changes the account email. **Name** is prefilled from the profile and can be changed (a parent may write):
  2-60 characters (letters first; no tags or links); the profile's first and last name (or user name) when missing. No
  phone. `message`: plain text, 10-2000 characters after cleaning (line breaks kept, control and invisible characters removed, at
  most one empty line in a row; HTML is kept as typed and never shown as HTML). Limits: one message a minute and 5 per 24 hours
  per account, counted from the saved messages (so two sends at once, a restart or several servers can't get past them); the same text within 24 hours answers `409 DUPLICATE_MESSAGE`. Messages are
  stored in the Rails table `contacts` and listed, read-only and newest first, in Admin > Legal & About > Contact Messages.
  Students cannot list, read, change or delete messages (the Rails routes let any signed-in user do that).

## Edit account (profile, login email, password, delete account)

The Profile > Settings screens: **Edit account** (the form), **Password** and **Delete account**. `GET /me` (above) reads the
profile and shows `pendingEmailChange`. The email change needs DB change 015; the rest needs none.

| Call | What it does |
|---|---|
| `PATCH /me` | Saves the form and the Settings switches: `userName`, `firstName`, `lastName`, `phone`, `parentPhone`, `parentEmail`, `teacherEmail`, `countryId`, `gradeId`, `cityId`, `schoolId`, `appLanguageId`, `notificationsAllowed`, `dailyGoal` (1-4 lessons), `streakGoal` (2, 4, 7 or 10 days; see "Streak and daily goal"). A missing field stays as it is; `null` or "" clears an optional one. Returns `{ profile, changed }` (`profile` as `GET /me`) |
| `POST /me/email-change` `{newEmail, currentPassword}` | Sends a confirmation link to the NEW address (202). The login email does not change yet |
| `DELETE /me/email-change` | Cancels the pending change (its link stops working); `404 EMAIL_CHANGE_NOT_PENDING` when there is none |
| `POST /auth/email-change/verify` `{token}` | The page the link opens (APP_EMAIL_CHANGE_PATH, default `/ConfirmEmailChange?token=`): checks the link without using it (the new address, partly hidden) |
| `POST /auth/email-change/confirm` `{token}` | Switches the login email. No sign-in needed (the link may be opened on another device) |
| `POST /me/password` `{currentPassword, password, passwordConfirmation}` | Changes the password; the answer is a NEW session (as login) for this device |
| `POST /me/delete` `{password}` or `{googleIdToken}` | Deletes (anonymises) the account |

Rules:

- **Profile save**: only fields whose value changed are checked, with the sign-up rules (names: 2-20 letters of any alphabet;
  phones: international form; emails; user name: unique, `409 USER_NAME_TAKEN` with a suggestion). Saving the form unchanged
  never fails on older data (phones without "+", a grade of another country...). All field errors come back at once; unknown
  fields and `email` are refused (the login email has its own flow). Country, grade, city and school must fit together: a new
  country needs a grade of that country (`gradeId`), and a city or school that no longer fits is cleared. The names Rails keeps
  next to the ids are updated, `display_name` follows the user name (leaderboards), and a new parent phone or email resets the
  parent confirmation (`parent_verified`; the parent consent flow is a later feature). The current unit stays unless it is not
  in the (new) country, then the default one of the grade is chosen. Phones are not verified by SMS (no SMS provider).
- **Login email**: needs the current password; refused when it is the current address (`SAME_EMAIL`) or used by another
  account, verified or not, or an admin (`409 EMAIL_IN_USE`). The link goes to the new address, lasts 24 hours, works once,
  and only the newest one works; it dies when the password changes. Until it is opened the old email keeps working.
  Confirming switches the email, **ends every session** (sign in again with the new email), stops the reset and verification
  links mailed to the old address, and emails the old address. If another account took the address meanwhile: `409
  EMAIL_IN_USE`, nothing changes.
- **Accounts created with Google** that never set a password (`password_source: social_auto`): email change and password
  change answer `403 PASSWORD_NOT_SET`: set a password with "Forgot password" first. To delete, they confirm with a fresh
  "Sign in with Google" (`googleIdToken`) of the linked Google account (`403 GOOGLE_ACCOUNT_MISMATCH` for another one).
- **Password**: the current password (`422 WRONG_PASSWORD`, `errors.currentPassword`), then the sign-up rules; not the current
  one (`SAME_PASSWORD`). Every session ends and this device gets the new tokens in the answer: store them. Reset,
  verification and email change links sent before stop working; the account email is told.
- **Delete account**: refused while a paid subscription is active or pending (`409 SUBSCRIPTION_ACTIVE`: cancel it first)
  and while a claimed physical prize is not delivered (`409 PRIZE_IN_DELIVERY`). The account is anonymised in one
  transaction, never deleted (74 Rails tables refer to accounts): the email becomes `deleted-<id>@deleted.invalid` (the
  address can sign up again), the password is replaced, the Rails status becomes `deleted`; names, phones, parent and teacher
  emails, date of birth, city, school, photo and social links, prize delivery details, delivery addresses, contact-form
  details, saved cards, the Google link and every session and link are removed, and so are shared images with their public links. XP, lessons, answers, Shadows, results,
  leaderboards (shown as `deleted_<id>`), TIP entries, prize records and subscriptions stay, without personal data. The
  address gets a goodbye email.
- **Stripe**: when the account has a Stripe customer, a change of the email or a profile field Rails sends to Stripe updates
  the customer afterwards (as Rails' StripeCustomerSyncJob; retried, and logged with the account id if Stripe fails), and a
  deleted account's customer keeps its billing history without personal data. Without STRIPE_SECRET_KEY nothing is sent.
- **Limits**: 30 profile saves per 15 minutes; 5 wrong passwords per 15 minutes per account (email change, password,
  delete); email change links: one per minute and 3 per hour per account, 5 per hour per address.

## Guest Flow (Explore without an account)

Welcome > **Explore** (`POST /guest/start`) > an AHA exercise > the landing screen, 3 minutes without an account. Needs DB change 019 (`503
NEEDS_DB_CHANGE` until then). A guest is a real account (Rails type `EmailAccount`, not verified, email
`guest-<uuid>@guest.invalid`, user name `guestXXXXXXXX`, no main-leaderboard row) with an `app_guest_accounts` row beside it.

| Call | What it does |
|---|---|
| `POST /guest/start` `{deviceId}` | When the student taps Explore, before the AHA exercise, only when the app has no stored guest session. Returns this device's live guest (new tokens: its older ones stop working) or a new one: `{ created, session, guest, content }`. Store the session with `isGuest: true`. `deviceId`: a random id the app makes once and keeps (16-100 of `A-Z a-z 0-9 - _`). 120 per hour per IP |
| `POST /guest/aha` | An AHA exercise: any usable one marked AHA of Romania, whatever its grade, lesson or micro lesson (also one of a Weekly Challenge). `{ source: 'exercise', mode, exercise, attemptToken }`, `exercise` as in the lesson flow. Each call gives this device another one; when it has seen them all they come again, the last one last. `{ source: 'fallback' }`: there is none, show the app's own exercise |
| `POST /guest/aha/answer` `{attemptToken, answer}` | `{ result, steps, attemptToken, correctAnswer?, xp }`, the answer as in the lesson flow. `wrong`: try again, no limit. `correct`: `xp` is the answer of `aha-completed` (50 XP, once per guest). Tap & Pair and Find the Mistake: send the returned `attemptToken` with the next step |
| `POST /guest/aha/hint` `{attemptToken}` | `{ hint }`; it does not change the XP. There is no solution call for guests |
| `POST /guest/aha-completed` | Only for the app's own exercise (`fallback`), which the app checks itself: 50 XP (event `guest_aha_completed`), once per guest; a repeat answers `alreadyCredited: true` |
| `POST /guest/timer/start` | When the landing screen has loaded the curriculum: starts the 3 minutes. Set once by the server; repeats change nothing |
| `GET /guest/me` | When the app opens or comes back: `state` (`not_started`, `active`, `ended`), `remainingSeconds`, `windowEndsAt`, `deleteAt`, `graceSecondsLeft`, `totalXp`, `shadows`, `openActivities` |
| `POST /guest/discard` `{guestToken}` | "Start over": deletes the guest and its data now. Not needed after a login |

Rules:

- **AHA**: the three `aha` calls work for guests only (`403 GUEST_ONLY`) and never start the 3 minutes. A token is valid for 24 hours
  and for that guest (`400 ATTEMPT_INVALID`: get an exercise again). Memory cards and exercises without a right answer are left
  out. Which exercises a device has seen is kept in the server's memory: after a restart one can come again.
- **Content**: Romania, grade 9, the course Algebra, the first unit in curriculum order (chapter number, unit number). When that is
  missing: Mathematics of grade 9, any subject of grade 9, the nearest grade of Romania (10, 8, 11, 7...), then any country,
  Mathematics first. `content.match` says which (`preferred`, `grade_math`, `grade_any`, `nearest_grade`, `any_country`).
  `503 GUEST_NOT_AVAILABLE` only when no unit has a playable lesson at all.
- **What a guest can use**: Lessons, Puzzle Mix, Training Arena and Weekly Challenge, with the normal calls and the guest's
  tokens, plus `GET /me` (`isGuest: true`, a placeholder email: do not show it), `GET /me/unit`, the curriculum and
  `POST /shares`. Every other route answers `403 ACCOUNT_REQUIRED` (show Create account / Log in); Periodic and Special Arena,
  the Collection, Banana Rewards, `PUT /me/unit` and the account screens need an account. Each guest answer has the header
  `X-Guest-Remaining-Seconds`; CORS exposes it to the web app (`Access-Control-Expose-Headers`).
- **The 3 minutes** run on the server clock (refresh, other tabs and the device clock never change them). They start with
  `timer/start`, or with the first learning action if that call never came. Afterwards: reads and `pause` still work, everything
  else answers `403 GUEST_WINDOW_ENDED` (an answer already on its way gets 5 seconds; a start never does). Activity time is the
  normal one of each flow (nothing special for guests).
- **Deadline** (`deleteAt`): 30 minutes after the guest was made while the 3 minutes have not started, then the end of the 3
  minutes + 20 minutes. Register before it (for email: open the verification link before it; the link expires at the deadline).
  Afterwards the guest and all its data are deleted (about 2 minutes later, by the API's cleanup).
- **Register** (Create account): send `guestToken` (the guest session's refresh token) with `POST /signup/complete` or `POST
  /signup/google/complete` (and with `POST /auth/google`). The guest account BECOMES the new account: XP (the AHA 50 included),
  Shadows and activities stay. Email: the guest's tokens stop working at once (`guestProgressKept: true` in the answer); the
  link signs in. Open activities continue with their start call (60 seconds of the time away count at most). Another pending
  sign-up of the same email is replaced. A guest is never merged into an existing account.
- **Log in to an existing account**: send `guestToken` with `POST /auth/login`: the guest is deleted after the login; nothing
  is moved. Google: `POST /auth/google` with `guestToken` answers `409 ACCOUNT_ALREADY_EXISTS` when the Google account already
  has a Tedix account (show "This account exists. Log in?"); send it again with `loginExisting: true` to sign in (the guest is
  deleted).
- **After a logout**, Explore makes a new guest (a registered guest never comes back as a guest). An invalid, expired or
  foreign `guestToken` is ignored. A refresh that fails (`401`) means the guest is gone: clear it, back to Welcome.
- **Admin**: guests are not listed among app users. The cleanup never deletes a verified account, and it does not touch a guest
  with rows in a table it does not know: it marks it (`cleanup_blocked_at`, `cleanup_note`) and logs it. New tables that refer to
  accounts must use a column ending in `account_id` or a foreign key, so the cleanup sees them.

## Notifications

Work with DB change 038. Before it the list is empty and everything else is as before. Every title, text and email is in English.

| Call (signed-in account; a guest gets `403 ACCOUNT_REQUIRED`: hide the bell) | Answer |
|---|---|
| `GET /notifications?page=1&perPage=20` | `items`, newest first, `total`, `hasMore`, `unread`. `perPage` at most 50 |
| `GET /notifications/unread-count` | `{ unread }`. Ask when the app opens, when the student comes back to it, and every 2 minutes while it is open |
| `POST /notifications/{id}/read` | `{ unread }`. Again changes nothing; another student's: `404 NOT_FOUND` |
| `POST /notifications/read-all` | `{ unread: 0 }` |

An item: `id`, `type`, `title`, `body` (ready text, can have line breaks), `read`, `createdAt`, `action` and `values` (what is in the text, for a translation
later). `action` is `null` or `{ label, screen, params }`: one button that opens a screen. It is made when the list is read: "Claim prize" becomes "See
prize" after the claim. Show no button for a `screen` the app does not know, and an unknown `type` like any other.

| `screen` | `params` |
|---|---|
| `home`, `competitions`, `subscription` | none |
| `periodic`, `special`, `weekly`, `tip` | `id` of the arena, challenge or competition; none: the list |
| `prize` | `prizeId` (as in `GET /me/competition-prizes` and `/me/monthly-prizes`); none: the prizes |
| `titles` | `year`, `month` |
| `shields` | `id` of the Shield |

| `type` | When | Email | The switch stops it |
|---|---|---|---|
| `arena_open` | An arena starts that is for this student and that they can enter | | yes |
| `arena_last_day` | Last 24 hours of an arena of 3 days or more, played, attempts left | | yes |
| `arena_results`, `tip_results`, `monthly_titles` | The results are out | with a physical prize | |
| `weekly_open`, `tip_open`, `tip_voting_open` | It opens (voting: with an entry of someone else) | | yes |
| `prize_reminder` | Once, 7 days later: a prize still waits, or no parent was asked | physical prize | |
| `parent_answered`, `parent_link_expired` | The parent said yes or no, or did not answer in 14 days | | |
| `prize_shipped`, `prize_delivered` | An admin marks it | shipped, to the address of the delivery | |
| `shield_complete` | The last Shadow of a Shield | | |
| `learning_premium_on`, `learning_premium_off` | XP crosses 1,000 without paid Premium; each at most once a month | | |
| `welcome`, `report_resolved` | The account is ready; a report was solved | | |
| `premium_active`, `payment_problem`, `price_question` | As their emails | the existing ones | |
| `premium_renews` | 14 days before a plan of 6 months or longer renews | yes | |
| `premium_ends_soon`, `premium_ended` | 7 days before paid Premium ends for good; it ended | | |
| `announcement` | An admin sent it | service messages, when chosen | only news |

The switch is `notificationsAllowed` of `GET` / `PATCH /me` and of sign-up. Rails' column is off by default: an account made without that question has "off".
Suspended, not verified and deleted accounts get nothing. At most one reminder (`arena_last_day`, `prize_reminder`) a day.

**Nothing twice.** Each notification has a unique key (what happened + the student) and is saved in the transaction of what happened. Nothing from before
notifications started is told, and nothing whose moment has passed.

**Renewal reminders are ours**, not Stripe's: "Send emails about upcoming renewals" stays off in Test and Live. The date, price and that it still renews are
read from Stripe right before; one per renewal; checked again when the email had to wait. Not while a price question is open.

**Emails** are saved first and then sent. A failure is tried again after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours, then marked failed with its
reason; an address that does not exist fails at once. One that is no longer true (claimed, renewal off, withdrawn) is not sent. The four with a private
link (verify, reset, confirm email, parent) are sent at once and never stored; the price question and its reminders keep their own hourly retry. If a
server stops in the moment between sending and saving, that one email can arrive twice.

**A physical prize is shipped only after a parent agreed**: arenas, monthly titles and TIP, also old TIP competitions (since DB change 022).

**Admin.** `GET /admin/api/alerts` (`group`, `view=open|done`, `page`), `/alerts/unread-count`, `POST /alerts/read-all`, `/alerts/{id}/read`,
`/alerts/{id}/done`: the work that waits, only for roles that may do it; it closes by itself, except contact messages and declined prizes. Announcements:
`/admin/api/notifications` (draft, send or schedule, stop, withdraw, duplicate, test, try failed emails again). News is only in the app; a service message
can also go by email. Old notifications are deleted after 180 days (read ones after 90).

## Limits

Sign-in: 10 per 15 minutes for an email from one IP, 50 per IP. Sign-up: 20 per hour per IP (each screen).
Verification / reset emails: 1 per minute and 5 per hour per address (each kind), 20 per hour per IP.
Link checks (also the parent's consent page): 30 per 15 minutes per IP. Parent consent emails: 1 a minute and 5 a day per student. Google sign-in: 30 per 15 minutes per IP. Account editing: see "Edit account". Guest start and discard: 120 per hour per IP.
Counters are in memory (one server).

## Changes for the app (frontend)

- New addresses (above) and the `{ data }` / `{ code }` answers; `Authorization: Bearer` instead of the `token` header.
- Screen 1 keeps the `signupToken`, not the password (`localStorage.signUpData` must not hold it).
- `EmailLogin?token=`: call `signup/verify-email` and go home with the returned session.
- `CreateNewPassword?token=`: only `token` now (no `otp_code`); verify on load, then reset.
- Remember Me: store the refresh token, never the password (remove the `email` / `password` cookies).
- Teacher: shown from `/roles` with `signupEnabled: false`; `roleId` can be left out (Student).
- Google sign-in (see "Sign in with Google"): send the button's `credential` to `POST /auth/google` (was `account_block/accounts` with type `social_account`); show the profile screen on `profile_required` and send it to `POST /signup/google/complete`; handle `GOOGLE_LINK_NEEDS_PASSWORD`. The account is no longer created before the profile, and the Google client ID must not be hard-coded differently from the server's `GOOGLE_CLIENT_ID`.
- Send `notificationsAllowed` (Allow / Block) and `appLanguageId` (the language selector).
- `cityId` is optional; `countryId` and `gradeId` come from the lists (no fixed 138).
- Time: send no seconds; Lesson: call `shown` when an exercise appears (theory and videos are not timed); call `pause` on background / leaving the screen, and the start call only when the student opens the flow again (never on foreground). Handle `409 SESSION_PAUSED` (call start, then retry the same `requestId`) and, in Training Arena, `result: time_up` and `session.remainingSeconds` for the countdown.
- Weekly Challenge (new, see "Weekly Challenge"): list, start once, `ALREADY_ATTEMPTED` / `CHALLENGE_NOT_AVAILABLE`, `result: time_up` / `challenge_ended`, a countdown from `remainingSeconds` that does not stop on pause, the Weekly Shadow progress (two consecutive correct challenges) and its claim. Rails `weekly_challenges/*` routes are replaced.
- Collection (new, see "Collection"): `GET /collection` replaces Rails `shields` and `shadows` (locked items no longer carry their name, text or image), `POST /shields/{id}/claim` replaces `shields/:id/unlock`, `POST /shields/{id}/activate` replaces `shields/:id/activate`.
- Premium (new, see "Premium"): the plan card and the benefits from `GET /me/premium`. Show a limit only for the two arenas: no other feature has one.
- Buying Premium (new, see "Buying Premium"): the plans from `GET /billing/plans` (no price or Stripe id in the app), the button opens `url`. On the page Stripe returns to (`/Subscription?checkout=<id>&result=...`) ask `GET /me/subscription/checkout/{id}` every 3 seconds for about a minute: **never open Premium because of `result`**. Stripe's card form and publishable key leave the app.
- Living with a subscription (new, see that section): one switch "Renewal", shown as `actions` of `GET /me/subscription` says; the goodbye text says that Premium stays until `endsAt`; the card and "Change card" (on `?card=success` call `card/confirm`); the invoices, with the link asked for when tapped. Delete account: handle `PREMIUM_REMAINING`. `payment_problem`: "Premium stays until `payment.premiumUntil`", with "Change card" and "Pay now" (the invoice's page).
- A higher price (new, see "A higher price for subscribers"): when `priceChange` is not null, show `text`, and next to "Accept" the `statement`, word for word; "Do not accept" as visible as "Accept". Send back `id`, `newAmount` and `currency` as shown. Never answer from a link or by itself. `resume` answers `PRICE_ANSWER_NEEDED`: show the question.
- Stats (new, see "Stats"): the Collection tab's average grade from `GET /me/stats/overview`, "Detailed stats" from `GET /me/stats` with `period` and `date` (the arrows use `navigation`). Give `trend` `down` and `same` and the `null` values their own look; the prototype shows only "up".
- Shadow display (new, see "Shadow display"): in the Weekly Challenge show the Shadow of `shadowDisplay` as its `pattern` says (five patterns). Separate from the Shadow reward.
- Banana Rewards (new, see "Banana Rewards"): the Banana icon on the Lesson's result screen when `session.bananaReward` is not null, the accessories (`GET /accessories`), the claim, and in the Profile `PUT /me/avatar/accessory`; draw the avatar from `avatar.base` and `avatar.accessory` of `GET /me` (base avatar and overlay, default blue for now). Do not draw or count bananas in the app.
- Reports, ratings and feedback (new, see that section): Flag on exercises and summaries of every flow with `POST /reports` (load the saved choice with `GET /reports`; the Lesson's Flag no longer uses `POST /contact`), stars and a text on every result screen with `POST /ratings` and `POST /feedback`.
- Sharing (new, see "Sharing"): `POST /shares` for an exercise image or a result, from every flow, replaces Rails `share_records` (XP once per item, retries answered once). Links for "Copy link" and social buttons: `GET` then `POST /share-images` (see "Share images").
- Periodic Arena and Special Arena, 3 attempts (see "Periodic Arena and Special Arena"): the screen from `GET /{arena}/campaigns` `sections` ("Up next" = `liveNotAttempted` + `upcoming`, "My arenas" = `liveAttempted`, "My results" = `closed` and `GET /{arena}/results`); the next attempt is started with `{ "attemptNumber": attempts.next }`; the league from `league`, or `session.league` right after an attempt; `nextSeconds` to warn near the end; the gift claim. `canStart` is now true again after attempt 1. "New questions" is true for Templates only.
- Periodic Arena and Special Arena (new, see "Periodic Arena and Special Arena"): the paywall from `/{arena}/access` (or `402 PAYMENT_REQUIRED`), the campaign list with the countdown to upcoming ones and their sponsors, start (`ALREADY_ATTEMPTED`, `CAMPAIGN_NOT_AVAILABLE`, `NO_QUESTIONS`), the 20 questions from the API (no more external `exeURL` question service, `campaign_type` MAINSTAGE / SPECIALARENA), `result: time_up` / `campaign_ended`, a countdown from `remainingSeconds` that does not stop on pause (the 300-second client timer goes), and the leaderboard. The paywall: Premium is Paid, or Learning (1000 XP); Special Arena also needs 5 Shadows (`SHADOWS_REQUIRED`); both arenas need a complete profile (`PROFILE_REQUIRED`); the leaderboard opens after the end (`LEADERBOARD_NOT_READY`). Sponsors from `GET /sponsors`. Rails `campaigns/*` arena routes are replaced.
- TIP Competitions (new, see "TIP Competitions"): list, detail, one entry as multipart (`file`, `description`), others' entries after sending one (`TIP_ENTRIES_HIDDEN`), results only once `final`, the gift claim. Handle `TIP_COMPETITION_NOT_OPEN` (`errors.reason`) and `ALREADY_SUBMITTED`. Rails `tip_competitions`, `tip_competitions/leaderboards`, `tip_competitions/{id}/leaderboard`, `tip_submissions` and `reward_allocations/{type}/{id}/claim` (for TIP rewards) are replaced (the leaderboard is now `results`, empty until finalized).
- TIP voting and parent consent (new, see "TIP voting" and "Parent consent"): drive the screens from `mode` and `phase` with the `phaseEndsAt` countdown; replace the entry with `PUT .../submission` while `canReplace` (show `uploadsLeft`); vote with `PUT .../votes` (exactly `myVotes.required` entries, changeable until voting ends; `votedByMe` on the entries); show `ranking` (place and votes) in the results; call `reward/open` when the prize chest is opened; for a gift, ask for a parent's email and phone (`PUT /me/parent-consent`) and show `myResult.parentConsent`; the new page `/ParentConsent?token=` calls `parent-consent/view`, then `decide`. Do not show authors' names while voting.
- Monthly titles (new, see "Monthly titles (Achievements)"): the Achievements tab from `GET /me/achievements/monthly` (all 9 titles by `metricKey`, colour when `highlight`; a month / year picker inside `availableRange`; handle `PERIOD_OUT_OF_RANGE`), a title's details from `.../{year}/{month}/{metricKey}`, **Collect** for XP prizes (`POST .../{allocationId}/collect`: the XP is no longer added automatically), the gift claim with the parent's consent, and the popup from `showPopup` (`POST .../popup/seen`). Rails `monthly_rewards`, `monthly_rewards/my_rewards`, `monthly_rewards/history`, `mark_popup_seen` and `reward_allocations/monthly/{id}/claim` are replaced.
- Competition Prizes and Monthly Prizes (new, see "Competition Prizes and Monthly Prizes"): two sections of Achievements from `GET /me/competition-prizes` and `GET /me/monthly-prizes` (waiting prizes first, `summary` for a badge, the first few with **View all** when `hasMore`), one **Claim** for both kinds: XP with no body (`credited.totalXp` for the new total), a physical prize with the delivery details and the parent's consent. Handle `ALREADY_CLAIMED` (refresh) and `not_claimable`. Arena and TIP XP prizes need the claim once DB change 026 is applied, so ship this screen before (or with) 026. The Monthly titles section stays as it is.
- About Us, Terms & Conditions and Contact Us (new, see that section): `GET /pages/about-us` and `GET /pages/terms` with `?languageId=` (the student's language; show a note when `fallback` is true, and render `content` as rich text), `POST /contact` with `name` and `message` (the form's Email shows the account email read-only and is not sent: the answer goes there; handle `DUPLICATE_MESSAGE` and `RATE_LIMITED`). Rails `bx_block_about_us/about_uses` (all languages at once), `terms_and_conditions` and `bx_block_contact_us/contacts` are replaced.
- Streak and daily goal (new, see that section): the flame and "Your streak" screen from `GET /me/streak` (calendar per `month`), the result screen from `goals` in the answer that completes a session, the goals saved with `PATCH /me` `dailyGoal` / `streakGoal`. Rails `bx_block_profile/profiles/goal_progress` is replaced; the streak now grows with completed sessions, not sign-ins.
- Edit account (new, see "Edit account"): the form saves with `PATCH /me` (send the fields; `null` clears), the login email with `POST /me/email-change` and the new page `/ConfirmEmailChange?token=` (verify, then confirm; then sign in again), the password with `POST /me/password` (store the new tokens it returns), Delete account with `POST /me/delete` (password, or Google for Google accounts; handle `SUBSCRIPTION_ACTIVE` and `PRIZE_IN_DELIVERY`). Show `pendingEmailChange` from `GET /me` with a Cancel button. Rails `account_block/accounts` update, `change_email_address`, `change_password`, `destroy` and `bx_block_profile/profiles/update_user_profile` are replaced; the change-password screen must ask for the current password.
- Guest Flow (new, see "Guest Flow"): Explore > `POST /guest/start` with a stored `deviceId` > `POST /guest/aha`, `/answer`, `/hint` (`fallback`: the app's own exercise, then `POST /guest/aha-completed`) > `POST /guest/timer/start` when the landing screen has loaded. Show the countdown from `X-Guest-Remaining-Seconds` / `GET /guest/me`; on `GUEST_WINDOW_ENDED` or `ACCOUNT_REQUIRED` show Create account / Log in. Send `guestToken` with sign-up, login and Google; handle `ACCOUNT_ALREADY_EXISTS` (then `loginExisting: true`). On logout or a failed guest refresh, forget the guest session.
- Puzzle Mix, several lessons: pick lessons with `selectable` (at most `maxLessons`), start with `POST /puzzle-mix/sessions { lessonIds }`, show `session.lessons[]` on the result screen, and take the Shadow state from `session.shadow` (`canClaim`, `blockedReason`, `availableAt`): a lesson gives one once a day now, not once ever. `errors.reason` `lesson` is now `lesson_today`. The one-lesson start route still works.
- Puzzle Mix: several lessons can each have a run in progress (`activeSessionId` per lesson); starting another lesson no longer ends the first.
- `GET /lesson-sessions/current` is new (as Puzzle Mix and Training Arena): the latest Lesson or `null`.
- Lesson: `complete`, `history` and `reveal` are gone: the Lesson completes on its last exercise (that answer's `session` has `grade` and `minutes`), `GET /lesson-sessions/{sid}` lists what was answered, and a memory card is `answer` with `{ "reveal": true }` (was `NOT_GRADABLE` on answer).
- Exercise flows, one shape (see "Exercise flows: one shape"): `session.sessionId` (was `id`); Puzzle Mix and Training Arena `exercises` / `exercise` (were `questions` / `question`), `available` (was `puzzleMixAvailable` / `trainingArenaAvailable`), `exerciseCount` (was `questionCount`), `progress.total` / `remaining` (were `questionCount` / `remainingQuestions`), `409 NOT_CURRENT_EXERCISE` (was `NOT_CURRENT_QUESTION`); Lesson `progress.total` / `answered` / `remaining` / `correct` (were `exercises` / `closed`), `exit` returns the session (was `{ id, status }`), exercises carry `position`, `timeSpentSeconds`, `microLessonId`, `template`.
- Lesson: option keys are opaque strings from `content` (for example `kR4tVb8QmZ2`), not `g1o1`: send them back unchanged and never derive anything from them; Tap and Pair progress is `steps.matchedPairs` (card key pairs).
- `user.activeSessionLoginAt` / `user.priorSessionLoginAt` (formerly `lastSignInAt` / `previousSignInAt`): the current session's sign-in time and the one before it.
- Notifications (new, see "Notifications"): the bell (hidden for guests) and the list with loading, empty, error and "load more"; the button from `action`. Replace "We'll tell you by email when the arena starts" with "You'll see it in Tedix"; explain under the switch that prizes, account and Premium messages always arrive. Prizes of arenas and monthly titles also need `PUT /me/parent-consent` before they are shipped.
