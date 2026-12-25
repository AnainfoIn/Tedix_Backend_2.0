-- 035 Read-only check after up.sql, as the API's database user. Expected: 2 | 9 | t; then the same numbers as check-before.sql.
--   psql "$DATABASE_URL" -f verify.sql
SELECT (SELECT COUNT(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('billing_price_changes', 'billing_price_answers')) AS tables,
       (SELECT COUNT(*) FROM pg_constraint WHERE contype = 'c' AND conrelid IN ('public.billing_price_changes'::regclass, 'public.billing_price_answers'::regclass)) AS rules,
       (SELECT bool_and(has_table_privilege(t, 'SELECT') AND has_table_privilege(t, 'INSERT') AND has_table_privilege(t, 'UPDATE') AND has_sequence_privilege(t || '_id_seq', 'USAGE'))
          FROM unnest(ARRAY['public.billing_price_changes', 'public.billing_price_answers']) t) AS api_can_use_tables;
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM billing_subscriptions) AS subscriptions, (SELECT COUNT(*) FROM premium_grants) AS grants FROM accounts;
