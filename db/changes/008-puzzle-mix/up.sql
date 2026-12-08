-- 008 Puzzle Mix: frozen questions per Puzzle Mix session, played and graded by the 2.0 API.
-- @kind additive
-- @requires 007 (content_versions)
--
-- puzzle_mix_session_items: one row per question of a session (10 at most, each exercise once): the exercise, its frozen
--   content version, the seed of its template values, state, attempts, retries (counted by the server),
--   hint used, step progress, final answer, XP, the Rails puzzle_mix_attempts row, time spent.
-- puzzle_mix_sessions: six nullable columns (Rails ignores them): flow version (2 = created by the 2.0
--   API), session language, last activity, why it ended, correct answers needed, questions in the set.
-- New table and nullable columns only: no existing row is changed or deleted. Rails keeps reading
-- puzzle_mix_sessions and puzzle_mix_attempts as before (the 2.0 API writes them in the Rails format),
-- so Shadows, analytics, monthly winners and the profile report keep working.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of puzzle_mix_sessions (ALTER TABLE needs the owner; check-before.sql says who).
-- Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.puzzle_mix_session_items') IS NOT NULL THEN
    RAISE EXCEPTION 'puzzle_mix_session_items already exists: change 008 was already applied';
  END IF;
  IF to_regclass('public.content_versions') IS NULL THEN
    RAISE EXCEPTION 'content_versions is missing: apply change 007 first';
  END IF;
  IF to_regclass('public.puzzle_mix_sessions') IS NULL OR to_regclass('public.puzzle_mix_attempts') IS NULL THEN
    RAISE EXCEPTION 'puzzle_mix_sessions or puzzle_mix_attempts is missing';
  END IF;
END $$;

CREATE TABLE puzzle_mix_session_items (
  id                      bigserial PRIMARY KEY,
  puzzle_mix_session_id   bigint      NOT NULL REFERENCES puzzle_mix_sessions (id) ON DELETE CASCADE,
  position                smallint    NOT NULL,
  micro_lesson_id         bigint      NOT NULL,
  exercise_id             bigint      NOT NULL,
  content_version_id      bigint      NOT NULL REFERENCES content_versions (id),
  seed                    integer     NOT NULL,
  generated               jsonb,
  state                   varchar(16) NOT NULL DEFAULT 'pending'
                          CHECK (state IN ('pending', 'retrying', 'correct', 'solution', 'skipped')),
  attempts                smallint    NOT NULL DEFAULT 0,
  retry_count             smallint    NOT NULL DEFAULT 0,
  hint_used               boolean     NOT NULL DEFAULT false,
  step_progress           jsonb,
  final_answer            jsonb,
  final_correct           boolean,
  xp_awarded              integer     NOT NULL DEFAULT 0,
  accounts_event_point_id bigint,
  puzzle_mix_attempt_id   bigint      REFERENCES puzzle_mix_attempts (id) ON DELETE SET NULL,
  time_spent_seconds      integer     NOT NULL DEFAULT 0,
  last_request_id         uuid,
  last_response           jsonb,
  first_answered_at       timestamptz,
  closed_at               timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT puzzle_mix_session_items_position UNIQUE (puzzle_mix_session_id, position),
  -- Each exercise once per run: the API names a question by its exercise id (as the lesson flow).
  CONSTRAINT puzzle_mix_session_items_exercise UNIQUE (puzzle_mix_session_id, exercise_id)
);
CREATE INDEX index_puzzle_mix_session_items_on_version ON puzzle_mix_session_items (content_version_id);
-- Rails deletes puzzle_mix_attempts one by one (session dependent: :destroy): without this index each
-- delete would scan puzzle_mix_session_items to clear puzzle_mix_attempt_id (ON DELETE SET NULL).
CREATE INDEX index_puzzle_mix_session_items_on_attempt ON puzzle_mix_session_items (puzzle_mix_attempt_id) WHERE puzzle_mix_attempt_id IS NOT NULL;

ALTER TABLE puzzle_mix_sessions
  ADD COLUMN flow_version     smallint,
  ADD COLUMN language_id      bigint,
  ADD COLUMN last_activity_at timestamp(6) without time zone,
  ADD COLUMN ended_reason     varchar(24),
  ADD COLUMN target_correct   smallint,
  ADD COLUMN question_count   smallint;

COMMENT ON TABLE puzzle_mix_session_items IS 'Tedix 2.0 Puzzle Mix: one row per question per Puzzle Mix session (db/changes/008)';
COMMIT;
