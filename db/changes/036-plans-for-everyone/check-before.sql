-- 036 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. The first two must be t. Without can_change, run up.sql as table_owner.
SELECT to_regclass('public.billing_checkouts') IS NOT NULL AS has_032,
       to_regclass('public.billing_test_accounts') IS NOT NULL AS ready_not_applied_yet,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'billing_prices') AS table_owner,
       pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = to_regclass('public.billing_prices')), 'USAGE')
         AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = to_regclass('public.billing_test_accounts')), 'USAGE') AS can_change,
       current_user AS run_as;
-- 2. Prices on sale for test accounts only: after up.sql every student sees them. No row: nothing changes for students.
SELECT b.name, p.stripe_id, p.unit_amount AS cents, p.currency, p.recurring_interval AS period, p.livemode
FROM billing_prices p JOIN billing_products b ON b.id = p.product_id WHERE p.status = 'published' AND p.audience = 'test_accounts' ORDER BY p.id;
-- 3. The rows of the list that is removed (their history stays in billing_audit_log).
SELECT COUNT(*) AS list_rows, COUNT(*) FILTER (WHERE removed_at IS NULL) AS on_the_list FROM billing_test_accounts;
-- 4. up.sql changes none of these: verify.sql must show the same numbers.
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM billing_subscriptions) AS subscriptions, (SELECT COUNT(*) FROM premium_grants) AS grants,
       (SELECT COUNT(*) FROM billing_prices) AS prices, (SELECT COUNT(*) FROM billing_prices WHERE status = 'published') AS on_sale FROM accounts;
