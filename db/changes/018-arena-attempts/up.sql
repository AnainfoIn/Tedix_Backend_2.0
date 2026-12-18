-- 018 Periodic Arena and Special Arena: up to 3 attempts per campaign, leagues, and the results built by the 2.0 API.
-- @requires 014 (campaigns.question_plan, index_arena_sessions_one_per_campaign)
--
-- arena_sessions: three columns and three indexes.
--   attempt_number  1, 2 or 3: which attempt of the campaign this session is. Existing campaign sessions (Rails ones
--                   included) are numbered in the order they were made; every other session keeps the default 1.
--   score_xp        the attempt's score: the XP of its answers, without boosts (the sum of arena_attempts.xp_earned).
--   score_seconds   the attempt's ranking time: the active time used up to its last finished question, paused time not
--                   counted (0 to 300); for old Rails sessions (no per-question time) from the start to the last answer.
--                   Both are filled for the existing campaign sessions.
--   index_arena_sessions_one_per_campaign (014: one 2.0 session per student and campaign) is REPLACED by
--   index_arena_sessions_campaign_attempt (one 2.0 session per student, campaign and attempt number) and
--   index_arena_sessions_one_open_attempt (one 2.0 attempt in progress per student and campaign); a check keeps the number
--   of 2.0 campaign sessions between 1 and 3.
-- campaign_leaderboards: four nullable columns, the official result of each student: the best attempt (arena_session_id),
--   its time, the league (challenger, elite, legend) and how many attempts were used. Rails ignores them.
-- campaigns.results_version: 2 = the 2.0 API builds this campaign's results when it ends (closing, leaderboard, winners,
--   prizes). New campaigns get 2. Campaigns that already ended or were closed keep NULL: nothing is built for them.
--
-- NOT only additive: one index is dropped. No row is deleted, no existing column changes. The API code before this change
-- keeps working after it (one attempt per campaign, attempt number 1). The new code answers NEEDS_DB_CHANGE until it is applied.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of arena_sessions, campaigns and campaign_leaderboards (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'arena_sessions' AND column_name = 'attempt_number') THEN
    RAISE EXCEPTION 'arena_sessions.attempt_number already exists: change 018 was already applied';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'campaigns' AND column_name = 'question_plan') THEN
    RAISE EXCEPTION 'campaigns.question_plan is missing: apply change 014 first';
  END IF;
END $$;

ALTER TABLE arena_sessions
  ADD COLUMN attempt_number smallint NOT NULL DEFAULT 1,
  ADD COLUMN score_xp       integer  NOT NULL DEFAULT 0,
  ADD COLUMN score_seconds  integer  NOT NULL DEFAULT 0;

UPDATE arena_sessions s
   SET attempt_number = n.attempt_number, score_xp = n.score_xp, score_seconds = n.score_seconds
  FROM (
    SELECT x.id,
           LEAST(32767, ROW_NUMBER() OVER (PARTITION BY x.account_id, x.campaign_id ORDER BY x.id))::smallint AS attempt_number,
           COALESCE(a.xp, 0)::int AS score_xp,
           CASE WHEN x.flow_version = 2
                THEN COALESCE(LEAST(300, i.active), 0)
                ELSE COALESCE(LEAST(300, GREATEST(0, ROUND(EXTRACT(EPOCH FROM (a.last_at - x.started_at))))), 0) END::int AS score_seconds
      FROM arena_sessions x
      LEFT JOIN (SELECT arena_session_id, SUM(xp_earned) AS xp, MAX(created_at) AS last_at FROM arena_attempts GROUP BY arena_session_id) a
        ON a.arena_session_id = x.id
      LEFT JOIN (SELECT arena_session_id, SUM(time_spent_seconds) FILTER (WHERE state IN ('correct', 'solution', 'skipped')) AS active
                   FROM arena_session_items GROUP BY arena_session_id) i
        ON i.arena_session_id = x.id
     WHERE x.campaign_id IS NOT NULL) n
 WHERE n.id = s.id;

ALTER TABLE arena_sessions ADD CONSTRAINT arena_sessions_attempt_number
  CHECK (flow_version IS DISTINCT FROM 2 OR campaign_id IS NULL OR attempt_number BETWEEN 1 AND 3);

DROP INDEX index_arena_sessions_one_per_campaign;
CREATE UNIQUE INDEX index_arena_sessions_campaign_attempt ON arena_sessions (account_id, campaign_id, attempt_number)
  WHERE campaign_id IS NOT NULL AND flow_version = 2;
CREATE UNIQUE INDEX index_arena_sessions_one_open_attempt ON arena_sessions (account_id, campaign_id)
  WHERE campaign_id IS NOT NULL AND flow_version = 2 AND status = 0;
CREATE INDEX index_arena_sessions_campaign_ranking ON arena_sessions (campaign_id, account_id)
  WHERE campaign_id IS NOT NULL;

ALTER TABLE campaign_leaderboards
  ADD COLUMN arena_session_id bigint REFERENCES arena_sessions (id) ON DELETE SET NULL,
  ADD COLUMN time_seconds     integer,
  ADD COLUMN league           varchar(12) CHECK (league IN ('challenger', 'elite', 'legend')),
  ADD COLUMN attempts_used    smallint;

ALTER TABLE campaigns ADD COLUMN results_version smallint;
-- Drafts are included whatever their dates: they can still be given new ones.
UPDATE campaigns SET results_version = 2
 WHERE leaderboard_finalized IS NOT TRUE AND (status = 0 OR (status = 1 AND to_date > (now() AT TIME ZONE 'UTC')));
ALTER TABLE campaigns ALTER COLUMN results_version SET DEFAULT 2;

COMMENT ON COLUMN arena_sessions.attempt_number IS 'Tedix 2.0: the attempt of the campaign, 1 to 3 (db/changes/018)';
COMMENT ON COLUMN arena_sessions.score_xp IS 'Tedix 2.0: XP of the answers, without boosts (db/changes/018)';
COMMENT ON COLUMN arena_sessions.score_seconds IS 'Tedix 2.0: active time up to the last finished question, paused time not counted (db/changes/018)';
COMMENT ON COLUMN campaigns.results_version IS 'Tedix 2.0: 2 = results are built by the 2.0 API; NULL = ended before change 018 (db/changes/018)';
COMMIT;
