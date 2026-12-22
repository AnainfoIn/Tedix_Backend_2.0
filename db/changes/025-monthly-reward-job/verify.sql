-- 025 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: the columns and indexes listed; every config with a distinct priority (duplicates 0); a 'rails' run for every
-- month that has allocations (months_without_run 0); no 'node' run yet.
SELECT table_name, column_name, data_type FROM information_schema.columns
 WHERE table_schema = current_schema() AND ((table_name = 'monthly_reward_configs' AND column_name IN ('priority', 'criteria'))
    OR (table_name = 'monthly_reward_allocations' AND column_name = 'run_id'))
 ORDER BY 1, 2;
SELECT indexname FROM pg_indexes WHERE indexname IN ('index_monthly_reward_configs_on_metric_type', 'index_monthly_reward_allocations_one_per_title', 'monthly_reward_configs_priority', 'monthly_reward_runs_month') ORDER BY 1;
SELECT (SELECT COUNT(*) - COUNT(DISTINCT priority) FROM monthly_reward_configs) AS duplicate_priorities,
       (SELECT COUNT(*) FROM (SELECT DISTINCT year, month FROM monthly_reward_allocations) a
         WHERE NOT EXISTS (SELECT 1 FROM monthly_reward_runs r WHERE r.year = a.year AND r.month = a.month)) AS months_without_run,
       (SELECT COUNT(*) FROM monthly_reward_runs WHERE source = 'rails') AS rails_runs,
       (SELECT COUNT(*) FROM monthly_reward_runs WHERE source = 'node') AS node_runs;
SELECT metric_type, priority, active, criteria FROM monthly_reward_configs ORDER BY priority;
