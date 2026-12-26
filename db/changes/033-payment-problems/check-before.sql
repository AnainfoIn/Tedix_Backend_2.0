-- 033 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. The first two must be t. owns_table must be t to run up.sql as this user; otherwise run it as table_owner.
SELECT to_regclass('public.billing_subscriptions') IS NOT NULL AS has_032,
       to_regclass('public.billing_settings') IS NULL AS ready_not_applied_yet,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'billing_subscriptions') AS table_owner,
       (SELECT pg_has_role(current_user, tableowner, 'USAGE') FROM pg_tables WHERE schemaname = 'public' AND tablename = 'billing_subscriptions') AS owns_table,
       has_schema_privilege('public', 'CREATE') AS can_create,
       current_user AS run_as;
-- 2. up.sql changes none of these: verify.sql must show the same numbers.
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM billing_subscriptions) AS subscriptions, (SELECT COUNT(*) FROM premium_grants) AS grants FROM accounts;
