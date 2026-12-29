# Tedix Backend 2.0

Node.js rewrite of the Tedix Rails backend, migrated module by module (see [docs/MIGRATION_PLAN.md](docs/MIGRATION_PLAN.md)).

- `apps/api`: NestJS + Prisma API. Shares the Postgres database with the Rails app during the migration.
- `apps/admin`: React admin panel (react-admin), served by the API at `/admin`.

## Run locally

```bash
nvm use                       # Node 22
npm install
cp apps/api/.env.example apps/api/.env   # set DATABASE_URL to a copy of the Tedix database
npm run dev:api               # API on http://localhost:4000
npm run dev:admin             # admin panel on http://localhost:5173/admin/
```

Create or reset an admin user (works for Rails ActiveAdmin too):

```bash
npm run admin:create -- you@example.com 'Password1'
```

Existing ActiveAdmin users can sign in with their current password and 2FA codes.

## Run everything with Docker (database included)

The repo includes a Postgres 16 database and the API in `docker-compose.yml`.

```bash
cp .env.example .env          # set DB_PASSWORD, DB_PORT, API_PORT, ADMIN_JWT_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD
docker compose up -d --build
```

- Database: `localhost:<DB_PORT>` (default 5432), user/password/name from `.env`. Connect with psql, DBeaver, TablePlus...
- Admin panel: `http://localhost:<API_PORT>/admin/` (default 4000), sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
- A fresh database gets the admin tables and the Admin/Teacher/Student roles from `db/init/` (runs only the first time; `docker compose down -v` wipes the data).
- The database port only listens on this machine by default. Set `DB_BIND=0.0.0.0` to open it to other machines, with a strong password and a firewall.

To load the real Rails data into this database (deletes the local data first):

```bash
SOURCE_DATABASE_URL=postgresql://user:pass@host:5432/tedix_backend ./scripts/clone-rails-db.sh
```

Docker needs a VPS or your own machine. Hostinger shared/cloud web hosting cannot run Docker or Postgres; there the app runs as a Node.js site with an external `DATABASE_URL`.

## Build and run in production

```bash
npm install
npm run build     # Prisma client, API, admin panel
npm start         # node apps/api/dist/main.js, serves /admin and /admin/api
```

Environment variables are listed in `apps/api/.env.example`. `DATABASE_URL` and `ADMIN_JWT_SECRET` are required.

### Contents (Countries to Lessons)

The admin's Contents section uses the Rails tables (`account_block_countries`, `categories`, `sub_categories`,
`bx_block_profile_courses`, `_mains`, `_units`, `_lessons`) and Active Storage for icons and materials.

- A database without the Rails data can get empty tables with `psql "$DATABASE_URL" -f db/content-schema.sql`
  (it only creates what is missing). Until then the Contents pages answer "not ready".
- Files go to an S3-compatible bucket, as Rails Active Storage blobs with the same keys, so files copied from the
  Rails bucket (Hetzner `tedix-prod`) keep working. Set `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_ACCESS_KEY`,
  `STORAGE_BUCKET`, `STORAGE_ENDPOINT`, `STORAGE_REGION` and optionally `STORAGE_FORCE_PATH_STYLE` (default `true`);
  the `S3_*` names work too. Dev uses Garage: endpoint `https://storage.anainfo.ai`, bucket `tedix-dev`, region
  `us-east-1`. Without them, pages work but files can't be shown or uploaded. `GET /healthcheck/storage` answers
  `{"storage":"ok"}` when the bucket answers with the keys (`not_configured` / `unreachable` otherwise).

## Dashboard (content counts)

Admin menu **Dashboard** (`#/dashboard`, also the home page): lessons, micro lessons, exercises, and exercises split
into generated (`questionbank_type = 'template'`) and regular; counts of every curriculum level; exercises by type;
video/text micro lessons, Aha exercises, exercises to check and templates linked to quizzes; per grade (chart) and per
grade and subject (table). Follows the country in the top bar. API: `GET /admin/api/dashboard/content?countryId=`.

## API docs (Swagger)

The API serves Swagger UI with every route at **`/docs`** (for example `http://localhost:4000/docs`).
The OpenAPI spec is at `/docs-json` and `/docs-yaml`, for Postman or code generators.

- Admin routes need a token: run `POST /admin/api/auth/login` (and `verify-otp` when 2FA is on), press
  **Authorize** and paste the returned token.
- Routes are found automatically, so new controllers show up without extra work. Route summaries come from the
  `/** ... */` comment above each handler (needs `nest build` / `nest start`); record and contents routes describe
  their fields from the same definitions the admin panel uses.
- Set `SWAGGER_ENABLED=false` to turn the docs off (for example in production).

## generateQuestion (exercises from examples) and its MCP server

Give example exercises like `2+3=5`; they become templates (`{{a}} + {{b}} = {{c}}`) saved as exercises
in the existing template format, served with new numbers each time; one template can feed many
quizzes through `question_template_links` (DB change 005). Setup and API: [docs/GENERATE_QUESTION.md](docs/GENERATE_QUESTION.md).

```bash
TEDIX_API_URL=http://localhost:4000 TEDIX_ADMIN_EMAIL=you@example.com TEDIX_ADMIN_PASSWORD='...' npm run mcp
```

## Tests

```bash
npm test                                         # unit tests
TEST_DATABASE_URL=postgresql://... npm run test:e2e   # API tests on a throwaway Postgres database (tables are recreated)
```

### Playwright API tests

Calls to the built server over HTTP, by feature: access, sign-up, login, sessions, password reset, guest, home, lesson,
Puzzle Mix, arenas, account, parent consent, contact, subscription and admin (`apps/api/playwright/tests`). They need
an empty Postgres database whose name contains `test`: **everything in it is deleted** at each run.

```bash
export TEST_DATABASE_URL=postgresql://postgres@localhost:5432/tedix_test
npm run test:playwright                          # everything
npm run test:playwright -- --grep @lesson        # one feature
npm run test:playwright -- --grep LESSON-03      # one case
```

Reports, in `apps/api/reports/playwright`: `features.md` (passed / failed by feature), `html` (every case; open it with
`npx playwright show-report reports/playwright/html` in `apps/api`), `junit.xml` and `results.json`. A new test's name starts with its feature
and number, like `LESSON-07`, so the report can group it. No payment, email or file leaves the machine.

## Safety rules while Rails is live

- Never run `prisma migrate` or `prisma db push` against the shared database. Rails owns the schema until cutover.
- Add Prisma models only for tables of approved modules.
- Keep app API responses identical to Rails so the mobile app needs no changes.
