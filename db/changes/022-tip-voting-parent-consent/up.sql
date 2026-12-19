-- 022 TIP voting and parent consent.
-- @kind additive
-- @requires nothing (tip_competitions, tip_submissions and tip_competition_reward_allocations are Rails tables)
--
-- TIP competitions with a voting window (the 2.0 app API /api/v1/tip-competitions, the 2.0 admin):
--   tip_competitions.voting_start_date, voting_end_date   the voting window (UTC wall clock, as the other Rails dates).
--       Both empty: an old competition, which keeps the admin-review flow. Students vote after submissions end.
--   tip_submissions.upload_count   how many times the entry's file was uploaded (1 to 3: the first one and two
--       replacements); Rails' rows get 1. submitted_at stays the first upload (the tie-break of the ranking).
--   tip_submissions.replaced_at    the last replacement.
--   tip_votes (a 2.0 table)        one row per voter and entry: each voter picks 3 entries of a competition (fewer when
--       the competition has fewer other entries), replaced together until voting ends. Unique (account, entry).
--   tip_competition_reward_allocations.opened_at   when the student opened the prize in the app (the prize chest).
-- Parent consent (physical prizes are sent only after a parent agrees):
--   parent_consents (a 2.0 table)  one row per student: the parent's email and phone, pending / accepted / declined, and
--       the hash of the link emailed to the parent. Accepting also sets bx_block_profile_profiles.parent_verified (Rails).
--
-- Additive: new columns (nullable, or with a default for Rails' rows), new tables and indexes. No row is changed.
-- Rails ignores the new columns and tables.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of tip_competitions, tip_submissions and tip_competition_reward_allocations, with CREATE on the
-- schema (check-before.sql says who). Then let the API's user use the two new tables (docs/DB_CHANGES.md, 022). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.tip_votes') IS NOT NULL THEN
    RAISE EXCEPTION 'tip_votes already exists: change 022 was already applied';
  END IF;
  IF to_regclass('public.parent_consents') IS NOT NULL THEN
    RAISE EXCEPTION 'parent_consents already exists: change 022 was already applied';
  END IF;
END $$;

ALTER TABLE tip_competitions
  ADD COLUMN voting_start_date timestamp(6) without time zone,
  ADD COLUMN voting_end_date timestamp(6) without time zone;
ALTER TABLE tip_competitions ADD CONSTRAINT tip_competitions_voting_window
  CHECK ((voting_start_date IS NULL) = (voting_end_date IS NULL) AND (voting_end_date IS NULL OR voting_end_date >= voting_start_date));

ALTER TABLE tip_submissions
  ADD COLUMN upload_count smallint NOT NULL DEFAULT 1,
  ADD COLUMN replaced_at timestamp(6) without time zone;
ALTER TABLE tip_submissions ADD CONSTRAINT tip_submissions_upload_count CHECK (upload_count BETWEEN 1 AND 3);

ALTER TABLE tip_competition_reward_allocations ADD COLUMN opened_at timestamp(6) without time zone;

CREATE TABLE tip_votes (
  id                  bigserial    PRIMARY KEY,
  tip_competition_id  bigint       NOT NULL REFERENCES tip_competitions (id) ON DELETE CASCADE,
  tip_submission_id   bigint       NOT NULL REFERENCES tip_submissions (id) ON DELETE CASCADE,
  account_id          bigint       NOT NULL,
  created_at          timestamp(6) without time zone NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT tip_votes_one_per_entry UNIQUE (account_id, tip_submission_id)
);
CREATE INDEX index_tip_votes_on_competition_and_account ON tip_votes (tip_competition_id, account_id);
CREATE INDEX index_tip_votes_on_submission ON tip_votes (tip_submission_id);
COMMENT ON TABLE tip_votes IS 'Tedix 2.0: TIP votes, 3 entries per voter and competition (db/changes/022)';

CREATE TABLE parent_consents (
  id                bigserial    PRIMARY KEY,
  account_id        bigint       NOT NULL UNIQUE REFERENCES accounts (id) ON DELETE CASCADE,
  parent_email      varchar(60)  NOT NULL,
  parent_phone      varchar(20),
  status            varchar(16)  NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  token_hash        varchar(64)  UNIQUE,
  token_expires_at  timestamp(6) without time zone,
  requested_at      timestamp(6) without time zone NOT NULL,
  decided_at        timestamp(6) without time zone,
  created_at        timestamp(6) without time zone NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  updated_at        timestamp(6) without time zone NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);
COMMENT ON TABLE parent_consents IS 'Tedix 2.0: a parent''s consent for physical prizes, asked by email link (db/changes/022)';

COMMIT;
