-- 030 Undo: removes the two tables, only while no grant was recorded (why and until when somebody has Premium would be lost). If there
-- is one, this stops with an error and changes nothing. Restart the API afterwards (it remembers that 030 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM premium_grants) THEN
    RAISE EXCEPTION 'Premium grants are recorded: the tables are kept (nothing was changed)';
  END IF;
END $$;
DROP TABLE billing_audit_log;
DROP FUNCTION billing_audit_log_append_only();
DROP TABLE premium_grants;
COMMIT;
