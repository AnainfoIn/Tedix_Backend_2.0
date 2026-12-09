-- 012 Training Arena: frozen questions per training run, played and graded by the 2.0 API.
-- @kind additive
-- @requires 007 (content_versions)
--
-- arena_session_items: one row per question of a training run (15; a Template can come back with other values): the lesson, micro lesson
--   and exercise, its frozen content version, the seed of its template values, state, attempts, retries (counted
--   by the server), hint used, step progress, final answer, XP, the Rails arena_attempts row, time spent.
-- arena_sessions: a partial unique index (one 2.0 training run in progress per student and unit) and five nullable
--   columns (Rails ignores them): flow version (2 = created by the 2.0 API), session language, last activity (the
--   server's time mark), why it ended, and when it was paused. The 10 correct answers, the 15 questions, the
--   5-minute limit and the joining XP are rules of the flow (or read from the XP events, as Rails does): not stored.
-- New table and nullable columns only: no existing row is changed or deleted. Rails keeps reading arena_sessions
-- and arena_attempts as before (the 2.0 API writes them in the Rails format, arena_type training), so Shadows,
-- monthly rewards, campaign arenas, reports and the subject tier worker keep working.
-- Independent of 008, 009, 010 and 011.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of arena_sessions (ALTER TABLE needs the owner; check-before.sql says who).
-- Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.arena_session_items') IS NOT NULL THEN
    RAISE EXCEPTION 'arena_session_items already exists: change 012 was already applied';
  END IF;
  IF to_regclass('public.content_versions') IS NULL THEN
    RAISE EXCEPTION 'content_versions is missing: apply change 007 first';
  END IF;
  IF to_regclass('public.arena_sessions') IS NULL OR to_regclass('public.arena_attempts') IS NULL THEN
    RAISE EXCEPTION 'arena_sessions or arena_attempts is missing';
  END IF;
END $$;

CREATE TABLE arena_session_items (
  id                      bigserial PRIMARY KEY,
  arena_session_id        bigint      NOT NULL REFERENCES arena_sessions (id) ON DELETE CASCADE,
  position                smallint    NOT NULL,
  lesson_id               bigint      NOT NULL,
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
  arena_attempt_id        bigint      REFERENCES arena_attempts (id) ON DELETE SET NULL,
  time_spent_seconds      integer     NOT NULL DEFAULT 0,
  last_request_id         uuid,
  last_response           jsonb,
  first_answered_at       timestamptz,
  closed_at               timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT arena_session_items_position UNIQUE (arena_session_id, position)
);
-- The API names the current question by its exercise id; a Template can be asked more than once in a run
-- (other values each time), so this index is not unique.
CREATE INDEX index_arena_session_items_on_exercise ON arena_session_items (arena_session_id, exercise_id);
CREATE INDEX index_arena_session_items_on_version ON arena_session_items (content_version_id);
-- Rails deletes arena_attempts one by one (session dependent: :destroy): without this index each delete would
-- scan arena_session_items to clear arena_attempt_id (ON DELETE SET NULL).
CREATE INDEX index_arena_session_items_on_attempt ON arena_session_items (arena_attempt_id) WHERE arena_attempt_id IS NOT NULL;

ALTER TABLE arena_sessions
  ADD COLUMN flow_version     smallint,
  ADD COLUMN language_id      bigint,
  ADD COLUMN last_activity_at timestamp(6) without time zone,
  ADD COLUMN ended_reason     varchar(24),
  ADD COLUMN paused_at        timestamp(6) without time zone;

-- One 2.0 training run in progress per student and unit (several units can each have one). Rails rows
-- (flow_version NULL) and campaign arenas are outside this partial index; no existing row matches it.
CREATE UNIQUE INDEX index_arena_sessions_one_open_training_run ON arena_sessions (account_id, unit_id)
  WHERE arena_type = 0 AND campaign_id IS NULL AND status = 0 AND flow_version = 2;

COMMENT ON TABLE arena_session_items IS 'Tedix 2.0 Training Arena: one row per question per training arena session (db/changes/012)';
COMMIT;
