-- 014 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: 2 new campaigns columns, the index present and unique, every api_* column t, 0 campaigns with a plan yet.
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'campaigns'
          AND column_name IN ('question_plan', 'question_plan_at')) AS new_campaign_columns,
       (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('public.index_arena_sessions_one_per_campaign')) AS one_per_campaign_index,
       (SELECT count(*) FROM campaigns WHERE question_plan IS NOT NULL) AS campaigns_with_plan;

SELECT has_column_privilege('public.campaigns', 'question_plan', 'UPDATE') AND has_column_privilege('public.campaigns', 'question_plan', 'SELECT') AS api_can_use_plan,
       has_table_privilege('public.arena_session_items', 'INSERT') AS api_can_insert_items;
