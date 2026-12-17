-- 019 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet, change_006_applied and no_guest_event_yet must be t.
-- 2. can_create_table: CREATE TABLE needs that right on the schema. t: run up.sql as this user.
-- 3. The api_can_* columns: what the guest flow writes (accounts, profiles, the cleanup's deletes). Every one must be t.
SELECT to_regclass('public.app_guest_accounts') IS NULL AS ready_not_applied_yet,
       to_regclass('public.app_auth_tokens') IS NOT NULL AS change_006_applied,
       NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points WHERE LOWER(key) = 'guest_aha_completed') AS no_guest_event_yet,
       has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_table,
       current_user AS run_as;

SELECT has_table_privilege('public.accounts', 'INSERT') AND has_table_privilege('public.accounts', 'DELETE') AS api_can_create_and_delete_accounts,
       has_table_privilege('public.bx_block_profile_profiles', 'INSERT') AND has_table_privilege('public.bx_block_profile_profiles', 'DELETE') AS api_can_write_profiles,
       has_table_privilege('public.bx_block_educational_gamification_event_points', 'INSERT') AS can_add_event_point,
       has_table_privilege('public.bx_block_educational_gamification_accounts_event_points', 'DELETE') AS api_can_delete_guest_xp,
       has_sequence_privilege(pg_get_serial_sequence('public.accounts', 'id'), 'USAGE')
         AND has_sequence_privilege(pg_get_serial_sequence('public.bx_block_profile_profiles', 'id'), 'USAGE') AS api_can_use_sequences;

-- Accounts that look like guests already (should be 0: the guest email domain is reserved).
SELECT count(*) AS accounts_with_guest_email FROM accounts WHERE email LIKE '%@guest.invalid';
