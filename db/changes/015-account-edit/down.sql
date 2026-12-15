-- 015 Undo: removes email change links. Pending email changes are lost (the students keep their current email and ask
-- again once 015 is back); sessions, verification and password reset links are not touched.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM app_auth_tokens WHERE purpose = 'email_change';
ALTER TABLE app_auth_tokens DROP CONSTRAINT app_auth_tokens_email_change_check;
ALTER TABLE app_auth_tokens DROP CONSTRAINT app_auth_tokens_purpose_check;
ALTER TABLE app_auth_tokens ADD CONSTRAINT app_auth_tokens_purpose_check
  CHECK (purpose IN ('refresh', 'email_verification', 'password_reset'));
ALTER TABLE app_auth_tokens DROP COLUMN new_email;
COMMENT ON TABLE app_auth_tokens IS 'Tedix 2.0 app API: hashed refresh, email verification and password reset tokens (db/changes/006)';
COMMIT;
