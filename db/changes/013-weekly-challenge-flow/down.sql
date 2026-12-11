-- 013 Undo: drops weekly_challenge_session_items, the two indexes and the five weekly_challenge_sessions columns.
-- Sessions and attempts the 2.0 API created stay in weekly_challenge_sessions and weekly_challenge_attempts (Rails
-- format); open ones can no longer be resumed.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
-- Like up.sql, run it as the owner of weekly_challenge_sessions.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE weekly_challenge_session_items;
DROP INDEX index_weekly_challenge_sessions_one_per_student;
DROP INDEX index_weekly_challenge_sessions_on_account_status;
ALTER TABLE weekly_challenge_sessions
  DROP COLUMN flow_version,
  DROP COLUMN language_id,
  DROP COLUMN last_activity_at,
  DROP COLUMN ended_reason,
  DROP COLUMN paused_at;
COMMIT;
