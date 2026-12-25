-- 031 Undo: removes the four tables, only while no price was ever published (the decision would be lost). The copy of the catalogue itself
-- can be read from Stripe again. Restart the API afterwards (it remembers that 031 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM billing_prices WHERE published_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A price was published: the tables are kept (nothing was changed)';
  END IF;
END $$;
DROP TABLE billing_events;
DROP TABLE billing_sync_runs;
DROP TABLE billing_prices;
DROP TABLE billing_products;
COMMIT;
