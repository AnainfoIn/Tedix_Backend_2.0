-- 012 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: the table present, 5 new arena_sessions columns, 1 unique constraint (position) + 3 foreign keys on
-- arena_session_items, 3 extra indexes (exercise, version, attempt), the one-open-run-per-unit index, every api_* column t, and 0 rows in the new table.
SELECT to_regclass('public.arena_session_items') IS NOT NULL AS items_present,
       (SELECT tableowner FROM pg_tables WHERE tablename = 'arena_session_items') AS items_owner,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'arena_sessions'
          AND column_name IN ('flow_version', 'language_id', 'last_activity_at', 'ended_reason', 'paused_at')) AS new_session_columns,
       (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.arena_session_items'::regclass AND contype = 'u') AS unique_constraints,
       (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.arena_session_items'::regclass AND contype = 'f') AS foreign_keys,
       (SELECT count(*) FROM pg_indexes WHERE tablename = 'arena_session_items' AND indexname LIKE 'index_arena_session_items_%') AS extra_indexes,
       (SELECT count(*) FROM pg_indexes WHERE tablename = 'arena_sessions' AND indexname = 'index_arena_sessions_one_open_training_run') AS one_open_run_index,
       (SELECT count(*) FROM arena_session_items) AS item_rows;

SELECT has_table_privilege('public.arena_session_items', 'SELECT') AND has_table_privilege('public.arena_session_items', 'INSERT')
         AND has_table_privilege('public.arena_session_items', 'UPDATE') AS api_can_use_items,
       has_sequence_privilege('public.arena_session_items_id_seq', 'USAGE') AS api_can_use_items_sequence,
       has_table_privilege('public.arena_sessions', 'UPDATE') AS api_can_update_sessions;
