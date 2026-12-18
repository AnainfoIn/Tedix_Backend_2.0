-- 019 Guest Flow: a student can try the app without an account for 3 minutes (app API /api/v1/guest).
-- @kind additive
-- @requires 006 (app_auth_tokens)
--
-- app_guest_accounts (a 2.0 table; Rails, ActiveAdmin and the current app do not use it): one row per guest account.
--   A guest is a normal accounts row (Rails type EmailAccount, not activated, email guest-<uuid>@guest.invalid, no
--   leaderboard row) with this row beside it. Registering turns the SAME account into a real one (converted_at); a guest
--   that is not registered in time is deleted by the API's cleanup (delete_after). Columns:
--   device_id_hash         SHA-256 of the app's device id: one live guest per device. Cleared when the guest registers.
--   window_started_at,
--   window_ends_at         the 3 minutes, on the server clock (set once)
--   delete_after           the deadline: created + 30 min, then the 3-minute end + 20 min; NULL once registered
--   conversion_started_at  the email sign-up form was sent (waiting for the verification link)
--   converted_at,
--   conversion             registered: 'email' (link opened) or 'google'
--   cleanup_blocked_at,
--   cleanup_note           the cleanup found rows it does not know for this guest: nothing was deleted (see the API log)
-- bx_block_educational_gamification_event_points: one row, key guest_aha_completed (50 XP, category achiever): the static
--   AHA exercise of the guest flow, credited once per account. Rails' onboarding_challenge_completed is not changed.
-- New table and one new event row only: no existing row is changed or deleted. Undo: down.sql.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as a user that can CREATE TABLE in the schema and INSERT into the event points (check-before.sql says).

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.app_auth_tokens') IS NULL THEN
    RAISE EXCEPTION 'app_auth_tokens is missing: apply change 006 first';
  END IF;
  IF to_regclass('public.app_guest_accounts') IS NOT NULL THEN
    RAISE EXCEPTION 'app_guest_accounts already exists: change 019 was already applied';
  END IF;
END $$;

CREATE TABLE app_guest_accounts (
  account_id             bigint       PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  device_id_hash         varchar(64),
  created_ip             varchar(64),
  platform               varchar(32),
  created_at             timestamptz  NOT NULL DEFAULT now(),
  window_seconds         integer      NOT NULL DEFAULT 180 CHECK (window_seconds > 0),
  window_started_at      timestamptz,
  window_ends_at         timestamptz,
  delete_after           timestamptz,
  conversion_started_at  timestamptz,
  converted_at           timestamptz,
  conversion             varchar(16)  CHECK (conversion IN ('email', 'google')),
  cleanup_blocked_at     timestamptz,
  cleanup_note           text,
  CHECK ((window_started_at IS NULL) = (window_ends_at IS NULL)),
  CHECK (converted_at IS NULL OR (conversion IS NOT NULL AND delete_after IS NULL AND device_id_hash IS NULL)),
  CHECK (converted_at IS NOT NULL OR delete_after IS NOT NULL)
);
-- One live guest per device (not registered, sign-up not started, not blocked).
CREATE UNIQUE INDEX index_app_guest_accounts_live_device ON app_guest_accounts (device_id_hash)
  WHERE converted_at IS NULL AND conversion_started_at IS NULL AND cleanup_blocked_at IS NULL;
-- The cleanup: guests past their deadline.
CREATE INDEX index_app_guest_accounts_due ON app_guest_accounts (delete_after)
  WHERE converted_at IS NULL AND cleanup_blocked_at IS NULL;

COMMENT ON TABLE app_guest_accounts IS 'Tedix 2.0 app API: guest accounts (3 minutes without registering), deleted when not registered in time (db/changes/019)';

INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at)
SELECT 0, 'guest_aha_completed', 'AHA exercise solved while exploring as a guest', 50, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')
WHERE NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points WHERE LOWER(key) = 'guest_aha_completed');

COMMIT;
