-- 024 Undo: removes the two columns and the index, only while no prize has been collected (the link to the XP history
-- would be lost). If a student already collected one, this stops with an error and changes nothing.
-- After an undo, the 2.0 API refuses to collect monthly XP (503 NEEDS_DB_CHANGE) instead of crediting it twice; restart
-- the API afterwards (it remembers that 024 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM monthly_reward_allocations WHERE collected_at IS NOT NULL OR accounts_event_point_id IS NOT NULL) THEN
    RAISE EXCEPTION 'monthly XP prizes were already collected: the columns are kept (nothing was changed)';
  END IF;
END $$;
DROP INDEX IF EXISTS index_monthly_reward_allocations_on_account_period;
ALTER TABLE monthly_reward_allocations DROP COLUMN collected_at, DROP COLUMN accounts_event_point_id;
COMMIT;
