-- 034 Read-only check after up.sql, as the API's database user. Expected: t | 3 | t; then the same numbers as check-before.sql.
--   psql "$DATABASE_URL" -f verify.sql
SELECT to_regclass('public.billing_disputes') IS NOT NULL AS disputes_table,
       (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'billing_subscriptions'
          AND column_name IN ('renewal_off_requested_at', 'renewal_off_requested_by', 'renewal_off_reason')) AS new_columns,
       has_table_privilege('public.billing_disputes', 'SELECT') AND has_table_privilege('public.billing_disputes', 'INSERT') AND has_table_privilege('public.billing_disputes', 'UPDATE')
         AND has_sequence_privilege('public.billing_disputes_id_seq', 'USAGE') AS api_can_use_disputes;
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM billing_subscriptions) AS subscriptions, (SELECT COUNT(*) FROM premium_grants) AS grants FROM accounts;
