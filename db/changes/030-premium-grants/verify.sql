-- 030 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: tables t | rules 5 | append_only 2 | api_can_use_tables t
SELECT to_regclass('public.premium_grants') IS NOT NULL AND to_regclass('public.billing_audit_log') IS NOT NULL AS tables,
       (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('index_premium_grants_on_account', 'index_premium_grants_source_once',
          'index_premium_grants_one_legacy', 'index_billing_audit_log_on_account', 'index_billing_audit_log_on_target')) AS rules,
       (SELECT COUNT(*) FROM pg_trigger WHERE tgrelid = 'public.billing_audit_log'::regclass AND NOT tgisinternal) AS append_only,
       (SELECT bool_and(has_table_privilege('public.premium_grants', p)) FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) p)
         AND (SELECT bool_and(has_table_privilege('public.billing_audit_log', p)) FROM unnest(ARRAY['SELECT', 'INSERT']) p)
         AND has_sequence_privilege('public.premium_grants_id_seq', 'USAGE')
         AND has_sequence_privilege('public.billing_audit_log_id_seq', 'USAGE') AS api_can_use_tables;
-- Paid Premium: the same numbers as check-before.sql.
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium FROM accounts;
