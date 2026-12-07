-- 007 Undo: drops the lesson flow tables and the five lesson_sessions columns. Sessions the 2.0 API
-- created stay in lesson_sessions and lesson_attempts (Rails format); open ones can no longer be resumed.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
-- Like up.sql, run it as the owner of lesson_sessions (ALTER TABLE ... DROP COLUMN needs the owner).
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE lesson_session_items;
DROP TABLE content_versions;
ALTER TABLE lesson_sessions
  DROP COLUMN language_id,
  DROP COLUMN last_activity_at,
  DROP COLUMN ended_reason,
  DROP COLUMN flow_version,
  DROP COLUMN micro_lesson_versions;
COMMIT;
