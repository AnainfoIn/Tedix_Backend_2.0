-- 006 Undo: drops app_auth_tokens. Everyone signed in through the 2.0 app API must sign in again,
-- and unused verification and password reset links stop working.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE app_auth_tokens;
COMMIT;
