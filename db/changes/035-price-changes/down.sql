-- 035 Undo: removes the two tables, only while no price change was started (they hold the proof of the consent).
-- Restart the API afterwards (it remembers that 035 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM billing_price_changes) THEN
    RAISE EXCEPTION 'Price changes are recorded: nothing was changed';
  END IF;
END $$;
DROP TABLE billing_price_answers;
DROP TABLE billing_price_changes;
COMMIT;
