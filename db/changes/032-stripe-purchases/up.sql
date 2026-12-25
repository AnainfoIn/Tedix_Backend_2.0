-- 032 Stripe purchases: who pays for which account, the payment pages, the subscriptions and invoices, and the test accounts.
-- @kind additive
-- @requires 030 (premium_grants), 031 (billing_prices)
--
--   billing_customers      (a 2.0 table)  the Stripe customer of an account, one per mode (Test / Live).
--   billing_checkouts      (a 2.0 table)  every payment page opened. An account has at most one open at a time.
--   billing_subscriptions  (a 2.0 table)  the subscriptions as last read from Stripe, and why one needs an admin (review_reason).
--   billing_invoices       (a 2.0 table)  their invoices: number, amount, state. No link, name or address.
--   billing_test_accounts  (a 2.0 table)  the accounts that see prices for test accounts (ZeroTest), kept by the admins.
--
-- No card number, security code, bank data or payment link is stored. Nobody gains or loses Premium when this is applied: Premium comes from
-- premium_grants, which only a confirmed payment changes. The old subscription tables are not touched; Rails does not see these tables.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of accounts (foreign keys). Then let the API's user use the new tables (docs/DB_CHANGES.md, 032). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.premium_grants') IS NULL OR to_regclass('public.billing_prices') IS NULL THEN
    RAISE EXCEPTION 'changes 030 and 031 must be applied first';
  END IF;
  IF to_regclass('public.billing_subscriptions') IS NOT NULL OR to_regclass('public.billing_checkouts') IS NOT NULL THEN
    RAISE EXCEPTION 'billing_subscriptions or billing_checkouts already exists: change 032 was already applied';
  END IF;
END $$;

CREATE TABLE billing_customers (
  id          bigserial      PRIMARY KEY,
  account_id  bigint         NOT NULL REFERENCES accounts (id),
  livemode    boolean        NOT NULL,
  stripe_id   varchar(255)   NOT NULL,
  created_at  timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_billing_customers_one_per_account ON billing_customers (account_id, livemode);
CREATE UNIQUE INDEX index_billing_customers_on_stripe_id ON billing_customers (stripe_id, livemode);
COMMENT ON TABLE billing_customers IS 'Tedix 2.0: the Stripe customer of an account, per mode (db/changes/032)';

CREATE TABLE billing_subscriptions (
  id                    bigserial      PRIMARY KEY,
  account_id            bigint         NOT NULL REFERENCES accounts (id),
  price_id              bigint         REFERENCES billing_prices (id),
  livemode              boolean        NOT NULL,
  stripe_id             varchar(255)   NOT NULL,
  stripe_customer_id    varchar(255)   NOT NULL,
  -- As in Stripe: incomplete, incomplete_expired, trialing, active, past_due, canceled, unpaid, paused.
  status                varchar(30)    NOT NULL,
  current_period_start  timestamptz(6),
  current_period_end    timestamptz(6),
  cancel_at             timestamptz(6),
  canceled_at           timestamptz(6),
  ended_at              timestamptz(6),
  started_at            timestamptz(6),
  -- Paid for, and Premium was given for it.
  activated_at          timestamptz(6),
  activation_email_at   timestamptz(6),
  -- Why an admin should look at it (subscription.rules.ts); empty: nothing unusual.
  review_reason         varchar(40),
  synced_at             timestamptz(6) NOT NULL DEFAULT now(),
  created_at            timestamptz(6) NOT NULL DEFAULT now(),
  updated_at            timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_billing_subscriptions_on_stripe_id ON billing_subscriptions (stripe_id);
CREATE INDEX index_billing_subscriptions_on_account ON billing_subscriptions (account_id);
COMMENT ON TABLE billing_subscriptions IS 'Tedix 2.0: the Stripe subscriptions of the accounts, as last read (db/changes/032)';

CREATE TABLE billing_checkouts (
  id                 uuid           PRIMARY KEY,
  account_id         bigint         NOT NULL REFERENCES accounts (id),
  price_id           bigint         NOT NULL REFERENCES billing_prices (id),
  livemode           boolean        NOT NULL,
  stripe_session_id  varchar(255)   NOT NULL,
  status             varchar(20)    NOT NULL DEFAULT 'open',
  subscription_id    bigint         REFERENCES billing_subscriptions (id),
  expires_at         timestamptz(6) NOT NULL,
  checked_at         timestamptz(6),
  finished_at        timestamptz(6),
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  updated_at         timestamptz(6) NOT NULL DEFAULT now(),
  -- open: not paid yet; processing: paid or confirmed, the money is on its way; completed: Premium is open; expired: closed without paying;
  -- failed: the payment did not succeed; review: paid, but something does not match.
  CONSTRAINT billing_checkouts_status CHECK (status IN ('open', 'processing', 'completed', 'expired', 'failed', 'review')),
  CONSTRAINT billing_checkouts_finished CHECK ((status IN ('open', 'processing')) = (finished_at IS NULL))
);
CREATE UNIQUE INDEX index_billing_checkouts_on_session ON billing_checkouts (stripe_session_id);
CREATE UNIQUE INDEX index_billing_checkouts_one_open ON billing_checkouts (account_id, livemode) WHERE status IN ('open', 'processing');
CREATE INDEX index_billing_checkouts_on_account ON billing_checkouts (account_id, created_at);
COMMENT ON TABLE billing_checkouts IS 'Tedix 2.0: the Stripe payment pages opened by students (db/changes/032)';

CREATE TABLE billing_invoices (
  id                 bigserial      PRIMARY KEY,
  subscription_id    bigint         NOT NULL REFERENCES billing_subscriptions (id),
  stripe_id          varchar(255)   NOT NULL,
  number             varchar(100),
  status             varchar(20),
  currency           varchar(3)     NOT NULL,
  total              bigint         NOT NULL,
  amount_paid        bigint         NOT NULL,
  billing_reason     varchar(60),
  stripe_created_at  timestamptz(6) NOT NULL,
  paid_at            timestamptz(6),
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  updated_at         timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_billing_invoices_on_stripe_id ON billing_invoices (stripe_id);
CREATE INDEX index_billing_invoices_on_subscription ON billing_invoices (subscription_id);
COMMENT ON TABLE billing_invoices IS 'Tedix 2.0: the invoices of the subscriptions, as last read (db/changes/032)';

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
