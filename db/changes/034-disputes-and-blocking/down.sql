-- 034 Undo: removes the table and the three columns, only while no dispute is recorded and no renewal waits to be switched off.
-- Restart the API afterwards (it remembers that 034 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM billing_disputes) OR EXISTS (SELECT 1 FROM billing_subscriptions WHERE renewal_off_requested_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Disputes or renewals to switch off are recorded: nothing was changed';
  END IF;
END $$;
ALTER TABLE billing_subscriptions
  DROP CONSTRAINT billing_subscriptions_renewal_off,
  DROP COLUMN renewal_off_requested_at,
  DROP COLUMN renewal_off_requested_by,
  DROP COLUMN renewal_off_reason;
DROP TABLE billing_disputes;
COMMIT;
