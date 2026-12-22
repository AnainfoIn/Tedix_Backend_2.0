-- 025 Undo: removes what up.sql added, only while the 2.0 job has written nothing (no 'node' run, no allocation with a
-- run). Otherwise it stops and changes nothing: those rewards would lose their month's settings. Thresholds and the
-- order set in Admin are lost by an undo. Cleared `processing` flags are not restored (they were stuck).
-- After an undo, the 2.0 job stops (it needs 025); restart the API (it remembers that 025 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM monthly_reward_runs WHERE source = 'node')
     OR EXISTS (SELECT 1 FROM monthly_reward_allocations WHERE run_id IS NOT NULL) THEN
    RAISE EXCEPTION 'the 2.0 monthly job already processed a month: kept (nothing was changed)';
  END IF;
END $$;
DROP INDEX IF EXISTS index_monthly_reward_allocations_one_per_title;
ALTER TABLE monthly_reward_allocations DROP COLUMN run_id;
DROP TABLE monthly_reward_runs;
-- Only the index 025 created (its comment says so); Rails' own index of that name (most databases) is kept.
DO $$
BEGIN
  IF obj_description(to_regclass('index_monthly_reward_configs_on_metric_type'), 'pg_class') = 'created by db change 025' THEN
    DROP INDEX index_monthly_reward_configs_on_metric_type;
  END IF;
END $$;
ALTER TABLE monthly_reward_configs DROP CONSTRAINT monthly_reward_configs_priority;
ALTER TABLE monthly_reward_configs DROP COLUMN criteria, DROP COLUMN priority;
DROP SEQUENCE IF EXISTS monthly_reward_configs_priority_seq;
COMMIT;
