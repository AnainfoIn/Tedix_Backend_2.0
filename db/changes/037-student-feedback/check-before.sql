-- 037 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. One row per table. ready_not_applied_yet, can_alter_table, api_can_write and api_can_use_sequence must be t.
--    can_alter_table f: run up.sql as table_owner. api_can_write or api_can_use_sequence f: GRANT them to the API's user.
--    Note the numbers in rows: verify.sql must show the same numbers.
SELECT t.tablename,
       NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = t.tablename AND c.column_name = 'flow') AS ready_not_applied_yet,
       t.tableowner AS table_owner, current_user AS run_as,
       pg_has_role(current_user, t.tableowner, 'USAGE') AS can_alter_table,
       has_table_privilege(format('public.%I', t.tablename), 'SELECT') AND has_table_privilege(format('public.%I', t.tablename), 'INSERT')
         AND has_table_privilege(format('public.%I', t.tablename), 'UPDATE') AND has_table_privilege(format('public.%I', t.tablename), 'DELETE') AS api_can_write,
       has_sequence_privilege(pg_get_serial_sequence(format('public.%I', t.tablename), 'id'), 'USAGE') AS api_can_use_sequence,
       CASE t.tablename WHEN 'ratings' THEN (SELECT count(*) FROM ratings)
                        WHEN 'feedback_records' THEN (SELECT count(*) FROM feedback_records)
                        ELSE (SELECT count(*) FROM bx_block_request_management_report_problems) END AS rows
FROM pg_tables t
WHERE t.schemaname = 'public' AND t.tablename IN ('bx_block_request_management_report_problems', 'ratings', 'feedback_records') ORDER BY t.tablename;

-- 2. The XP events already there (Rails: 10 XP, category 2). up.sql adds only the missing ones and changes none.
SELECT key, xp, category_type FROM bx_block_educational_gamification_event_points WHERE key IN ('rate', 'feedback', 'report_a_problem') ORDER BY key;
