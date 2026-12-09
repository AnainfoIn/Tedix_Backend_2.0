-- 012 Undo: drops arena_session_items, the partial index and the five arena_sessions columns. Training runs and attempts the 2.0
-- API created stay in arena_sessions and arena_attempts (Rails format); open ones can no longer be resumed.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
-- Like up.sql, run it as the owner of arena_sessions.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE arena_session_items;
DROP INDEX index_arena_sessions_one_open_training_run;
ALTER TABLE arena_sessions
  DROP COLUMN flow_version,
  DROP COLUMN language_id,
  DROP COLUMN last_activity_at,
  DROP COLUMN ended_reason,
  DROP COLUMN paused_at;
COMMIT;
