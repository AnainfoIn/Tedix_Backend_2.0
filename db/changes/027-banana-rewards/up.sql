-- 027 Banana Rewards: avatar accessories and the bananas students win after lessons.
-- @kind additive
-- @requires nothing (accounts and lesson_sessions are Rails tables)
--
--   avatar_accessories (a 2.0 table)  what an admin creates (Rewards > Banana Rewards): glasses, a hat... Its two images are
--       Active Storage attachments of record_type 'AvatarAccessory': image (JPG / PNG, for the Collection) and overlay_image
--       (transparent SVG / PNG, laid on the base avatar). overlay_*: where, in % of the base avatar. Names are unique, whatever
--       the case. The base avatar itself is a file of the API (app-api/banana-rewards/assets/base-avatar.svg), not a row.
--   banana_rewards (a 2.0 table)      one row per banana shown after a completed lesson. Open: neither claimed nor expired.
--       Claimed: accessory_id and claimed_at; it is the record that the student owns the accessory (worn: on the avatar now).
--       Expired: ignored until the student's next completed lesson.
-- The database keeps the rules: one banana per lesson session, one open banana per student, an accessory once per student,
-- one worn accessory per student, and an accessory somebody owns cannot be deleted.
--
-- Additive: two new tables. No existing table or row is changed. Rails does not see them; its own banana columns on accounts
-- (lesson_completion_counter, banana_reveal_threshold, selected_banana_reward) are neither read nor written.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of accounts and lesson_sessions (foreign keys), with CREATE on the schema (check-before.sql says who).
-- Then let the API's user use the two new tables (docs/DB_CHANGES.md, 027). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.avatar_accessories') IS NOT NULL OR to_regclass('public.banana_rewards') IS NOT NULL THEN
    RAISE EXCEPTION 'avatar_accessories or banana_rewards already exists: change 027 was already applied';
  END IF;
END $$;

CREATE TABLE avatar_accessories (
  id          bigserial     PRIMARY KEY,
  name        varchar(100)  NOT NULL,
  label       varchar(30),
  active      boolean       NOT NULL DEFAULT true,
  position    integer       NOT NULL DEFAULT 0,
  -- The overlay on the base avatar: its centre (% of the avatar's width and height), its width (% of the avatar's width; the
  -- height follows the picture) and its rotation in degrees, clockwise. The defaults fit an overlay drawn on the avatar's canvas.
  overlay_x         numeric(6,2)  NOT NULL DEFAULT 50,
  overlay_y         numeric(6,2)  NOT NULL DEFAULT 50,
  overlay_width     numeric(6,2)  NOT NULL DEFAULT 100,
  overlay_rotation  numeric(6,2)  NOT NULL DEFAULT 0,
  -- With time zone: written by the admin panel, whatever the time zone of the database (the first count of lessons starts here).
  created_at  timestamptz(6) NOT NULL DEFAULT now(),
  updated_at  timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT avatar_accessories_overlay CHECK (overlay_x BETWEEN -50 AND 150 AND overlay_y BETWEEN -50 AND 150
    AND overlay_width BETWEEN 5 AND 300 AND overlay_rotation BETWEEN -180 AND 180)
);
CREATE UNIQUE INDEX index_avatar_accessories_on_lower_name ON avatar_accessories (lower(name));
COMMENT ON TABLE avatar_accessories IS 'Tedix 2.0: avatar accessories won with Banana Rewards (db/changes/027)';

CREATE TABLE banana_rewards (
  id                 bigserial  PRIMARY KEY,
  account_id         bigint     NOT NULL REFERENCES accounts (id),
  lesson_session_id  bigint     REFERENCES lesson_sessions (id) ON DELETE SET NULL,
  accessory_id       bigint     REFERENCES avatar_accessories (id) ON DELETE RESTRICT,
  claimed_at         timestamp(6) without time zone,
  expired_at         timestamp(6) without time zone,
  worn               boolean    NOT NULL DEFAULT false,
  created_at         timestamp(6) without time zone NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  updated_at         timestamp(6) without time zone NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT banana_rewards_claim CHECK ((accessory_id IS NULL) = (claimed_at IS NULL)),
  CONSTRAINT banana_rewards_claimed_or_expired CHECK (claimed_at IS NULL OR expired_at IS NULL),
  CONSTRAINT banana_rewards_worn_is_claimed CHECK (NOT worn OR accessory_id IS NOT NULL)
);
CREATE UNIQUE INDEX index_banana_rewards_one_per_session ON banana_rewards (lesson_session_id);
CREATE UNIQUE INDEX index_banana_rewards_one_open ON banana_rewards (account_id) WHERE claimed_at IS NULL AND expired_at IS NULL;
CREATE UNIQUE INDEX index_banana_rewards_accessory_once ON banana_rewards (account_id, accessory_id) WHERE accessory_id IS NOT NULL;
CREATE UNIQUE INDEX index_banana_rewards_one_worn ON banana_rewards (account_id) WHERE worn;
CREATE INDEX index_banana_rewards_on_account_and_created_at ON banana_rewards (account_id, created_at);
CREATE INDEX index_banana_rewards_on_accessory ON banana_rewards (accessory_id);
COMMENT ON TABLE banana_rewards IS 'Tedix 2.0: one banana per row: open, claimed for an accessory, or expired (db/changes/027)';

COMMIT;
