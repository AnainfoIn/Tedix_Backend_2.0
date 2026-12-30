-- 038 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: new_columns 13, new_tables 4, unique_indexes 3, rows_with_new_values 0 (until the API runs), api_can_write t; then the same rows as check-before.sql showed.
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND (
          (table_name = 'notifications' AND column_name IN ('kind', 'data', 'dedupe_key', 'announcement_id'))
          OR (table_name = 'unified_notifications' AND column_name IN ('message_type', 'created_by_admin_id', 'sending_started_at', 'sent_at', 'withdrawn_at', 'stopped_at',
              'recipients_count', 'last_account_id', 'delivery')))) AS new_columns,
       (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('notification_emails', 'admin_alerts', 'admin_alert_reads', 'notification_settings')) AS new_tables,
       (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indisunique AND c.relnamespace = 'public'::regnamespace
          AND c.relname IN ('index_notifications_once', 'index_notification_emails_once', 'index_admin_alerts_one_open')) AS unique_indexes,
       (SELECT count(*) FROM notifications WHERE kind IS NOT NULL) + (SELECT count(*) FROM unified_notifications WHERE message_type IS NOT NULL) AS rows_with_new_values,
       (SELECT bool_and(has_table_privilege(t, 'SELECT') AND has_table_privilege(t, 'INSERT') AND has_table_privilege(t, 'UPDATE') AND has_table_privilege(t, 'DELETE'))
          FROM unnest(ARRAY['public.notifications', 'public.unified_notifications', 'public.notification_emails', 'public.admin_alerts', 'public.admin_alert_reads', 'public.notification_settings']) t)
         AND has_sequence_privilege('public.notification_emails_id_seq', 'USAGE') AND has_sequence_privilege('public.admin_alerts_id_seq', 'USAGE') AS api_can_write;
SELECT (SELECT count(*) FROM notifications) AS notifications, (SELECT count(*) FROM unified_notifications) AS unified_notifications;
