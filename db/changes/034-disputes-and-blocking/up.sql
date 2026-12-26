-- 034 Bank disputes, and renewals to switch off (a blocked account, a dispute).
-- @kind additive
-- @requires 033 (billing_settings), 032 (billing_subscriptions, billing_invoices)
--
--   billing_disputes (a 2.0 table)  the bank disputes about payments of subscriptions, as last read from Stripe: state, reason, amount, the
--       date to answer by, and what Tedix did (renewal switched off, email sent). No card data, evidence or name.
--   billing_subscriptions  three new columns, empty for every existing row: a renewal that Tedix still has to switch off in Stripe, who asked
--       and why. Kept until Stripe has done it, so that a Stripe that does not answer never leaves a blocked account being charged.
--
-- Additive: no existing value changes, nobody gains or loses Premium. Nothing is written to Stripe. The old subscription tables are not touched.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of billing_subscriptions (who ran 032). Then the GRANTs of docs/DB_CHANGES.md, 034, when the API has another user. Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.billing_settings') IS NULL THEN
    RAISE EXCEPTION 'change 033 must be applied first';
  END IF;
  IF to_regclass('public.billing_disputes') IS NOT NULL THEN
    RAISE EXCEPTION 'billing_disputes already exists: change 034 was already applied';
  END IF;
END $$;

CREATE TABLE billing_disputes (
  id               bigserial      PRIMARY KEY,
  subscription_id  bigint         NOT NULL REFERENCES billing_subscriptions (id),
  invoice_id       bigint         NOT NULL REFERENCES billing_invoices (id),
  livemode         boolean        NOT NULL,
  stripe_id        varchar(255)   NOT NULL,
  -- As in Stripe: warning_* (a question of the bank, no money moved), needs_response, under_review, won, lost, appeal_*, prevented.
  status           varchar(40)    NOT NULL,
  reason           varchar(60),
  currency         varchar(3)     NOT NULL,
  amount           bigint         NOT NULL,
  respond_by       timestamptz(6),
  opened_at        timestamptz(6) NOT NULL,
  -- Renewal was switched off because of it: once, so that a later "on" of the student stays.
  renewal_off_at   timestamptz(6),
  lost_email_at    timestamptz(6),
  synced_at        timestamptz(6) NOT NULL DEFAULT now(),
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  updated_at       timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_billing_disputes_on_stripe_id ON billing_disputes (stripe_id);
CREATE INDEX index_billing_disputes_on_subscription ON billing_disputes (subscription_id);
CREATE INDEX index_billing_disputes_on_invoice ON billing_disputes (invoice_id);
COMMENT ON TABLE billing_disputes IS 'Tedix 2.0: the bank disputes about payments of subscriptions, as last read (db/changes/034)';

ALTER TABLE billing_subscriptions
  ADD COLUMN renewal_off_requested_at timestamptz(6),
  ADD COLUMN renewal_off_requested_by bigint,
  ADD COLUMN renewal_off_reason       varchar(20),
  ADD CONSTRAINT billing_subscriptions_renewal_off CHECK ((renewal_off_requested_at IS NULL) = (renewal_off_reason IS NULL) AND renewal_off_reason IN ('account_blocked', 'admin'));

COMMIT;
