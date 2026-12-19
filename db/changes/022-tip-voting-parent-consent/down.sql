-- 022 Undo: drops tip_votes and parent_consents (the votes and the parents' answers are lost) and the new columns.
-- bx_block_profile_profiles.parent_verified set by an accepted consent stays. The code works without 022, but restart the
-- API afterwards: it remembers that 022 was there.
-- Run it as the owner of the TIP tables.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE tip_votes;
DROP TABLE parent_consents;
ALTER TABLE tip_competition_reward_allocations DROP COLUMN opened_at;
ALTER TABLE tip_submissions DROP CONSTRAINT tip_submissions_upload_count;
ALTER TABLE tip_submissions DROP COLUMN upload_count, DROP COLUMN replaced_at;
ALTER TABLE tip_competitions DROP CONSTRAINT tip_competitions_voting_window;
ALTER TABLE tip_competitions DROP COLUMN voting_start_date, DROP COLUMN voting_end_date;
COMMIT;
