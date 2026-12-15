-- 015 Account editing: login email change links (app API /api/v1/me/email-change).
-- @kind additive
-- @requires 006 (app_auth_tokens)
--
-- app_auth_tokens (a 2.0 table; Rails, ActiveAdmin and the current app do not use it):
--   new_email          the address a pending email change moves the account to (only for purpose 'email_change')
--   purpose            'email_change' is allowed besides 'refresh', 'email_verification' and 'password_reset'
-- An email change link is like the other one-time links: only a SHA-256 hash is stored, 24 hours, single use, only the
-- newest one works, cancelled by the student, and it dies when the password changes. Confirming it ends every session.
-- No Rails table is changed. Deleting an account (2.0 anonymises it and sets the Rails status "deleted") needs no change.
-- A new nullable column and two CHECK constraints only: no existing row is changed or deleted.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of app_auth_tokens (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.app_auth_tokens') IS NULL THEN
    RAISE EXCEPTION 'app_auth_tokens is missing: apply change 006 first';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_auth_tokens' AND column_name = 'new_email') THEN
    RAISE EXCEPTION 'app_auth_tokens.new_email already exists: change 015 was already applied';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.app_auth_tokens'::regclass AND conname = 'app_auth_tokens_purpose_check') THEN
    RAISE EXCEPTION 'constraint app_auth_tokens_purpose_check not found: app_auth_tokens is not as change 006 created it';
  END IF;
END $$;

ALTER TABLE app_auth_tokens ADD COLUMN new_email varchar(60);

ALTER TABLE app_auth_tokens DROP CONSTRAINT app_auth_tokens_purpose_check;
ALTER TABLE app_auth_tokens ADD CONSTRAINT app_auth_tokens_purpose_check
  CHECK (purpose IN ('refresh', 'email_verification', 'password_reset', 'email_change'));
ALTER TABLE app_auth_tokens ADD CONSTRAINT app_auth_tokens_email_change_check
  CHECK (purpose <> 'email_change' OR new_email IS NOT NULL);

COMMENT ON COLUMN app_auth_tokens.new_email IS 'Email change links: the new login email (db/changes/015)';
COMMENT ON TABLE app_auth_tokens IS 'Tedix 2.0 app API: hashed refresh, email verification, password reset and email change tokens (db/changes/006, 015)';

COMMIT;
