-- 025 Monthly rewards job.
-- @kind additive
-- @requires 024 (monthly XP collection), 023 (XP history events)
--
-- The 2.0 API gives the monthly titles itself (docs/XP_AND_MONTHLY_REWARDS.md §3–4; MonthlyJobService, behind
-- MONTHLY_REWARDS_ENABLED=true). This change adds:
--   monthly_reward_configs.priority     the order titles are processed and shown in; starts as Rails' order
--   monthly_reward_configs.criteria     the thresholds of each title, set in Admin ({} = not set: the title is skipped)
--   monthly_reward_runs                 one row per month processed, with the settings used (shown by the app for that month)
--   monthly_reward_allocations.run_id   the run that gave the reward (null for Rails' rewards)
--   unique indexes: one config per metric; one reward per student per title per month (a student can win several titles;
--   the last guard against the same title twice, from the 2.0 job or from Rails' job if it were ever left on).
-- Every month Rails already handled (an allocation exists, or a config's last_processed_*) gets a 'rails' run: the 2.0
-- job never processes it again. Stuck `processing` flags are cleared (the 2.0 job does not use them).
--
-- Additive: no existing reward, config value or XP is changed (only the stuck flags). Rails ignores the new columns and
-- the new table. STOP Rails' Sidekiq job `processing_monthly_rewards` before turning the 2.0 job on.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the tables' owner (check-before.sql says). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                 AND table_name = 'monthly_reward_allocations' AND column_name = 'collected_at') THEN
    RAISE EXCEPTION 'change 024 is not applied (no monthly_reward_allocations.collected_at): apply 024 first';
  END IF;
  IF to_regclass('monthly_reward_runs') IS NOT NULL THEN
    RAISE EXCEPTION 'change 025 was already applied (monthly_reward_runs exists)';
  END IF;
END $$;

-- Configs: order and thresholds. A config created later (2.0 Admin or Rails' admin) goes to the end of the order
-- (a sequence from 100); Admin's reorder numbers them 1, 2, 3...
CREATE SEQUENCE monthly_reward_configs_priority_seq START 100;
ALTER TABLE monthly_reward_configs
  ADD COLUMN priority integer DEFAULT nextval('monthly_reward_configs_priority_seq'),
  ADD COLUMN criteria jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER SEQUENCE monthly_reward_configs_priority_seq OWNED BY monthly_reward_configs.priority;
-- Rails' fixed order (MonthlyRewardDistributionService::METRIC_TYPE_PRIORITY) is the starting order.
UPDATE monthly_reward_configs SET priority = CASE metric_type
  WHEN 7 THEN 1 WHEN 4 THEN 2 WHEN 2 THEN 3 WHEN 3 THEN 4 WHEN 6 THEN 5 WHEN 0 THEN 6 WHEN 1 THEN 7 WHEN 5 THEN 8 WHEN 8 THEN 9
  ELSE 50 + metric_type END;
ALTER TABLE monthly_reward_configs ALTER COLUMN priority SET NOT NULL;
-- Deferrable: Admin reorders every title in one transaction.
ALTER TABLE monthly_reward_configs ADD CONSTRAINT monthly_reward_configs_priority UNIQUE (priority) DEFERRABLE INITIALLY IMMEDIATE;
CREATE UNIQUE INDEX index_monthly_reward_configs_on_metric_type ON monthly_reward_configs (metric_type);
UPDATE monthly_reward_configs SET processing = false WHERE processing IS TRUE;

-- One row per processed month.
CREATE TABLE monthly_reward_runs (
  id          bigserial PRIMARY KEY,
  year        smallint    NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  month       smallint    NOT NULL CHECK (month BETWEEN 1 AND 12),
  source      varchar(8)  NOT NULL CHECK (source IN ('node', 'rails')),
  status      varchar(12) NOT NULL CHECK (status IN ('completed', 'failed')),
  attempts    smallint    NOT NULL DEFAULT 0,
  started_at  timestamptz,
  finished_at timestamptz,
  last_error  text,
  configs     jsonb,
  stats       jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT monthly_reward_runs_month UNIQUE (year, month)
);
INSERT INTO monthly_reward_runs (year, month, source, status, finished_at)
SELECT DISTINCT year, month, 'rails', 'completed', now() FROM (
  SELECT year, month FROM monthly_reward_allocations WHERE month BETWEEN 1 AND 12 AND year BETWEEN 2020 AND 2100
  UNION SELECT last_processed_year, last_processed_month FROM monthly_reward_configs
         WHERE last_processed_month BETWEEN 1 AND 12 AND last_processed_year BETWEEN 2020 AND 2100
) m;

-- Allocations: the run, and each title at most once per student per month.
ALTER TABLE monthly_reward_allocations ADD COLUMN run_id bigint REFERENCES monthly_reward_runs (id);
CREATE UNIQUE INDEX index_monthly_reward_allocations_one_per_title ON monthly_reward_allocations (account_id, year, month, metric_type);

COMMIT;
