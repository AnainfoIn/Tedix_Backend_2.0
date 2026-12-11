-- 014 Periodic Arena and Special Arena: the 20 questions of a campaign, frozen for every student, played and graded by the 2.0 API.
-- @kind additive
-- @requires 012 (arena_session_items, arena_sessions.flow_version...)
--
-- campaigns: two nullable columns (Rails ignores them):
--   question_plan     the campaign's 20 questions, the same for every student, in their order: each slot's exercise, lesson,
--                     micro lesson and whether it is a Challenge exercise or an extra question of a Template (jsonb, written
--                     by the 2.0 admin when the campaign is saved or published, or by the API at the first session of a
--                     campaign that has none, e.g. one published by Rails). A Template slot draws its values per session.
--   question_plan_at  when it was frozen.
-- arena_sessions: a partial unique index, one 2.0 session per student and campaign (Rails allowed one by validation only).
--   Rails rows (flow_version NULL) and training runs are outside it; no existing row matches it.
-- Campaign sessions reuse arena_session_items (012) for their questions and are written in the Rails format
-- (arena_sessions with arena_type periodic/special and campaign_id, arena_attempts), so the Rails leaderboard build,
-- reward distribution and the auto-close job keep working.
-- New nullable columns and an index only: no existing row is changed or deleted.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of campaigns and arena_sessions (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'campaigns' AND column_name = 'question_plan') THEN
    RAISE EXCEPTION 'campaigns.question_plan already exists: change 014 was already applied';
  END IF;
  IF to_regclass('public.arena_session_items') IS NULL THEN
    RAISE EXCEPTION 'arena_session_items is missing: apply change 012 first';
  END IF;
END $$;

ALTER TABLE campaigns
  ADD COLUMN question_plan    jsonb,
  ADD COLUMN question_plan_at timestamp(6) without time zone;

CREATE UNIQUE INDEX index_arena_sessions_one_per_campaign ON arena_sessions (account_id, campaign_id)
  WHERE campaign_id IS NOT NULL AND flow_version = 2;

COMMENT ON COLUMN campaigns.question_plan IS 'Tedix 2.0: the campaign''s frozen questions (db/changes/014)';
COMMIT;
