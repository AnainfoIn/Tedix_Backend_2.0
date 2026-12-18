-- 016 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: t | t | 0 (the last one until the first activation).
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'account_shields'
                 AND column_name = 'xp_multiplier' AND data_type = 'integer' AND is_nullable = 'YES') AS multiplier_column,
       has_column_privilege('public.account_shields', 'xp_multiplier', 'UPDATE') AND has_column_privilege('public.account_shields', 'xp_multiplier', 'SELECT') AS api_can_use_it,
       (SELECT count(xp_multiplier) FROM account_shields) AS activations_saved;
