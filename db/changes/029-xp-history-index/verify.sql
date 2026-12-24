-- 029 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: index_valid t, index_columns {account_id,created_at}.
SELECT (SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('public.index_accounts_event_points_on_account_and_date')) AS index_valid,
       (SELECT array_agg(a.attname ORDER BY k.n) FROM pg_index i
          CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, n)
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
         WHERE i.indexrelid = to_regclass('public.index_accounts_event_points_on_account_and_date')) AS index_columns;
