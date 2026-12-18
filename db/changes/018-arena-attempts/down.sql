-- 018 Undo: back to one 2.0 session per student and campaign. Refused once a student has a second attempt (nothing is
-- changed then). The leaderboards and prizes the 2.0 API built stay in campaign_leaderboards / campaign_reward_allocations
-- (Rails format); the league, time and best attempt of each leaderboard row are lost.
-- Deploy the code before 018 first: the new code answers NEEDS_DB_CHANGE without these columns.
-- Run it as the owner of arena_sessions, campaigns and campaign_leaderboards.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE arena_sessions IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM arena_sessions WHERE campaign_id IS NOT NULL AND flow_version = 2 GROUP BY account_id, campaign_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'students already have second attempts: change 018 cannot be undone without deleting them';
  END IF;
END $$;

ALTER TABLE campaigns DROP COLUMN results_version;
ALTER TABLE campaign_leaderboards
  DROP COLUMN arena_session_id,
  DROP COLUMN time_seconds,
  DROP COLUMN league,
  DROP COLUMN attempts_used;

DROP INDEX index_arena_sessions_campaign_attempt;
DROP INDEX index_arena_sessions_one_open_attempt;
DROP INDEX index_arena_sessions_campaign_ranking;
CREATE UNIQUE INDEX index_arena_sessions_one_per_campaign ON arena_sessions (account_id, campaign_id)
  WHERE campaign_id IS NOT NULL AND flow_version = 2;
ALTER TABLE arena_sessions
  DROP CONSTRAINT arena_sessions_attempt_number,
  DROP COLUMN attempt_number,
  DROP COLUMN score_xp,
  DROP COLUMN score_seconds;
COMMIT;
