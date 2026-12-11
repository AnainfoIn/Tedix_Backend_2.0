-- 014 Undo: drops campaigns.question_plan / question_plan_at and the one-session-per-campaign index.
-- Sessions and attempts the 2.0 API created stay in arena_sessions / arena_attempts / arena_session_items (Rails format);
-- open ones can no longer be resumed. Run it as the owner of campaigns and arena_sessions.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP INDEX index_arena_sessions_one_per_campaign;
ALTER TABLE campaigns
  DROP COLUMN question_plan,
  DROP COLUMN question_plan_at;
COMMIT;
