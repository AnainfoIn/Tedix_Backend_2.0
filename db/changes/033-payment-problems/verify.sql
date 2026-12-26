-- 033 Read-only check after up.sql, as the API's database user. Expected: 6 | 7 | t; then the same numbers as check-before.sql.
--   psql "$DATABASE_URL" -f verify.sql
SELECT (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'billing_subscriptions'
          AND column_name IN ('access_phase', 'paid_until', 'grace_started_at', 'grace_until', 'grace_email_at', 'grace_ended_email_at')) AS new_columns,
       (SELECT grace_days FROM billing_settings) AS grace_days,
       has_table_privilege('public.billing_settings', 'SELECT') AND has_table_privilege('public.billing_settings', 'UPDATE') AS api_can_use_settings;
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM billing_subscriptions) AS subscriptions, (SELECT COUNT(*) FROM premium_grants) AS grants FROM accounts;
