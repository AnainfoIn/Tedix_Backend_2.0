-- 009 Read-only check after up.sql: both counts 0 (nothing left to change), and what was changed.
--   psql "$DATABASE_URL" -f verify.sql
\ir check-before.sql
SELECT old_type, new_type, count(*) FROM db_change_009_questionbank_types GROUP BY 1, 2 ORDER BY 1;
