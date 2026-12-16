-- 017 Undo: drops puzzle_mix_session_lessons (which lessons a run mixed, and the days their Shadows were given), the two
-- columns, and brings back 011's rule of one open run per lesson. Runs, questions, attempts, XP and Shadows stay.
-- Refused (nothing changed) while a student has two open 2.0 runs that start with the same lesson (1.1, and 1.1 + 1.2):
-- 011's rule cannot come back while they are open. check-before.sql counts them.
-- After it, only code older than 017 can run (it gives a lesson's Shadow once ever, as before).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
-- Like up.sql, run it as the owner of the tables.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM puzzle_mix_sessions WHERE status = 0 AND flow_version = 2
             GROUP BY account_id, lesson_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'a student has two open Puzzle Mix runs with the same first lesson: end them first (011 allows one per lesson)';
  END IF;
END $$;

DROP INDEX index_puzzle_mix_sessions_one_open_run;
CREATE UNIQUE INDEX index_puzzle_mix_sessions_one_open_run ON puzzle_mix_sessions (account_id, lesson_id)
  WHERE status = 0 AND flow_version = 2;
DROP TABLE puzzle_mix_session_lessons;
ALTER TABLE puzzle_mix_session_items DROP COLUMN lesson_id;
ALTER TABLE puzzle_mix_sessions DROP COLUMN lesson_set;
COMMIT;
