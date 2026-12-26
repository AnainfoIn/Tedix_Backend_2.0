-- 032 Read-only check after up.sql, as the API's database user. Expected: 5 | t; then the same numbers as check-before.sql.
--   psql "$DATABASE_URL" -f verify.sql
SELECT COUNT(to_regclass('public.' || t)) AS tables,
       COALESCE(bool_and(has_table_privilege(to_regclass('public.' || t), 'SELECT') AND has_table_privilege(to_regclass('public.' || t), 'INSERT') AND has_table_privilege(to_regclass('public.' || t), 'UPDATE')
         AND (t = 'billing_checkouts' OR has_sequence_privilege(to_regclass('public.' || t || '_id_seq'), 'USAGE'))), false) AS api_can_use_tables
FROM unnest(ARRAY['billing_customers', 'billing_checkouts', 'billing_subscriptions', 'billing_invoices', 'billing_test_accounts']) t;
SELECT COUNT(*) AS accounts, COUNT(*) FILTER (WHERE payment_premium) AS paid_premium, (SELECT COUNT(*) FROM bx_block_stripe_integration_subscriptions) AS old_subscriptions FROM accounts;
