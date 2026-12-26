-- 033 Undo: removes the settings and the six columns, only while no renewal was ever refused (when a student was told a date, it is kept).
-- Restart the API afterwards (it remembers that 033 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM billing_subscriptions WHERE grace_started_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A grace period is recorded: nothing was changed';
  END IF;
END $$;
DROP TABLE billing_settings;
ALTER TABLE billing_subscriptions
  DROP CONSTRAINT billing_subscriptions_grace,
  DROP CONSTRAINT billing_subscriptions_phase,
  DROP COLUMN access_phase,
  DROP COLUMN paid_until,
  DROP COLUMN grace_started_at,
  DROP COLUMN grace_until,
  DROP COLUMN grace_email_at,
  DROP COLUMN grace_ended_email_at;
COMMIT;
