-- 033 Payment problems: why a subscription gives Premium right now, the grace period after a refused renewal, and its length.
-- @kind additive
-- @requires 032 (billing_subscriptions)
--
--   billing_subscriptions  six new columns, empty for every existing row:
--       access_phase           why it gives Premium now: paid (the period is paid), renewal_check (Stripe confirmed that the renewal still
--                              waits to be charged: 72 hours at most), grace (Stripe said that the renewal was refused).
--       paid_until             the end of the last period that was paid. Nothing below ever makes it shorter.
--       grace_started_at       the first refusal since the last payment. Later refusals do not start it again.
--       grace_until            its end, fixed when it starts: a new setting never changes a date that a student was told.
--       grace_email_at, grace_ended_email_at   each email once.
--   billing_settings (a 2.0 table)  one row: grace_days, 7 until an admin changes it (Admin > Subscriptions > Settings).
--
-- Additive: no existing value changes, nobody gains or loses Premium. Nothing is written to Stripe. The old subscription tables are not touched.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of billing_subscriptions (who ran 032). Then the GRANT of docs/DB_CHANGES.md, 033, when the API has another user. Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.billing_subscriptions') IS NULL THEN
    RAISE EXCEPTION 'change 032 must be applied first';
  END IF;
  IF to_regclass('public.billing_settings') IS NOT NULL THEN
    RAISE EXCEPTION 'billing_settings already exists: change 033 was already applied';
  END IF;
END $$;

ALTER TABLE billing_subscriptions
  ADD COLUMN access_phase         varchar(20),
  ADD COLUMN paid_until           timestamptz(6),
  ADD COLUMN grace_started_at     timestamptz(6),
  ADD COLUMN grace_until          timestamptz(6),
  ADD COLUMN grace_email_at       timestamptz(6),
  ADD COLUMN grace_ended_email_at timestamptz(6),
  ADD CONSTRAINT billing_subscriptions_phase CHECK (access_phase IN ('paid', 'renewal_check', 'grace')),
  ADD CONSTRAINT billing_subscriptions_grace CHECK ((grace_started_at IS NULL) = (grace_until IS NULL) AND (access_phase IS DISTINCT FROM 'grace' OR grace_until IS NOT NULL));

CREATE TABLE billing_settings (
  id          smallint       PRIMARY KEY DEFAULT 1,
  grace_days  smallint       NOT NULL DEFAULT 7,
  updated_by  bigint,
  updated_at  timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT billing_settings_one_row CHECK (id = 1),
  CONSTRAINT billing_settings_grace_days CHECK (grace_days BETWEEN 0 AND 30)
);
INSERT INTO billing_settings DEFAULT VALUES;
COMMENT ON TABLE billing_settings IS 'Tedix 2.0: the settings of the subscriptions, one row (db/changes/033)';

COMMIT;
