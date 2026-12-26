-- 031 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. Both must be t: 030 is applied, 031 is not. can_create must be t to run up.sql as this user.
SELECT to_regclass('public.billing_audit_log') IS NOT NULL AS has_030,
       to_regclass('public.billing_prices') IS NULL AND to_regclass('public.billing_events') IS NULL AS ready_not_applied_yet,
       has_schema_privilege('public', 'CREATE') AS can_create,
       current_user AS run_as;
-- 2. The old plans and subscriptions. up.sql changes none of them: verify.sql must show the same numbers.
SELECT (SELECT COUNT(*) FROM bx_block_stripe_integration_plans) AS old_plans,
       (SELECT COUNT(*) FROM bx_block_stripe_integration_subscriptions) AS old_subscriptions;
