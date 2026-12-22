-- 024 Monthly reward XP collection.
-- @kind additive
-- @requires 023 (the event monthly_reward_xp)
--
-- Students collect a monthly XP prize in the app (POST /me/achievements/monthly/{id}/collect): the 2.0 API credits it
-- through XpService (an XP history row with the event monthly_reward_xp; never multiplied by a Shield) and records here
-- when it was collected and which XP history row it wrote. A second tap finds collected_at set and credits nothing.
--   collected_at              when the student collected the XP prize (null: not collected)
--   accounts_event_point_id   the XP history row written then (bx_block_educational_gamification_accounts_event_points.id)
-- Plus an index for the student's own list (account, year, month).
--
-- Additive: two empty columns and one index; no existing row is changed. Old XP data is not touched. Rails ignores the
-- new columns. The monthly job's tables (runs, priority, thresholds, one reward per month) are change 025 (step 2b).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the table's owner (check-before.sql says). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points WHERE key = 'monthly_reward_xp') THEN
    RAISE EXCEPTION 'change 023 is not applied (no event monthly_reward_xp): apply 023 first';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
             AND table_name = 'monthly_reward_allocations' AND column_name IN ('collected_at', 'accounts_event_point_id')) THEN
    RAISE EXCEPTION 'change 024 was already applied (monthly_reward_allocations.collected_at exists)';
  END IF;
END $$;

ALTER TABLE monthly_reward_allocations
  ADD COLUMN collected_at timestamptz,
  ADD COLUMN accounts_event_point_id bigint;

CREATE INDEX index_monthly_reward_allocations_on_account_period ON monthly_reward_allocations (account_id, year, month);

COMMIT;
