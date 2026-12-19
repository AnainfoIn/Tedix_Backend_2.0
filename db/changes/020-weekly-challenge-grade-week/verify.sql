-- 020 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: one_per_grade_week_index t, index_columns {category_id,week_start_date}.
SELECT (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('public.index_weekly_challenges_one_per_grade_week')) AS one_per_grade_week_index,
       (SELECT array_agg(a.attname ORDER BY k.n) FROM pg_index i
          CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, n)
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
         WHERE i.indexrelid = to_regclass('public.index_weekly_challenges_one_per_grade_week')) AS index_columns;
