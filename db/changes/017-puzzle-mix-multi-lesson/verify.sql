-- 017 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: table_present t, new_columns 2, one_shadow_a_day_index 1, open_run_index_by_selection t,
-- runs_without_lessons 0 (runs made by the old code after up.sql are counted here: the new code handles them), every api_* t.
SELECT to_regclass('public.puzzle_mix_session_lessons') IS NOT NULL AS table_present,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND (
          (table_name = 'puzzle_mix_session_items' AND column_name = 'lesson_id') OR
          (table_name = 'puzzle_mix_sessions' AND column_name = 'lesson_set'))) AS new_columns,
       (SELECT count(*) FROM pg_indexes WHERE indexname = 'index_puzzle_mix_session_lessons_one_shadow_a_day') AS one_shadow_a_day_index,
       (SELECT indexdef LIKE '%lesson_set%' FROM pg_indexes WHERE indexname = 'index_puzzle_mix_sessions_one_open_run') AS open_run_index_by_selection,
       (SELECT count(*) FROM puzzle_mix_sessions s WHERE NOT EXISTS
          (SELECT 1 FROM puzzle_mix_session_lessons l WHERE l.puzzle_mix_session_id = s.id)) AS runs_without_lessons;

SELECT has_table_privilege('public.puzzle_mix_session_lessons', 'SELECT') AND has_table_privilege('public.puzzle_mix_session_lessons', 'INSERT')
         AND has_table_privilege('public.puzzle_mix_session_lessons', 'UPDATE') AS api_can_use_lessons,
       has_sequence_privilege('public.puzzle_mix_session_lessons_id_seq', 'USAGE') AS api_can_use_lessons_sequence,
       has_table_privilege('public.puzzle_mix_sessions', 'UPDATE') AS api_can_update_sessions;
