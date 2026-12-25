-- 030 Premium grants: why and until when a student has Paid Premium, and the billing audit log.
-- @kind additive
-- @requires nothing (accounts is a Rails table)
--
--   premium_grants (a 2.0 table)     one row per reason for Paid Premium: a subscription, a gift, a prize, or "legacy" (Paid Premium
--       the account already had without a recorded reason). It counts from starts_at until ends_at (NULL: no end) or until it is
--       ended early (ended_at). A student can have several; Paid Premium lasts while one of them counts.
--   billing_audit_log (a 2.0 table)  who changed what about Premium and billing, with the values before and after. Rows are only
--       ever added: changing or deleting one is refused by the database. No card data, keys or personal data.
--
-- accounts.payment_premium stays, as the summary that analytics, notifications and lists read. Only the API's premium grants service
-- writes it, and only for accounts that have a grant. This file does NOT change any account and gives nobody a grant: an account
-- with payment_premium and no grant keeps its Paid Premium as before.
-- Learning Premium (1,000 XP) is not here: it follows the XP.
--
-- Additive: two new tables. No existing table or row is changed. Rails does not see them.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of accounts (foreign key), with CREATE on the schema (check-before.sql says who).
-- Then let the API's user use the two new tables (docs/DB_CHANGES.md, 030). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.premium_grants') IS NOT NULL OR to_regclass('public.billing_audit_log') IS NOT NULL THEN
    RAISE EXCEPTION 'premium_grants or billing_audit_log already exists: change 030 was already applied';
  END IF;
END $$;

CREATE TABLE premium_grants (
  id           bigserial      PRIMARY KEY,
  account_id   bigint         NOT NULL REFERENCES accounts (id),
  source       varchar(20)    NOT NULL,
  -- What it comes from (a subscription, a prize allocation...): the same one never gives Premium twice.
  source_ref   varchar(100),
  -- Microseconds, as now(): rounded to milliseconds, a grant given now could start in the future.
  starts_at    timestamptz(6) NOT NULL DEFAULT now(),
  ends_at      timestamptz(6),
  ended_at     timestamptz(6),
  end_reason   varchar(255),
  reason       varchar(255),
  created_at   timestamptz(6) NOT NULL DEFAULT now(),
  updated_at   timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT premium_grants_source CHECK (source IN ('subscription', 'gift', 'prize', 'legacy')),
  CONSTRAINT premium_grants_period CHECK (ends_at IS NULL OR ends_at > starts_at),
  CONSTRAINT premium_grants_end_reason CHECK (ended_at IS NULL OR end_reason IS NOT NULL),
  CONSTRAINT premium_grants_subscription_ref CHECK (source <> 'subscription' OR source_ref IS NOT NULL)
);
CREATE INDEX index_premium_grants_on_account ON premium_grants (account_id);
CREATE UNIQUE INDEX index_premium_grants_source_once ON premium_grants (source, source_ref) WHERE source_ref IS NOT NULL;
CREATE UNIQUE INDEX index_premium_grants_one_legacy ON premium_grants (account_id) WHERE source = 'legacy';
COMMENT ON TABLE premium_grants IS 'Tedix 2.0: every reason for Paid Premium, with its start and end (db/changes/030)';

CREATE TABLE billing_audit_log (
  id           bigserial      PRIMARY KEY,
  actor_type   varchar(20)    NOT NULL,
  actor_id     bigint,
  action       varchar(60)    NOT NULL,
  account_id   bigint,
  target_type  varchar(40)    NOT NULL,
  target_id    varchar(100)   NOT NULL,
  before       jsonb,
  after        jsonb,
  reason       varchar(255),
  created_at   timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT billing_audit_log_actor CHECK (actor_type IN ('system', 'admin', 'student', 'stripe')),
  CONSTRAINT billing_audit_log_who CHECK (actor_type NOT IN ('admin', 'student') OR actor_id IS NOT NULL)
);
CREATE INDEX index_billing_audit_log_on_account ON billing_audit_log (account_id, id);
CREATE INDEX index_billing_audit_log_on_target ON billing_audit_log (target_type, target_id, id);
COMMENT ON TABLE billing_audit_log IS 'Tedix 2.0: changes to Premium and billing; rows are only added (db/changes/030)';

CREATE FUNCTION billing_audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'billing_audit_log rows cannot be changed or deleted';
END $$;
CREATE TRIGGER billing_audit_log_append_only BEFORE UPDATE OR DELETE ON billing_audit_log FOR EACH ROW EXECUTE FUNCTION billing_audit_log_append_only();
CREATE TRIGGER billing_audit_log_no_truncate BEFORE TRUNCATE ON billing_audit_log FOR EACH STATEMENT EXECUTE FUNCTION billing_audit_log_append_only();

COMMIT;
