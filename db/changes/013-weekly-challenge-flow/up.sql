-- 013 Weekly Challenge: frozen exercises per session, played and graded by the 2.0 API.
-- @kind additive
-- @requires 007 (content_versions), 010 (weekly_challenges.exercise_ids)
--
-- weekly_challenge_session_items: one row per exercise of a student's Weekly Challenge session (the exercises the
--   admin picked, in their order, frozen at start): the lesson, micro lesson and exercise, its frozen content version,
--   the seed of its template values, state, attempts, retries (counted by the server), hint used, step progress,
--   final answer, XP, the Rails weekly_challenge_attempts row, time spent.
-- weekly_challenge_sessions: five nullable columns (Rails ignores them): flow version (2 = created by the 2.0 API),
--   session language, last activity (the server's time mark), why it ended (completed, exited, time_limit,
--   window_ended, challenge_closed), and when it was paused; and a partial unique index: one 2.0 session per student
--   and challenge (Rails rows, flow_version NULL, stay outside it; the API also refuses a second session when a
--   Rails one exists). The 5 minutes, the live window and the monthly Shadow rule are rules of the flow: not stored.
-- New table, nullable columns and an index only: no existing row is changed or deleted. Rails keeps reading
-- weekly_challenge_sessions and weekly_challenge_attempts (the 2.0 API writes them in the Rails format), so monthly
-- winners (finest_weekly_challenger), the profile report and Shadows keep working.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of weekly_challenge_sessions (ALTER TABLE needs the owner; check-before.sql says who).
-- Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.weekly_challenge_session_items') IS NOT NULL THEN
    RAISE EXCEPTION 'weekly_challenge_session_items already exists: change 013 was already applied';
  END IF;
  IF to_regclass('public.content_versions') IS NULL THEN
    RAISE EXCEPTION 'content_versions is missing: apply change 007 first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'weekly_challenges' AND column_name = 'exercise_ids') THEN
    RAISE EXCEPTION 'weekly_challenges.exercise_ids is missing: apply change 010 first';
  END IF;
  IF to_regclass('public.weekly_challenge_sessions') IS NULL OR to_regclass('public.weekly_challenge_attempts') IS NULL THEN
    RAISE EXCEPTION 'weekly_challenge_sessions or weekly_challenge_attempts is missing';
  END IF;
END $$;

CREATE TABLE weekly_challenge_session_items (
  id                          bigserial PRIMARY KEY,
  weekly_challenge_session_id bigint      NOT NULL REFERENCES weekly_challenge_sessions (id) ON DELETE CASCADE,
  position                    smallint    NOT NULL,
  lesson_id                   bigint      NOT NULL,
  micro_lesson_id             bigint      NOT NULL,
  exercise_id                 bigint      NOT NULL,
  content_version_id          bigint      NOT NULL REFERENCES content_versions (id),
  seed                        integer     NOT NULL,
  generated                   jsonb,
  state                       varchar(16) NOT NULL DEFAULT 'pending'
                              CHECK (state IN ('pending', 'retrying', 'correct', 'solution', 'skipped')),
  attempts                    smallint    NOT NULL DEFAULT 0,
  retry_count                 smallint    NOT NULL DEFAULT 0,
  hint_used                   boolean     NOT NULL DEFAULT false,
  step_progress               jsonb,
  final_answer                jsonb,
  final_correct               boolean,
  xp_awarded                  integer     NOT NULL DEFAULT 0,
  accounts_event_point_id     bigint,
  weekly_challenge_attempt_id bigint      REFERENCES weekly_challenge_attempts (id) ON DELETE SET NULL,
  time_spent_seconds          integer     NOT NULL DEFAULT 0,
  last_request_id             uuid,
  last_response               jsonb,
  first_answered_at           timestamptz,
  closed_at                   timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT weekly_challenge_session_items_position UNIQUE (weekly_challenge_session_id, position)
);
CREATE INDEX index_weekly_challenge_session_items_on_exercise ON weekly_challenge_session_items (weekly_challenge_session_id, exercise_id);
CREATE INDEX index_weekly_challenge_session_items_on_version ON weekly_challenge_session_items (content_version_id);
-- Rails deletes attempts one by one (session dependent: :destroy): without it each delete would scan the items.
CREATE INDEX index_weekly_challenge_session_items_on_attempt ON weekly_challenge_session_items (weekly_challenge_attempt_id)
  WHERE weekly_challenge_attempt_id IS NOT NULL;

ALTER TABLE weekly_challenge_sessions
  ADD COLUMN flow_version     smallint,
  ADD COLUMN language_id      bigint,
  ADD COLUMN last_activity_at timestamp(6) without time zone,
  ADD COLUMN ended_reason     varchar(24),
  ADD COLUMN paused_at        timestamp(6) without time zone;

-- One 2.0 session per student and challenge: a student attempts a challenge once. No existing row matches it.
CREATE UNIQUE INDEX index_weekly_challenge_sessions_one_per_student ON weekly_challenge_sessions (account_id, weekly_challenge_id)
  WHERE flow_version = 2;
-- The monthly progress reads a student's completed sessions.
CREATE INDEX index_weekly_challenge_sessions_on_account_status ON weekly_challenge_sessions (account_id, status);

COMMENT ON TABLE weekly_challenge_session_items IS 'Tedix 2.0 Weekly Challenge: one row per exercise per weekly challenge session (db/changes/013)';
COMMIT;
