-- 036 Every price on sale is for every student: the list of test accounts and its rules are removed.
-- @kind destructive (only the list of test accounts and a setting of the 2.0 price table)
-- @requires 032 (billing_test_accounts), 031 (billing_prices)
--
--   billing_test_accounts     removed, with its rows. Who was added and removed, and when, stays in billing_audit_log.
--   billing_prices.audience   removed: it said "every student" or "test accounts".
--   billing_prices_free       removed: the rule that a free price is for test accounts only.
--   billing_prices_sellable   the same rule as before, without the audience.
--
-- No account, subscription, payment or Premium changes, and nothing changes in Stripe. No price is put on sale or taken off sale. A price that is on
-- sale for test accounts is for every student from now on: check-before.sql shows it.
--
-- The new code first (it works before and after this change), then this. The code of before stops working after it.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the owner of billing_prices (who ran 031). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.billing_prices') IS NULL OR to_regclass('public.billing_checkouts') IS NULL THEN
    RAISE EXCEPTION 'changes 031 and 032 must be applied first';
  END IF;
  IF to_regclass('public.billing_test_accounts') IS NULL THEN
    RAISE EXCEPTION 'billing_test_accounts does not exist: change 036 was already applied';
  END IF;
END $$;

ALTER TABLE billing_prices
  DROP CONSTRAINT billing_prices_free,
  DROP CONSTRAINT billing_prices_sellable,
  DROP CONSTRAINT billing_prices_audience,
  DROP COLUMN audience,
  ADD CONSTRAINT billing_prices_sellable CHECK (status <> 'published' OR (
    stripe_active AND in_catalogue AND deleted_at IS NULL AND cardinality(unsupported) = 0 AND unit_amount IS NOT NULL
    AND published_at IS NOT NULL AND published_by IS NOT NULL));

DROP TABLE billing_test_accounts;

COMMIT;
