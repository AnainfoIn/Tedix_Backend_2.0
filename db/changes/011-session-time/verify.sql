-- 011 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: new_columns 2, exercise_unique_rule_gone t, exercise_index 1, one_open_run_index 1.
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND (
          (table_name = 'lesson_sessions' AND column_name = 'paused_at') OR
          (table_name = 'puzzle_mix_sessions' AND column_name = 'paused_at'))) AS new_columns,
       NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'puzzle_mix_session_items_exercise') AS exercise_unique_rule_gone,
       (SELECT count(*) FROM pg_indexes WHERE indexname = 'index_puzzle_mix_session_items_on_exercise') AS exercise_index,
       (SELECT count(*) FROM pg_indexes WHERE indexname = 'index_puzzle_mix_sessions_one_open_run') AS one_open_run_index;
