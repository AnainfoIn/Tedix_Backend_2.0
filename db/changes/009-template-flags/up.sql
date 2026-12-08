-- 009 Regular/Template flags: data only, no schema change to Rails tables.
-- @kind data
-- Makes each question's kind match what it is (see check-before.sql for the two groups). The previous
-- value of every changed row is kept in db_change_009_questionbank_types, so down.sql restores exactly.
-- Only questionbank_type changes: updated_at and every other column are left as they are.
-- Independent of 001 to 008 (works on the original tables and on the 001 views).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.db_change_009_questionbank_types') IS NOT NULL THEN
    RAISE EXCEPTION 'db_change_009_questionbank_types exists: change 009 was already applied';
  END IF;
END $$;

CREATE TABLE db_change_009_questionbank_types AS
WITH q AS (
  SELECT qb.id, qb.questionbank_type,
         EXISTS (SELECT 1 FROM bx_block_assessmenttest_variables v WHERE v.questionbank_id = qb.id) AS has_vars,
         (concat_ws(' ', qb.question, qb.question_body, qb.hint, qb.solution) ~ '\{\{\s*[A-Za-z_]'
          OR EXISTS (SELECT 1 FROM bx_block_assessmenttest_answer_options o JOIN answer_option_groups g ON g.id = o.answer_option_group_id
                     WHERE g.questionbank_id = qb.id AND o.option ~ '\{\{\s*[A-Za-z_]')) AS has_placeholders
  FROM bx_block_assessmenttest_questionbanks qb
)
SELECT id AS questionbank_id, questionbank_type AS old_type,
       CASE WHEN questionbank_type = 'regular' THEN 'template' ELSE 'regular' END AS new_type, now() AS changed_at
FROM q
WHERE (questionbank_type = 'regular' AND has_vars AND has_placeholders)
   OR (questionbank_type = 'template' AND NOT has_vars AND NOT has_placeholders);

UPDATE bx_block_assessmenttest_questionbanks qb
SET questionbank_type = c.new_type
FROM db_change_009_questionbank_types c
WHERE qb.id = c.questionbank_id;

COMMENT ON TABLE db_change_009_questionbank_types IS 'Tedix 2.0 db/changes/009: previous questionbank_type of the questions it changed (used by down.sql)';
COMMIT;
