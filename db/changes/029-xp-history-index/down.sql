-- 029 Undo: drops the index. Nothing else changes; reading a student's XP history is slower again.
-- Run it as the owner of the table.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP INDEX index_accounts_event_points_on_account_and_date;
COMMIT;
