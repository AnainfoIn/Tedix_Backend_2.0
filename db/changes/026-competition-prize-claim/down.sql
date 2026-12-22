-- 026 Undo: removes the two columns and the index of both prize tables, only while no prize has been claimed in the app
-- (the link to the XP history would be lost). If a student already claimed an XP prize, this stops with an error and
-- changes nothing.
-- Before an undo, turn COMPETITION_XP_CLAIM off; after it, the 2.0 API credits competition XP automatically again and
-- refuses app XP claims (503 NEEDS_DB_CHANGE). XP prizes left pending meanwhile are listed by check-before.sql and stay
-- pending. Restart the API afterwards (it remembers that 026 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM campaign_reward_allocations WHERE credited_at IS NOT NULL OR accounts_event_point_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM tip_competition_reward_allocations WHERE credited_at IS NOT NULL OR accounts_event_point_id IS NOT NULL) THEN
    RAISE EXCEPTION 'competition XP prizes were already claimed in the app: the columns are kept (nothing was changed)';
  END IF;
END $$;
DROP INDEX IF EXISTS index_campaign_reward_allocations_on_account_prizes;
DROP INDEX IF EXISTS index_tip_competition_reward_allocations_on_account_prizes;
ALTER TABLE campaign_reward_allocations DROP COLUMN credited_at, DROP COLUMN accounts_event_point_id;
ALTER TABLE tip_competition_reward_allocations DROP COLUMN credited_at, DROP COLUMN accounts_event_point_id;
COMMIT;
