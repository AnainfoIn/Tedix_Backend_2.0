-- 017 Puzzle Mix with several lessons, and one Shadow per lesson per day.
-- @kind additive
-- @requires 007 (content_versions), 008 (puzzle_mix_session_items), 011 (paused_at, one open run per lesson)
--
-- puzzle_mix_session_lessons: the lessons of a run (1 to 5, one row each, in curriculum order), how many questions
--   each has in it, and shadow_day: the day (India time, Asia/Kolkata, the application's time zone) the run's Shadow used this lesson up;
--   empty until a Shadow is claimed. Its partial unique index is the rule itself: one Shadow per student, lesson and day.
-- puzzle_mix_session_items.lesson_id: the lesson of each question (empty on runs made before: the session's lesson).
-- puzzle_mix_sessions.lesson_set: the lesson ids of the run, ascending ("41,42,43"), to find the open run of a selection.
-- index_puzzle_mix_sessions_one_open_run: one open 2.0 run per student and SELECTION (was: per lesson), so 1.1 and
--   1.1 + 1.2 can both be open.
--
-- puzzle_mix_sessions.lesson_id stays required and holds the first lesson of the run, as Rails expects.
-- Runs that exist already get one row each in the new table; a Shadow they gave counts for the day they were completed.
-- New table and nullable columns only: no existing row is changed or deleted. Rails ignores them.
-- Safe for the code deployed with 011 (it only opens single-lesson runs). Apply it BEFORE deploying the code that
-- uses it (that code answers 503 until it is applied).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of puzzle_mix_sessions and puzzle_mix_session_items (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.puzzle_mix_session_lessons') IS NOT NULL THEN
    RAISE EXCEPTION 'puzzle_mix_session_lessons already exists: change 017 was already applied';
  END IF;
  IF to_regclass('public.puzzle_mix_session_items') IS NULL THEN
    RAISE EXCEPTION 'puzzle_mix_session_items is missing: apply change 008 first';
  END IF;
  IF to_regclass('public.index_puzzle_mix_sessions_one_open_run') IS NULL THEN
    RAISE EXCEPTION 'index_puzzle_mix_sessions_one_open_run is missing: apply change 011 first';
  END IF;
END $$;

CREATE TABLE puzzle_mix_session_lessons (
  id                    bigserial PRIMARY KEY,
  puzzle_mix_session_id bigint      NOT NULL REFERENCES puzzle_mix_sessions (id) ON DELETE CASCADE,
  account_id            bigint      NOT NULL,
  lesson_id             bigint      NOT NULL,
  position              smallint    NOT NULL,
  planned_questions     smallint    NOT NULL DEFAULT 0,
  shadow_day            date,
  shadow_reward         varchar(8)  CHECK (shadow_reward IN ('shadow', 'xp')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT puzzle_mix_session_lessons_lesson UNIQUE (puzzle_mix_session_id, lesson_id)
);
CREATE UNIQUE INDEX index_puzzle_mix_session_lessons_one_shadow_a_day ON puzzle_mix_session_lessons (account_id, lesson_id, shadow_day)
  WHERE shadow_day IS NOT NULL;
CREATE INDEX index_puzzle_mix_session_lessons_on_account_and_day ON puzzle_mix_session_lessons (account_id, shadow_day) WHERE shadow_day IS NOT NULL;
-- The admin asks whether a lesson was ever used before deleting it.
CREATE INDEX index_puzzle_mix_session_lessons_on_lesson ON puzzle_mix_session_lessons (lesson_id);

ALTER TABLE puzzle_mix_session_items ADD COLUMN lesson_id bigint;
ALTER TABLE puzzle_mix_sessions ADD COLUMN lesson_set varchar(120);

-- The runs made before, Rails' and 2.0's: their one lesson. Two Shadows of one lesson on one day cannot happen under
-- the old rule (once per lesson); if two rows still say so, only the first keeps the day.
INSERT INTO puzzle_mix_session_lessons (puzzle_mix_session_id, account_id, lesson_id, position, planned_questions, shadow_day, shadow_reward)
SELECT s.id, s.account_id, s.lesson_id, 1,
       (SELECT count(*) FROM puzzle_mix_session_items i WHERE i.puzzle_mix_session_id = s.id),
       CASE WHEN s.shadow_unlocked AND s.nth = 1 THEN s.day END,
       CASE WHEN s.shadow_unlocked AND s.nth = 1 THEN 'shadow' END
FROM (
  SELECT x.*, row_number() OVER (PARTITION BY x.account_id, x.lesson_id, x.day, COALESCE(x.shadow_unlocked, false) ORDER BY x.id) AS nth
  FROM (SELECT id, account_id, lesson_id, shadow_unlocked,
               ((COALESCE(completed_at, updated_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date AS day
        FROM puzzle_mix_sessions) x
) s;

DROP INDEX index_puzzle_mix_sessions_one_open_run;
-- One open 2.0 run per student and selection of lessons (Rails rows, flow_version NULL, are outside it).
CREATE UNIQUE INDEX index_puzzle_mix_sessions_one_open_run ON puzzle_mix_sessions (account_id, (COALESCE(lesson_set, lesson_id::text)))
  WHERE status = 0 AND flow_version = 2;

COMMENT ON TABLE puzzle_mix_session_lessons IS 'Tedix 2.0 Puzzle Mix: the lessons of each run and the day its Shadow used them (db/changes/017)';
COMMIT;
