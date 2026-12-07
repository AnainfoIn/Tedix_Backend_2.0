-- 007 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: both tables present, 5 new lesson_sessions columns, 2 unique constraints + 3 foreign keys on
-- lesson_session_items, 2 extra indexes, every api_* column t, and 0 rows in the new tables.
SELECT to_regclass('public.content_versions') IS NOT NULL AS content_versions_present,
       to_regclass('public.lesson_session_items') IS NOT NULL AS lesson_session_items_present,
       (SELECT tableowner FROM pg_tables WHERE tablename = 'content_versions') AS content_versions_owner,
       (SELECT tableowner FROM pg_tables WHERE tablename = 'lesson_session_items') AS items_owner,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'lesson_sessions'
          AND column_name IN ('language_id', 'last_activity_at', 'ended_reason', 'flow_version', 'micro_lesson_versions')) AS new_session_columns;

SELECT conrelid::regclass AS on_table, conname, contype
FROM pg_constraint WHERE conrelid IN ('content_versions'::regclass, 'lesson_session_items'::regclass) AND contype IN ('u', 'f')
ORDER BY 1, 2;

SELECT indexname FROM pg_indexes WHERE tablename = 'lesson_session_items' AND indexname LIKE 'index_%' ORDER BY 1;

SELECT has_table_privilege('content_versions', 'SELECT') AND has_table_privilege('content_versions', 'INSERT') AS api_content_versions,
       has_table_privilege('lesson_session_items', 'SELECT') AND has_table_privilege('lesson_session_items', 'INSERT')
         AND has_table_privilege('lesson_session_items', 'UPDATE') AS api_items,
       has_sequence_privilege('content_versions_id_seq', 'USAGE') AND has_sequence_privilege('lesson_session_items_id_seq', 'USAGE') AS api_sequences,
       (SELECT count(*) FROM content_versions) AS content_versions_rows,
       (SELECT count(*) FROM lesson_session_items) AS items_rows;
