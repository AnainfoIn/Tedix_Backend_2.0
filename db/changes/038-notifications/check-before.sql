-- 038 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. One row per existing table that up.sql extends. ready_not_applied_yet, api_can_write and api_can_use_sequence must be t.
--    can_alter_table f: run up.sql as table_owner. api_can_write or api_can_use_sequence f: GRANT them to the API's user.
--    Note the numbers in rows: verify.sql must show the same numbers.
SELECT t.tablename,
       NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = t.tablename AND c.column_name IN ('kind', 'message_type')) AS ready_not_applied_yet,
       t.tableowner AS table_owner, current_user AS run_as,
       pg_has_role(current_user, t.tableowner, 'USAGE') AS can_alter_table,
       has_table_privilege(format('public.%I', t.tablename), 'SELECT') AND has_table_privilege(format('public.%I', t.tablename), 'INSERT')
         AND has_table_privilege(format('public.%I', t.tablename), 'UPDATE') AND has_table_privilege(format('public.%I', t.tablename), 'DELETE') AS api_can_write,
       has_sequence_privilege(pg_get_serial_sequence(format('public.%I', t.tablename), 'id'), 'USAGE') AS api_can_use_sequence,
       CASE t.tablename WHEN 'notifications' THEN (SELECT count(*) FROM notifications) ELSE (SELECT count(*) FROM unified_notifications) END AS rows
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename IN ('notifications', 'unified_notifications') ORDER BY t.tablename;

-- 2. Both must be t.
SELECT to_regclass('public.notification_emails') IS NULL AND to_regclass('public.admin_alerts') IS NULL AND to_regclass('public.admin_alert_reads') IS NULL
         AND to_regclass('public.notification_settings') IS NULL AS new_tables_not_there_yet,
       has_schema_privilege('public', 'CREATE') AS can_create;

-- 3. For information: messages saved in the old Admin page. up.sql does not change them, and the API never sends them.
SELECT COALESCE(status, 'none') AS status, COALESCE(schedule_type, 'none') AS schedule, count(*) FROM unified_notifications GROUP BY 1, 2 ORDER BY 1, 2;
