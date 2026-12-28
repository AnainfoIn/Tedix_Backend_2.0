-- 037 Undo: drops the five indexes and the eight columns. Every row stays (its text, stars and XP), without its flow, session,
-- exercise and status. The XP event rows up.sql may have added are kept (Rails uses them). Restart the API afterwards.
-- Afterwards the rows of the 2.0 app look like rows of the previous app: applying up.sql again does not bring the columns' values back.
-- Run it as the owner of the three tables.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP INDEX index_report_problems_one_per_exercise;
DROP INDEX index_report_problems_one_per_micro_lesson;
DROP INDEX index_report_problems_one_per_lesson;
DROP INDEX index_ratings_one_per_session;
DROP INDEX index_feedback_records_one_per_session;
ALTER TABLE bx_block_request_management_report_problems
  DROP COLUMN flow,
  DROP COLUMN session_id,
  DROP COLUMN exercise_id,
  DROP COLUMN status;
ALTER TABLE ratings DROP COLUMN flow, DROP COLUMN session_id;
ALTER TABLE feedback_records DROP COLUMN flow, DROP COLUMN session_id;
COMMIT;
