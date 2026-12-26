-- 036 Undo: brings back the list (empty) and the audience ("every student" for each price that was on sale). Not while a free price is on sale: the
-- rule that comes back refuses it, so take it off sale in Admin first. Who was on the list is in billing_audit_log.
-- Restart the API afterwards (it remembers that 036 was there), and run the GRANTs of docs/DB_CHANGES.md, 032, for billing_test_accounts.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF to_regclass('public.billing_test_accounts') IS NOT NULL THEN
    RAISE EXCEPTION 'billing_test_accounts exists: change 036 is not applied';
  END IF;
  IF EXISTS (SELECT 1 FROM billing_prices WHERE status = 'published' AND unit_amount = 0) THEN
    RAISE EXCEPTION 'A free price is on sale: take it off sale first (nothing was changed)';
  END IF;
END $$;
ALTER TABLE billing_prices ADD COLUMN audience varchar(20);
UPDATE billing_prices SET audience = 'everyone' WHERE published_at IS NOT NULL;
ALTER TABLE billing_prices
  DROP CONSTRAINT billing_prices_sellable,
  ADD CONSTRAINT billing_prices_audience CHECK (audience IN ('everyone', 'test_accounts')),
  ADD CONSTRAINT billing_prices_sellable CHECK (status <> 'published' OR (
    stripe_active AND in_catalogue AND deleted_at IS NULL AND cardinality(unsupported) = 0 AND unit_amount IS NOT NULL
    AND audience IS NOT NULL AND published_at IS NOT NULL AND published_by IS NOT NULL)),
  ADD CONSTRAINT billing_prices_free CHECK (status <> 'published' OR unit_amount > 0 OR audience = 'test_accounts');
CREATE TABLE billing_test_accounts (
  id          bigserial      PRIMARY KEY,
  account_id  bigint         NOT NULL REFERENCES accounts (id),
  added_by    bigint         NOT NULL,
  added_at    timestamptz(6) NOT NULL DEFAULT now(),
  removed_by  bigint,
  removed_at  timestamptz(6),
  CONSTRAINT billing_test_accounts_removed CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE UNIQUE INDEX index_billing_test_accounts_once ON billing_test_accounts (account_id) WHERE removed_at IS NULL;
COMMENT ON TABLE billing_test_accounts IS 'Tedix 2.0: the accounts that may buy prices for test accounts (db/changes/032)';
COMMIT;
