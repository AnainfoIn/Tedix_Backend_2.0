-- 020 Undo: drops the unique index. The 2.0 admin API still refuses a second challenge per grade and week (in the app only).
-- Run it as the owner of weekly_challenges.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP INDEX index_weekly_challenges_one_per_grade_week;
COMMIT;
