-- 024 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: the two columns (timestamp with time zone, bigint), the index, and no allocation collected yet (collected = 0)
-- right after applying.
SELECT column_name, data_type FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'monthly_reward_allocations' AND column_name IN ('collected_at', 'accounts_event_point_id')
 ORDER BY column_name;
SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'monthly_reward_allocations' AND indexname = 'index_monthly_reward_allocations_on_account_period';
SELECT COUNT(*) FILTER (WHERE collected_at IS NOT NULL) AS collected, COUNT(*) AS allocations FROM monthly_reward_allocations;
