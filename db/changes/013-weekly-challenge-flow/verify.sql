-- 013 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: the table present, 5 new weekly_challenge_sessions columns, 1 unique constraint (position) + 3 foreign keys
-- on the items, 3 extra indexes (exercise, version, attempt), the two session indexes, every api_* column t, 0 item rows.
SELECT to_regclass('public.weekly_challenge_session_items') IS NOT NULL AS items_present,
       (SELECT tableowner FROM pg_tables WHERE tablename = 'weekly_challenge_session_items') AS items_owner,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'weekly_challenge_sessions'
          AND column_name IN ('flow_version', 'language_id', 'last_activity_at', 'ended_reason', 'paused_at')) AS new_session_columns,
       (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.weekly_challenge_session_items'::regclass AND contype = 'u') AS unique_constraints,
       (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.weekly_challenge_session_items'::regclass AND contype = 'f') AS foreign_keys,
       (SELECT count(*) FROM pg_indexes WHERE tablename = 'weekly_challenge_session_items' AND indexname LIKE 'index_weekly_challenge_session_items_%') AS extra_indexes,
       (SELECT count(*) FROM pg_indexes WHERE tablename = 'weekly_challenge_sessions'
          AND indexname IN ('index_weekly_challenge_sessions_one_per_student', 'index_weekly_challenge_sessions_on_account_status')) AS session_indexes,
       (SELECT count(*) FROM weekly_challenge_session_items) AS item_rows;

SELECT has_table_privilege('public.weekly_challenge_session_items', 'SELECT') AND has_table_privilege('public.weekly_challenge_session_items', 'INSERT')
         AND has_table_privilege('public.weekly_challenge_session_items', 'UPDATE') AS api_can_use_items,
       has_sequence_privilege('public.weekly_challenge_session_items_id_seq', 'USAGE') AS api_can_use_items_sequence,
       has_table_privilege('public.weekly_challenge_sessions', 'UPDATE') AS api_can_update_sessions;
