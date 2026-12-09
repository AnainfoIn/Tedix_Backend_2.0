-- 010 Weekly challenge exercises: the exercises an admin picked for a weekly challenge
-- (Lessons > micro lesson > Exercises > tick exercises > Export to weekly challenge).
-- @kind additive
-- @requires 001 (exercises)
--
-- weekly_challenges.exercise_ids: ids of the picked exercises (table exercises), in order.
-- One nullable-free column with an empty default: existing rows get '{}' and keep working;
-- Rails does not read the column.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of weekly_challenges. Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE weekly_challenges ADD COLUMN IF NOT EXISTS exercise_ids bigint[] NOT NULL DEFAULT '{}';

COMMIT;
