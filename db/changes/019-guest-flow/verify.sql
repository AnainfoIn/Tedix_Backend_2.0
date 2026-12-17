-- 019 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: guest_table t, live_device_index t (unique), due_index t, guest_event_xp 50, guest_event_category 0,
-- api_can_write_guests t.
SELECT to_regclass('public.app_guest_accounts') IS NOT NULL AS guest_table,
       (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('public.index_app_guest_accounts_live_device')) AS live_device_index,
       to_regclass('public.index_app_guest_accounts_due') IS NOT NULL AS due_index,
       (SELECT xp FROM bx_block_educational_gamification_event_points WHERE key = 'guest_aha_completed') AS guest_event_xp,
       (SELECT category_type FROM bx_block_educational_gamification_event_points WHERE key = 'guest_aha_completed') AS guest_event_category,
       has_table_privilege('public.app_guest_accounts', 'INSERT') AND has_table_privilege('public.app_guest_accounts', 'UPDATE')
         AND has_table_privilege('public.app_guest_accounts', 'DELETE') AS api_can_write_guests;
