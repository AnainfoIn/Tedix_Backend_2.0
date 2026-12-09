-- 011 Undo: removes the two columns and the two indexes, and brings back 008's (session, exercise) unique rule.
-- Pause state is dropped; sessions, items, their time and attempts stay.
-- Refused (nothing changed) when a Puzzle Mix run asks the same exercise twice (a Template that came back):
-- 008's unique rule cannot come back while such a run exists. check-before.sql counts them.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
-- Like up.sql, run it as the owner of the tables.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM puzzle_mix_session_items GROUP BY puzzle_mix_session_id, exercise_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'a Puzzle Mix run asks one exercise more than once: 008''s unique rule cannot be restored';
  END IF;
END $$;

DROP INDEX index_puzzle_mix_sessions_one_open_run;
DROP INDEX index_puzzle_mix_session_items_on_exercise;
ALTER TABLE puzzle_mix_session_items
  ADD CONSTRAINT puzzle_mix_session_items_exercise UNIQUE (puzzle_mix_session_id, exercise_id);
ALTER TABLE puzzle_mix_sessions DROP COLUMN paused_at;
ALTER TABLE lesson_sessions DROP COLUMN paused_at;
COMMIT;
