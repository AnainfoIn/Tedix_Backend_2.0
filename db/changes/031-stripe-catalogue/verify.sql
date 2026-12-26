-- 031 Read-only check after up.sql, as the API's database user. Expected: t | 4 | t; then the same numbers as check-before.sql.
--   psql "$DATABASE_URL" -f verify.sql
SELECT to_regclass('public.billing_prices') IS NOT NULL AND to_regclass('public.billing_events') IS NOT NULL AS tables,
       (SELECT COUNT(*) FROM pg_constraint WHERE conrelid = 'public.billing_prices'::regclass AND contype = 'c') AS price_rules,
       (SELECT bool_and(has_table_privilege('public.' || t, 'SELECT') AND has_table_privilege('public.' || t, 'INSERT') AND has_table_privilege('public.' || t, 'UPDATE')
          AND has_sequence_privilege('public.' || t || '_id_seq', 'USAGE'))
        FROM unnest(ARRAY['billing_products', 'billing_prices', 'billing_sync_runs', 'billing_events']) t) AS api_can_use_tables;
SELECT (SELECT COUNT(*) FROM bx_block_stripe_integration_plans) AS old_plans,
       (SELECT COUNT(*) FROM bx_block_stripe_integration_subscriptions) AS old_subscriptions;
