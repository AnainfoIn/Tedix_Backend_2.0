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
- `user.activeSessionLoginAt` / `user.priorSessionLoginAt` (formerly `lastSignInAt` / `previousSignInAt`): the current session's sign-in time and the one before it.
