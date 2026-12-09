-- 011 Read-only check before up.sql (or down.sql). Run it as the API's database user.
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. Before up: change_007_applied, change_008_applied must be t; already_applied f; open_run_duplicates 0.
-- 2. Before down: repeated_exercises_in_runs must be 0 (else down.sql refuses).
-- 3. can_alter_*: ALTER TABLE needs the OWNER. t: run up.sql as this user. f: run it as the owner shown.
SELECT to_regclass('public.lesson_session_items') IS NOT NULL AS change_007_applied,
       to_regclass('public.puzzle_mix_session_items') IS NOT NULL AS change_008_applied,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'puzzle_mix_sessions'
               AND column_name = 'paused_at') AS already_applied;

SELECT (SELECT count(*) FROM (SELECT 1 FROM puzzle_mix_sessions WHERE status = 0 AND flow_version = 2
          GROUP BY account_id, lesson_id HAVING count(*) > 1) d) AS open_run_duplicates,
       (SELECT count(*) FROM (SELECT 1 FROM puzzle_mix_session_items
          GROUP BY puzzle_mix_session_id, exercise_id HAVING count(*) > 1) d) AS repeated_exercises_in_runs,
       (SELECT count(*) FROM puzzle_mix_sessions WHERE status = 0 AND flow_version = 2) AS open_2_0_puzzle_runs,
       (SELECT count(*) FROM lesson_sessions WHERE status = 0) AS open_lesson_sessions;

SELECT current_user AS run_as, t.tablename, t.tableowner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter
FROM pg_tables t
WHERE t.schemaname = 'public'
  AND t.tablename IN ('lesson_sessions', 'puzzle_mix_sessions', 'puzzle_mix_session_items')
ORDER BY t.tablename;

SELECT has_table_privilege('public.lesson_sessions', 'UPDATE') AS api_can_update_lesson_sessions,
       has_table_privilege('public.puzzle_mix_sessions', 'UPDATE') AS api_can_update_puzzle_mix_sessions;
