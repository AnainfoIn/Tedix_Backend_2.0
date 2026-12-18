-- 020 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t.
-- 2. can_create_index: CREATE INDEX needs the OWNER of weekly_challenges. t: run up.sql as this user. f: run it as the owner shown.
-- 3. duplicate_grade_weeks must be 0. Otherwise the second query lists them: up.sql refuses to run until each grade and
--    week start has one challenge (rename / move or delete the extra ones by hand first; nothing is changed automatically).
SELECT to_regclass('public.index_weekly_challenges_one_per_grade_week') IS NULL AS ready_not_applied_yet,
       current_user AS run_as, t.tableowner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_create_index,
       (SELECT count(*) FROM (SELECT 1 FROM weekly_challenges WHERE category_id IS NOT NULL
                              GROUP BY category_id, week_start_date HAVING count(*) > 1) d) AS duplicate_grade_weeks
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename = 'weekly_challenges';

SELECT category_id, week_start_date, array_agg(id ORDER BY id) AS challenge_ids, array_agg(status ORDER BY id) AS statuses
FROM weekly_challenges WHERE category_id IS NOT NULL
GROUP BY category_id, week_start_date HAVING count(*) > 1
ORDER BY week_start_date, category_id;
