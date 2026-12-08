-- 008 Undo: drops puzzle_mix_session_items and the six puzzle_mix_sessions columns. Sessions and attempts
-- the 2.0 API created stay in puzzle_mix_sessions and puzzle_mix_attempts (Rails format); open ones can
-- no longer be resumed.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
-- Like up.sql, run it as the owner of puzzle_mix_sessions.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE puzzle_mix_session_items;
ALTER TABLE puzzle_mix_sessions
  DROP COLUMN flow_version,
  DROP COLUMN language_id,
  DROP COLUMN last_activity_at,
  DROP COLUMN ended_reason,
  DROP COLUMN target_correct,
  DROP COLUMN question_count;
COMMIT;
