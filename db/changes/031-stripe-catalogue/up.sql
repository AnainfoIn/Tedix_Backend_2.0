-- 031 Stripe catalogue: a copy of the products and prices in Stripe, what Tedix decided about each price, and the inbox of Stripe's messages.
-- @kind additive
-- @requires 030 (billing_audit_log)
--
--   billing_products   (a 2.0 table)  one row per Stripe product, as last read from Stripe.
--   billing_prices     (a 2.0 table)  one row per Stripe price, as last read, and Tedix's own decision: status review (new, not in the
--       app), published (on sale in the app) or off_sale. The database refuses to publish a price that is archived or deleted in
--       Stripe, is not in Stripe's catalogue (inline), or is of a kind Tedix cannot sell; and two published prices for one period.
--   billing_sync_runs  (a 2.0 table)  every reading of the catalogue: when, who asked, what changed, the error.
--   billing_events     (a 2.0 table)  the Stripe messages received, each once: id, type and state. Never their contents (personal data).
--
-- Nothing is written to Stripe. The old plan and subscription tables are only read. No existing row changes; Rails does not see these tables.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Then let the API's user use the new tables (docs/DB_CHANGES.md, 031). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.billing_audit_log') IS NULL THEN
    RAISE EXCEPTION 'change 030 (billing_audit_log) must be applied first';
  END IF;
  IF to_regclass('public.billing_prices') IS NOT NULL OR to_regclass('public.billing_events') IS NOT NULL THEN
    RAISE EXCEPTION 'billing_prices or billing_events already exists: change 031 was already applied';
  END IF;
END $$;

CREATE TABLE billing_products (
  id                 bigserial      PRIMARY KEY,
  livemode           boolean        NOT NULL,
  stripe_id          varchar(255)   NOT NULL,
  name               text           NOT NULL,
  description        text,
  stripe_active      boolean        NOT NULL,
  default_price_id   varchar(255),
  stripe_created_at  timestamptz(6),
  deleted_at         timestamptz(6),
  -- Something an admin should look at (renamed, archived, deleted in Stripe); empty once looked at.
  attention          varchar(40),
  synced_at          timestamptz(6) NOT NULL,
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  updated_at         timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_billing_products_on_stripe_id ON billing_products (stripe_id, livemode);
COMMENT ON TABLE billing_products IS 'Tedix 2.0: the products in Stripe, as last read (db/changes/031)';

CREATE TABLE billing_prices (
  id                  bigserial      PRIMARY KEY,
  product_id          bigint         NOT NULL REFERENCES billing_products (id),
  livemode            boolean        NOT NULL,
  stripe_id           varchar(255)   NOT NULL,
  -- As in Stripe. unit_amount: in the smallest unit of the currency; NULL when the price has no whole fixed amount.
  type                varchar(20)    NOT NULL,
  billing_scheme      varchar(20)    NOT NULL,
  currency            varchar(3)     NOT NULL,
  unit_amount         bigint,
  unit_amount_decimal varchar(40),
  recurring_interval  varchar(10),
  interval_count      integer,
  usage_type          varchar(20),
  tiers_mode          varchar(20),
  customer_chooses    boolean        NOT NULL DEFAULT false,
  transform_quantity  boolean        NOT NULL DEFAULT false,
  other_currencies    text[]         NOT NULL DEFAULT '{}',
  trial_period_days   integer,
  tax_behavior        varchar(20),
  nickname            text,
  lookup_key          varchar(255),
  stripe_active       boolean        NOT NULL,
  -- false: Stripe leaves it out of its lists (an inline price, made for one purchase).
  in_catalogue        boolean        NOT NULL,
  stripe_created_at   timestamptz(6),
  deleted_at          timestamptz(6),
  -- Why Tedix cannot sell it (catalogue.rules.ts); empty: it can.
  unsupported         text[]         NOT NULL DEFAULT '{}',
  -- Subscriptions in Stripe with this price, by state. NULL: not read.
  subscription_counts jsonb,
  -- Tedix's decision.
  status              varchar(20)    NOT NULL DEFAULT 'review',
  audience            varchar(20),
  published_at        timestamptz(6),
  published_by        bigint,
  attention           varchar(40),
  synced_at           timestamptz(6) NOT NULL,
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_at          timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT billing_prices_status CHECK (status IN ('review', 'published', 'off_sale')),
  CONSTRAINT billing_prices_audience CHECK (audience IN ('everyone', 'test_accounts')),
  CONSTRAINT billing_prices_sellable CHECK (status <> 'published' OR (
    stripe_active AND in_catalogue AND deleted_at IS NULL AND cardinality(unsupported) = 0 AND unit_amount IS NOT NULL
    AND audience IS NOT NULL AND published_at IS NOT NULL AND published_by IS NOT NULL)),
  -- A free price gives Premium for nothing: for test accounts only.
  CONSTRAINT billing_prices_free CHECK (status <> 'published' OR unit_amount > 0 OR audience = 'test_accounts')
);
CREATE UNIQUE INDEX index_billing_prices_on_stripe_id ON billing_prices (stripe_id, livemode);
CREATE INDEX index_billing_prices_on_product ON billing_prices (product_id);
-- One price on sale per product and period: a new amount replaces the old one, students never see both.
CREATE UNIQUE INDEX index_billing_prices_one_on_sale ON billing_prices (product_id, recurring_interval, interval_count) WHERE status = 'published';
COMMENT ON TABLE billing_prices IS 'Tedix 2.0: the prices in Stripe, as last read, and which are on sale in the app (db/changes/031)';

CREATE TABLE billing_sync_runs (
  id           bigserial      PRIMARY KEY,
  livemode     boolean        NOT NULL,
  trigger      varchar(20)    NOT NULL,
  admin_id     bigint,
  status       varchar(20)    NOT NULL DEFAULT 'running',
  stats        jsonb,
  error        varchar(500),
  started_at   timestamptz(6) NOT NULL DEFAULT now(),
  finished_at  timestamptz(6),
  CONSTRAINT billing_sync_runs_trigger CHECK (trigger IN ('admin', 'nightly', 'webhook')),
  CONSTRAINT billing_sync_runs_status CHECK (status IN ('running', 'completed', 'failed'))
);
CREATE INDEX index_billing_sync_runs_on_mode ON billing_sync_runs (livemode, id);
COMMENT ON TABLE billing_sync_runs IS 'Tedix 2.0: every reading of the Stripe catalogue (db/changes/031)';

CREATE TABLE billing_events (
  id                bigserial      PRIMARY KEY,
  stripe_event_id   varchar(255)   NOT NULL,
  livemode          boolean        NOT NULL,
  type              varchar(100)   NOT NULL,
  object_id         varchar(255),
  api_version       varchar(40),
  stripe_created_at timestamptz(6),
  status            varchar(20)    NOT NULL DEFAULT 'received',
  attempts          integer        NOT NULL DEFAULT 0,
  last_error        varchar(500),
  received_at       timestamptz(6) NOT NULL DEFAULT now(),
  processed_at      timestamptz(6),
  CONSTRAINT billing_events_status CHECK (status IN ('received', 'processed', 'ignored', 'failed'))
);
CREATE UNIQUE INDEX index_billing_events_once ON billing_events (stripe_event_id);
CREATE INDEX index_billing_events_waiting ON billing_events (id) WHERE status = 'received';
COMMENT ON TABLE billing_events IS 'Tedix 2.0: the Stripe messages received, each once, without their contents (db/changes/031)';

COMMIT;
