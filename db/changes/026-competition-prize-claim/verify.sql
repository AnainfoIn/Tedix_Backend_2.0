-- 026 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: four rows (two columns per table: timestamp with time zone, bigint), the two indexes, and nothing claimed
-- yet (claimed = 0) right after applying.
SELECT table_name, column_name, data_type FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name IN ('campaign_reward_allocations', 'tip_competition_reward_allocations')
   AND column_name IN ('credited_at', 'accounts_event_point_id')
 ORDER BY table_name, column_name;
SELECT tablename, indexname FROM pg_indexes
 WHERE indexname IN ('index_campaign_reward_allocations_on_account_prizes', 'index_tip_competition_reward_allocations_on_account_prizes')
 ORDER BY 1;
SELECT 'campaign' AS source, COUNT(*) FILTER (WHERE credited_at IS NOT NULL) AS claimed, COUNT(*) AS allocations FROM campaign_reward_allocations
UNION ALL
SELECT 'tip', COUNT(*) FILTER (WHERE credited_at IS NOT NULL), COUNT(*) FROM tip_competition_reward_allocations;
