-- 035 Price increases, and the answer of every subscriber.
-- @kind additive
-- @requires 034 (billing_disputes), 032 (billing_subscriptions), 031 (billing_prices)
--
--   billing_price_changes (a 2.0 table)  an increase that an admin started: from which price to which, how many days before the renewal the
--       subscribers are told, and what happens without an answer (the renewal goes off, or the old price stays).
--   billing_price_answers (a 2.0 table)  one row per subscriber and renewal: the exact text that was sent and when, the answer, the exact
--       sentence agreed to and when, and what still has to be done in Stripe. This is the proof of the consent.
--
-- Additive: no existing table or value changes, nobody gains or loses Premium. Nothing is written to Stripe and no email is sent: that starts
-- only when an admin starts a price change.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the user who ran 031 and 032. Then the GRANTs of docs/DB_CHANGES.md, 035, when the API has another user. Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.billing_disputes') IS NULL THEN
    RAISE EXCEPTION 'change 034 must be applied first';
  END IF;
  IF to_regclass('public.billing_price_changes') IS NOT NULL OR to_regclass('public.billing_price_answers') IS NOT NULL THEN
    RAISE EXCEPTION 'billing_price_changes or billing_price_answers already exists: change 035 was already applied';
  END IF;
END $$;

CREATE TABLE billing_price_changes (
  id             bigserial      PRIMARY KEY,
  livemode       boolean        NOT NULL,
  from_price_id  bigint         NOT NULL REFERENCES billing_prices (id),
  to_price_id    bigint         NOT NULL REFERENCES billing_prices (id),
  notice_days    integer        NOT NULL,
  -- Without a yes: end = the renewal goes off, nothing is charged; keep = the old price stays.
  no_answer      varchar(10)    NOT NULL,
  status         varchar(10)    NOT NULL DEFAULT 'running',
  started_by     bigint         NOT NULL,
  started_at     timestamptz(6) NOT NULL DEFAULT now(),
  stopped_by     bigint,
  stopped_at     timestamptz(6),
  CONSTRAINT billing_price_changes_prices CHECK (from_price_id <> to_price_id),
  CONSTRAINT billing_price_changes_notice CHECK (notice_days BETWEEN 30 AND 90),
  CONSTRAINT billing_price_changes_no_answer CHECK (no_answer IN ('end', 'keep')),
  CONSTRAINT billing_price_changes_status CHECK (status IN ('running', 'stopped') AND (status = 'stopped') = (stopped_at IS NOT NULL))
);
CREATE UNIQUE INDEX index_billing_price_changes_one_running ON billing_price_changes (from_price_id) WHERE status = 'running';
COMMENT ON TABLE billing_price_changes IS 'Tedix 2.0: the price increases for existing subscribers (db/changes/035)';

CREATE TABLE billing_price_answers (
  id               bigserial      PRIMARY KEY,
  change_id        bigint         NOT NULL REFERENCES billing_price_changes (id),
  subscription_id  bigint         NOT NULL REFERENCES billing_subscriptions (id),
  -- preparing: the email is not sent yet; asked; accepted; declined; no_answer: the time to answer is over; missed: not told or not done in
  -- time, so this renewal kept the old price; stopped: the admin stopped the change first; ended: the subscription was over first.
  status           varchar(20)    NOT NULL DEFAULT 'preparing',
  -- The renewal this is about: the end of the paid period when the subscriber was told.
  effective_at     timestamptz(6) NOT NULL,
  answer_by        timestamptz(6) NOT NULL,
  -- What was sent and agreed to, word for word. Amounts in the smallest unit of the currency.
  old_amount       bigint         NOT NULL,
  new_amount       bigint         NOT NULL,
  currency         varchar(3)     NOT NULL,
  language         varchar(10)    NOT NULL,
  notice_text      text           NOT NULL,
  statement        text           NOT NULL,
  notice_tried_at  timestamptz(6) NOT NULL DEFAULT now(),
  notice_sent_at   timestamptz(6),
  reminder_14_at   timestamptz(6),
  reminder_3_at    timestamptz(6),
  answered_at      timestamptz(6),
  accepted_at      timestamptz(6),
  -- What Stripe still has to do (price-change.service.ts); empty: nothing. Tried again until it is done or the renewal is over.
  stripe_todo      varchar(20),
  stripe_done_at   timestamptz(6),
  last_error       varchar(300),
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  updated_at       timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT billing_price_answers_status CHECK (status IN ('preparing', 'asked', 'accepted', 'declined', 'no_answer', 'missed', 'stopped', 'ended')),
  CONSTRAINT billing_price_answers_todo CHECK (stripe_todo IN ('price', 'price_and_renew', 'back', 'back_and_stop', 'stop')),
  -- Nobody is asked, and nobody can agree, before the notice was sent.
  CONSTRAINT billing_price_answers_sent CHECK (status NOT IN ('asked', 'accepted', 'declined', 'no_answer') OR notice_sent_at IS NOT NULL),
  CONSTRAINT billing_price_answers_accepted CHECK (status <> 'accepted' OR accepted_at IS NOT NULL),
  CONSTRAINT billing_price_answers_increase CHECK (new_amount > old_amount AND old_amount > 0)
);
CREATE UNIQUE INDEX index_billing_price_answers_once ON billing_price_answers (change_id, subscription_id, effective_at);
CREATE INDEX index_billing_price_answers_on_subscription ON billing_price_answers (subscription_id);
CREATE INDEX index_billing_price_answers_open ON billing_price_answers (status, effective_at) WHERE status IN ('preparing', 'asked');
CREATE INDEX index_billing_price_answers_todo ON billing_price_answers (id) WHERE stripe_todo IS NOT NULL;
COMMENT ON TABLE billing_price_answers IS 'Tedix 2.0: what every subscriber was told about a higher price, and the answer (db/changes/035)';

COMMIT;
