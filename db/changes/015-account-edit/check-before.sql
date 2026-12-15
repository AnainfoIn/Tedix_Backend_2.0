-- 015 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. change_006_applied, ready_no_new_email_yet and purpose_check_found must be t.
-- 2. can_alter_tokens: ALTER TABLE needs the OWNER of app_auth_tokens. t: run up.sql as this user. f: run it as the owner shown.
-- 3. The api_can_* columns: what account editing writes. Every one must be t.
SELECT to_regclass('public.app_auth_tokens') IS NOT NULL AS change_006_applied,
       NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_auth_tokens' AND column_name = 'new_email') AS ready_no_new_email_yet,
       EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.app_auth_tokens') AND conname = 'app_auth_tokens_purpose_check') AS purpose_check_found;

SELECT current_user AS run_as,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'app_auth_tokens') AS tokens_owner,
       (pg_has_role(current_user, (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'app_auth_tokens'), 'MEMBER')
          OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_tokens;

SELECT has_table_privilege('public.app_auth_tokens', 'INSERT') AND has_table_privilege('public.app_auth_tokens', 'UPDATE')
         AND has_table_privilege('public.app_auth_tokens', 'DELETE') AS api_can_write_tokens,
       has_table_privilege('public.accounts', 'UPDATE') AS api_can_update_accounts,
       has_table_privilege('public.bx_block_profile_profiles', 'UPDATE') AS api_can_update_profiles,
       has_table_privilege('public.social_identities', 'DELETE') AS api_can_delete_social_identities,
       has_table_privilege('public.bx_block_stripe_integration_payment_cards', 'DELETE') AS api_can_delete_payment_cards,
       has_table_privilege('public.delivery_addresses', 'UPDATE') AND has_table_privilege('public.contacts', 'UPDATE')
         AND has_table_privilege('public.gift_claims', 'UPDATE') AND has_table_privilege('public.monthly_reward_allocations', 'UPDATE')
         AND has_table_privilege('public.campaign_reward_allocations', 'UPDATE') AND has_table_privilege('public.campaign_prize_allocations', 'UPDATE')
         AND has_table_privilege('public.tip_competition_reward_allocations', 'UPDATE') AS api_can_clear_prize_addresses;

-- The tokens by purpose (nothing changes them).
SELECT purpose, count(*) FROM app_auth_tokens GROUP BY purpose ORDER BY purpose;
