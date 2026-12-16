-- 017 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet, change_008_applied, change_011_applied and knows_romania_time must be t.
-- 2. can_alter_tables: ALTER TABLE needs the OWNER of puzzle_mix_sessions and puzzle_mix_session_items.
--    t: run up.sql as this user.  f: run up.sql as the owner shown (or a superuser), then give the API user access
--    to the new table (docs/DB_CHANGES.md, 017).
-- 3. rows_to_add: one row per existing run. same_first_lesson_open: 0 before up.sql; down.sql needs it to be 0.
SELECT to_regclass('public.puzzle_mix_session_lessons') IS NULL AS ready_not_applied_yet,
       to_regclass('public.puzzle_mix_session_items') IS NOT NULL AS change_008_applied,
       to_regclass('public.index_puzzle_mix_sessions_one_open_run') IS NOT NULL AS change_011_applied,
       EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = 'Europe/Bucharest') AS knows_romania_time;

SELECT current_user AS run_as, t.tablename, t.tableowner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_tables
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename IN ('puzzle_mix_sessions', 'puzzle_mix_session_items') ORDER BY t.tablename;

SELECT count(*) AS rows_to_add, count(*) FILTER (WHERE shadow_unlocked) AS with_a_shadow,
       (SELECT count(*) FROM (SELECT 1 FROM puzzle_mix_sessions WHERE status = 0 AND flow_version = 2
                              GROUP BY account_id, lesson_id HAVING count(*) > 1) x) AS same_first_lesson_open
FROM puzzle_mix_sessions;
