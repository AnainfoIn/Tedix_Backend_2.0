-- 020 Weekly Challenge: one challenge per grade and week, in the database too.
-- @requires nothing (weekly_challenges is a Rails table)
--
-- index_weekly_challenges_one_per_grade_week: unique (category_id, week_start_date). The 2.0 admin API already refuses a second
-- challenge for a grade whose week is taken (draft, scheduled, live or closed: a closed one keeps its week) and always saves
-- weeks as Monday 00:00 to Sunday 23:59:59; this index also stops two admins saving the same grade and week at the same moment.
-- Rows without a grade (category_id NULL) are not limited.
--
-- Additive: one index. No row or column changes. Refused (nothing changed) if two challenges already share a grade and week
-- start: check-before.sql lists them.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of weekly_challenges (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE weekly_challenges IN SHARE MODE;

DO $$
BEGIN
  IF to_regclass('public.index_weekly_challenges_one_per_grade_week') IS NOT NULL THEN
    RAISE EXCEPTION 'change 020 is already applied';
  END IF;
  IF EXISTS (SELECT 1 FROM weekly_challenges WHERE category_id IS NOT NULL GROUP BY category_id, week_start_date HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'two weekly challenges share a grade and week start: see check-before.sql, fix them by hand, then run up.sql again';
  END IF;
END $$;

CREATE UNIQUE INDEX index_weekly_challenges_one_per_grade_week ON weekly_challenges (category_id, week_start_date);
COMMIT;
