-- 037 Student feedback in all six flows: problem reports, ratings and feedback (POST /api/v1/reports, /ratings, /feedback).
-- @requires nothing (Rails' tables and XP events). No new table.
--
-- bx_block_request_management_report_problems (one row per student and reported item, for rows of the 2.0 app):
--   flow         lesson, puzzle_mix, training_arena, weekly_challenge, periodic_arena or special_arena (empty: the previous app)
--   session_id   the session of that flow the student reported it from last (a Template shows other values per session)
--   exercise_id  the reported exercise; empty for a summary (micro_lesson_id set: that micro lesson's; else the lesson's)
--   status       new, in_progress or resolved (Admin). The rows already there become 'new'
-- ratings, feedback_records (one row per student and session, for rows of the 2.0 app):
--   flow, session_id   as above; the activity is read from the session, so it is not stored again
-- Unique indexes on the rows of the 2.0 app only (flow is set): two taps or two devices never save twice.
-- The three Rails XP events (10 XP, philantropist) are added only when missing; existing ones are not changed.
--
-- Additive: no row is deleted and no Rails column changes. Rails ignores the new columns.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of the three tables (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
             AND table_name = 'bx_block_request_management_report_problems' AND column_name = 'flow') THEN
    RAISE EXCEPTION 'report_problems.flow already exists: change 037 was already applied';
  END IF;
END $$;

ALTER TABLE bx_block_request_management_report_problems
  ADD COLUMN flow varchar(32),
  ADD COLUMN session_id bigint,
  ADD COLUMN exercise_id bigint,
  ADD COLUMN status varchar(16) NOT NULL DEFAULT 'new'
    CONSTRAINT report_problems_status CHECK (status IN ('new', 'in_progress', 'resolved'));

ALTER TABLE ratings
  ADD COLUMN flow varchar(32),
  ADD COLUMN session_id bigint;

ALTER TABLE feedback_records
  ADD COLUMN flow varchar(32),
  ADD COLUMN session_id bigint;

CREATE UNIQUE INDEX index_report_problems_one_per_exercise ON bx_block_request_management_report_problems (user_id, exercise_id)
  WHERE flow IS NOT NULL AND exercise_id IS NOT NULL;
CREATE UNIQUE INDEX index_report_problems_one_per_micro_lesson ON bx_block_request_management_report_problems (user_id, micro_lesson_id)
  WHERE flow IS NOT NULL AND exercise_id IS NULL AND micro_lesson_id IS NOT NULL;
CREATE UNIQUE INDEX index_report_problems_one_per_lesson ON bx_block_request_management_report_problems (user_id, lesson_id)
  WHERE flow IS NOT NULL AND exercise_id IS NULL AND micro_lesson_id IS NULL;
CREATE UNIQUE INDEX index_ratings_one_per_session ON ratings (account_id, flow, session_id) WHERE flow IS NOT NULL;
CREATE UNIQUE INDEX index_feedback_records_one_per_session ON feedback_records (account_id, flow, session_id) WHERE flow IS NOT NULL;

INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at)
SELECT 2, k.key, k.description, 10, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')
FROM (VALUES ('report_a_problem', 'Report a problem'), ('rate', 'Rate Stars'), ('feedback', 'Feedback Text')) AS k(key, description)
WHERE NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points e WHERE e.key = k.key);

COMMIT;
