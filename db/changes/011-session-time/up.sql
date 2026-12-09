-- 011 Session time: pause for the lesson flow and Puzzle Mix (time is counted per exercise, in the existing
-- *_session_items.time_spent_seconds); Puzzle Mix
-- runs per lesson (several lessons can each have one open), and a Template may come back in a run.
-- @kind additive
-- @requires 007 (lesson_session_items), 008 (puzzle_mix_session_items)
--
-- lesson_sessions.paused_at, puzzle_mix_sessions.paused_at: set while a session is paused (app in the
--   background, or the learning screen left); null while active. The Rails status stays `started`.
-- puzzle_mix_session_items: the (session, exercise) unique rule of 008 becomes a plain index, so a Template
--   can be asked more than once in a run with other values (fewer Challenge exercises than the run needs).
-- index_puzzle_mix_sessions_one_open_run: one open 2.0 run per student and lesson.
--
-- Additive and safe for the code deployed with 008: nullable columns, an index swap, and a partial unique index
-- that the deployed one-run-at-a-time code always satisfies. No existing row is changed or deleted. Rails ignores
-- the new columns. Apply it BEFORE deploying the code that uses it (that code answers 503 until it is applied).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of the tables (ALTER TABLE needs the owner; check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'puzzle_mix_sessions' AND column_name = 'paused_at') THEN
    RAISE EXCEPTION 'puzzle_mix_sessions.paused_at already exists: change 011 was already applied';
  END IF;
  IF to_regclass('public.lesson_session_items') IS NULL THEN
    RAISE EXCEPTION 'lesson_session_items is missing: apply change 007 first';
  END IF;
  IF to_regclass('public.puzzle_mix_session_items') IS NULL THEN
    RAISE EXCEPTION 'puzzle_mix_session_items is missing: apply change 008 first';
  END IF;
  IF EXISTS (SELECT 1 FROM puzzle_mix_sessions WHERE status = 0 AND flow_version = 2
             GROUP BY account_id, lesson_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'a student has two open 2.0 Puzzle Mix runs of one lesson: see check-before.sql';
  END IF;
END $$;

ALTER TABLE lesson_sessions ADD COLUMN paused_at timestamp(6) without time zone;
ALTER TABLE puzzle_mix_sessions ADD COLUMN paused_at timestamp(6) without time zone;

ALTER TABLE puzzle_mix_session_items DROP CONSTRAINT puzzle_mix_session_items_exercise;
-- The API names the current question by its exercise id; a Template can come back with other values.
CREATE INDEX index_puzzle_mix_session_items_on_exercise ON puzzle_mix_session_items (puzzle_mix_session_id, exercise_id);

-- One open 2.0 run per student and lesson (Rails rows, flow_version NULL, are outside it).
CREATE UNIQUE INDEX index_puzzle_mix_sessions_one_open_run ON puzzle_mix_sessions (account_id, lesson_id)
  WHERE status = 0 AND flow_version = 2;

COMMIT;
