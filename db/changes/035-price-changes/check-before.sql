-- 035 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. All must be t. Without can_reference, run up.sql as table_owner.
SELECT to_regclass('public.billing_disputes') IS NOT NULL AS has_034,
       to_regclass('public.billing_price_changes') IS NULL AND to_regclass('public.billing_price_answers') IS NULL AS ready_not_applied_yet,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'billing_prices') AS table_owner,
       has_table_privilege('public.billing_prices', 'REFERENCES') AND has_table_privilege('public.billing_subscriptions', 'REFERENCES') AS can_reference,
       has_schema_privilege('public', 'CREATE') AS can_create,
       current_user AS run_as;
-- 2. up.sql changes none of these: verify.sql must show the same numbers.
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM billing_subscriptions) AS subscriptions, (SELECT COUNT(*) FROM premium_grants) AS grants FROM accounts;
