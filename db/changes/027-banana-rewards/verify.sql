-- 027 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: tables t | rules 7 | overlay t | api_can_use_tables t
-- (overlay f: an earlier version of 027 was applied: run down.sql, then up.sql again)
SELECT to_regclass('public.avatar_accessories') IS NOT NULL AND to_regclass('public.banana_rewards') IS NOT NULL AS tables,
       (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('index_avatar_accessories_on_lower_name',
          'index_banana_rewards_one_per_session', 'index_banana_rewards_one_open', 'index_banana_rewards_accessory_once', 'index_banana_rewards_one_worn',
          'index_banana_rewards_on_account_and_created_at', 'index_banana_rewards_on_accessory')) AS rules,
       (SELECT COUNT(*) = 4 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'avatar_accessories' AND column_name LIKE 'overlay\_%') AS overlay,
       (SELECT bool_and(has_table_privilege(t, p)) FROM unnest(ARRAY['public.avatar_accessories', 'public.banana_rewards']) t,
          unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p)
         AND has_sequence_privilege(pg_get_serial_sequence('public.avatar_accessories', 'id'), 'USAGE')
         AND has_sequence_privilege(pg_get_serial_sequence('public.banana_rewards', 'id'), 'USAGE') AS api_can_use_tables;
