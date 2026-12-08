-- 009 Read-only preview: which questions up.sql changes. Run as the API's database user.
--   psql "$DATABASE_URL" -f check-before.sql
-- 1. to_template: Regular questions that have variables AND {{placeholders}}: old templates saved as
--    Regular. Under the 2.0 rule (only a Template with variables generates) they would be left out of
--    Challenge and Puzzle Mix; marked Template they generate again.
-- 2. to_regular: "Template" questions with no variables and no {{placeholders}}: they never change and
--    are already served as saved, but the admin editor treats them as broken templates ("Add at least
--    one variable") and refuses to save any edit until switched to Regular.
-- Expected on the local prod copy of 2026-12-04: 31 to_template, 293 to_regular.
WITH q AS (
  SELECT qb.id, qb.questionbank_type,
         EXISTS (SELECT 1 FROM bx_block_assessmenttest_variables v WHERE v.questionbank_id = qb.id) AS has_vars,
         (concat_ws(' ', qb.question, qb.question_body, qb.hint, qb.solution) ~ '\{\{\s*[A-Za-z_]'
          OR EXISTS (SELECT 1 FROM bx_block_assessmenttest_answer_options o JOIN answer_option_groups g ON g.id = o.answer_option_group_id
                     WHERE g.questionbank_id = qb.id AND o.option ~ '\{\{\s*[A-Za-z_]')) AS has_placeholders
  FROM bx_block_assessmenttest_questionbanks qb
)
SELECT count(*) FILTER (WHERE questionbank_type = 'regular' AND has_vars AND has_placeholders) AS to_template,
       count(*) FILTER (WHERE questionbank_type = 'template' AND NOT has_vars AND NOT has_placeholders) AS to_regular,
       to_regclass('public.db_change_009_questionbank_types') IS NULL AS ready_not_applied_yet
FROM q;
