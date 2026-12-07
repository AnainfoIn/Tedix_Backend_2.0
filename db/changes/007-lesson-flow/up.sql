-- 007 Lesson flow: frozen content versions and one row per exercise per lesson session.
-- @kind additive
--
-- content_versions: immutable content of an exercise or micro lesson in one language, with its answer
--   key. A session points at the versions current when it started; an admin edit makes a new version
--   for later sessions and never changes an old one. Shared by every session until the content changes.
-- lesson_session_items: one row per exercise per session: state, attempts, retries (counted by the
--   server), hint used, step progress, final answer and result, XP, frozen version, template values.
-- lesson_sessions: five nullable columns (Rails ignores them): session language, last activity (24-hour
--   expiry), why it ended, flow version (2 = created by the 2.0 API), frozen micro lesson versions.
-- New tables and nullable columns only: no existing row is changed or deleted. Rails keeps reading
-- lesson_sessions and lesson_attempts as before (the 2.0 API writes them in the Rails format).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of lesson_sessions (ALTER TABLE needs the owner; check-before.sql says who).
-- When that is not the API's database user, grant the API user access afterwards (docs/DB_CHANGES.md, 007).
-- Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.content_versions') IS NOT NULL THEN
    RAISE EXCEPTION 'content_versions already exists: change 007 was already applied';
  END IF;
  IF to_regclass('public.lesson_sessions') IS NULL OR to_regclass('public.lesson_attempts') IS NULL THEN
    RAISE EXCEPTION 'lesson_sessions or lesson_attempts is missing';
  END IF;
END $$;

CREATE TABLE content_versions (
  id            bigserial PRIMARY KEY,
  kind          varchar(16) NOT NULL CHECK (kind IN ('exercise', 'micro_lesson')),
  source_id     bigint      NOT NULL,
  language_id   bigint      NOT NULL,
  content_hash  char(64)    NOT NULL,
  format        smallint    NOT NULL DEFAULT 1,
  content       jsonb       NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_versions_unique UNIQUE (kind, source_id, language_id, content_hash)
);

CREATE TABLE lesson_session_items (
  id                      bigserial PRIMARY KEY,
  lesson_session_id       bigint      NOT NULL REFERENCES lesson_sessions (id) ON DELETE CASCADE,
  position                smallint    NOT NULL,
  micro_lesson_id         bigint      NOT NULL,
  exercise_id             bigint      NOT NULL,
  content_version_id      bigint      NOT NULL REFERENCES content_versions (id),
  seed                    integer     NOT NULL,
  generated               jsonb,
  gradable                boolean     NOT NULL DEFAULT true,
  state                   varchar(16) NOT NULL DEFAULT 'pending'
                          CHECK (state IN ('pending', 'retrying', 'correct', 'solution', 'skipped', 'revealed')),
  attempts                smallint    NOT NULL DEFAULT 0,
  retry_count             smallint    NOT NULL DEFAULT 0,
  hint_used               boolean     NOT NULL DEFAULT false,
  step_progress           jsonb,
  final_answer            jsonb,
  final_correct           boolean,
  xp_awarded              integer     NOT NULL DEFAULT 0,
  accounts_event_point_id bigint,
  lesson_attempt_id       bigint      REFERENCES lesson_attempts (id) ON DELETE SET NULL,
  time_spent_seconds      integer     NOT NULL DEFAULT 0,
  last_request_id         uuid,
  last_response           jsonb,
  first_answered_at       timestamptz,
  closed_at               timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lesson_session_items_exercise UNIQUE (lesson_session_id, exercise_id),
  CONSTRAINT lesson_session_items_position UNIQUE (lesson_session_id, position)
);
CREATE INDEX index_lesson_session_items_on_version ON lesson_session_items (content_version_id);
-- Rails deletes lesson_attempts one by one (e.g. account deletion): without this index each delete
-- would scan lesson_session_items to clear lesson_attempt_id (ON DELETE SET NULL).
CREATE INDEX index_lesson_session_items_on_lesson_attempt ON lesson_session_items (lesson_attempt_id) WHERE lesson_attempt_id IS NOT NULL;

ALTER TABLE lesson_sessions
  ADD COLUMN language_id           bigint,
  ADD COLUMN last_activity_at      timestamp(6) without time zone,
  ADD COLUMN ended_reason          varchar(16),
  ADD COLUMN flow_version          smallint,
  ADD COLUMN micro_lesson_versions jsonb;

COMMENT ON TABLE content_versions IS 'Tedix 2.0 lesson flow: immutable content of exercises and micro lessons (db/changes/007)';
COMMENT ON TABLE lesson_session_items IS 'Tedix 2.0 lesson flow: one row per exercise per lesson session (db/changes/007)';
COMMIT;
