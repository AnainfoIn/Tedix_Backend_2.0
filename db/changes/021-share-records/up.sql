-- 021 Sharing XP: an exercise image or a result screen shared from the app (POST /api/v1/shares).
-- @requires nothing (share_records and the XP events are Rails tables)
--
-- share_records (Rails' table: one row per share, as Rails writes it) gets five nullable columns, without defaults:
--   request_id   the app's id of the share request (a UUID per tap): a repeated request is answered once, never saved twice
--   flow         lesson, puzzle_mix, training_arena, weekly_challenge, periodic_arena or special_arena
--   session_id   the session of that flow the share is about (lesson_sessions, puzzle_mix_sessions, arena_sessions or
--                weekly_challenge_sessions; Rails' own columns are filled too where it has one)
--   exercise_id  the exercise of an image share
--   reward_key   what the XP is given for: image:<flow>:<session>:<exercise> or result:<flow>:<session>; set on the share that
--                got the XP
-- Two unique indexes: one row per student and request id; one rewarded share per student and reward key (the same image or
-- result shared again is saved, without XP).
-- The four Rails XP events of shares (10 XP, socializer) are added only when missing; existing rows are not changed.
--
-- Additive: no existing row or column changes. Rails ignores the new columns.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of share_records (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'share_records' AND column_name = 'reward_key') THEN
    RAISE EXCEPTION 'share_records.reward_key already exists: change 021 was already applied';
  END IF;
END $$;

ALTER TABLE share_records
  ADD COLUMN request_id uuid,
  ADD COLUMN flow varchar(32),
  ADD COLUMN session_id bigint,
  ADD COLUMN exercise_id bigint,
  ADD COLUMN reward_key varchar(120);

CREATE UNIQUE INDEX index_share_records_one_request ON share_records (account_id, request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX index_share_records_one_reward ON share_records (account_id, reward_key)
  WHERE reward_key IS NOT NULL AND account_event_point_id IS NOT NULL;

INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at)
SELECT 1, k.key, k.description, 10, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')
FROM (VALUES ('lesson_question_shared', 'Lesson question shared'), ('lesson_scorecard_shared', 'Lesson scorecard shared'),
             ('competition_question_shared', 'Competition question shared'), ('competition_scorecard_shared', 'Competition scorecard shared')) AS k(key, description)
WHERE NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points e WHERE e.key = k.key);

COMMIT;
