-- 032 Undo: removes the five tables, only while nothing was bought (no customer, payment page or subscription: who paid would be lost).
-- Restart the API afterwards (it remembers that 032 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM billing_subscriptions) OR EXISTS (SELECT 1 FROM billing_checkouts) OR EXISTS (SELECT 1 FROM billing_customers) THEN
    RAISE EXCEPTION 'Purchases are recorded: the tables are kept (nothing was changed)';
  END IF;
END $$;
DROP TABLE billing_test_accounts;
DROP TABLE billing_invoices;
DROP TABLE billing_checkouts;
DROP TABLE billing_subscriptions;
DROP TABLE billing_customers;
COMMIT;
