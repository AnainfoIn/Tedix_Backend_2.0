-- 029 XP history index: a student's XP by date.
-- @kind additive
-- @requires nothing (the XP history is a Rails table)
--
-- index_accounts_event_points_on_account_and_date on (account_id, created_at) of the XP history
-- (bx_block_educational_gamification_accounts_event_points). The table had no index on the student, so reading one student's XP
-- read the XP of everybody. Used by the statistics (GET /me/stats) and by every other per-student read of the history.
--
-- Additive: one index. No row or column changes, and the API works the same without it, only slower.
-- XP cannot be written while the index is built (a few seconds for millions of rows): run it at a quiet time.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of the table (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.index_accounts_event_points_on_account_and_date') IS NOT NULL THEN
    RAISE EXCEPTION 'change 029 is already applied';
  END IF;
END $$;

CREATE INDEX index_accounts_event_points_on_account_and_date ON bx_block_educational_gamification_accounts_event_points (account_id, created_at);
COMMIT;
