-- 032 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. The first two must be t. can_reference and can_create must be t to run up.sql as this user; otherwise run it as table_owner.
SELECT to_regclass('public.premium_grants') IS NOT NULL AND to_regclass('public.billing_prices') IS NOT NULL AS has_030_and_031,
       to_regclass('public.billing_subscriptions') IS NULL AND to_regclass('public.billing_checkouts') IS NULL AS ready_not_applied_yet,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'accounts') AS table_owner,
       has_table_privilege('public.accounts', 'REFERENCES') AS can_reference,
       has_schema_privilege('public', 'CREATE') AS can_create,
       current_user AS run_as;
-- 2. Paid Premium and old subscriptions today. up.sql changes none of them: verify.sql must show the same numbers.
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM bx_block_stripe_integration_subscriptions) AS old_subscriptions FROM accounts;
