-- 009 Undo: puts back the previous questionbank_type of every question 009 changed (only where it still
-- has the value 009 set, so later edits in the admin panel are kept), then drops the record table.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE bx_block_assessmenttest_questionbanks qb
SET questionbank_type = c.old_type
FROM db_change_009_questionbank_types c
WHERE qb.id = c.questionbank_id AND qb.questionbank_type = c.new_type;
DROP TABLE db_change_009_questionbank_types;
COMMIT;
