-- 036 Read-only check after up.sql, as the API's database user. Expected: t | t | t | t; then the same numbers as part 4 of check-before.sql.
--   psql "$DATABASE_URL" -f verify.sql
SELECT to_regclass('public.billing_test_accounts') IS NULL AS list_removed,
       NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.billing_prices'::regclass AND attname = 'audience' AND NOT attisdropped) AS audience_removed,
       (SELECT array_agg(conname::text ORDER BY conname) FROM pg_constraint WHERE conrelid = 'public.billing_prices'::regclass AND contype = 'c') = ARRAY['billing_prices_sellable', 'billing_prices_status'] AS rules,
       has_table_privilege('public.billing_prices', 'SELECT') AND has_table_privilege('public.billing_prices', 'UPDATE') AS api_can_use_table;
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM billing_subscriptions) AS subscriptions, (SELECT COUNT(*) FROM premium_grants) AS grants,
       (SELECT COUNT(*) FROM billing_prices) AS prices, (SELECT COUNT(*) FROM billing_prices WHERE status = 'published') AS on_sale FROM accounts;
