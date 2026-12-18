-- 021 Undo: drops the two indexes and the five columns. The share rows stay (Rails columns); the XP given stays.
-- The XP event rows up.sql may have added are kept (Rails uses them). Deploy the code before 021 first.
-- Run it as the owner of share_records.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP INDEX index_share_records_one_request;
DROP INDEX index_share_records_one_reward;
ALTER TABLE share_records
  DROP COLUMN request_id,
  DROP COLUMN flow,
  DROP COLUMN session_id,
  DROP COLUMN exercise_id,
  DROP COLUMN reward_key;
COMMIT;
