-- 029 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t.
-- 2. can_create_index: CREATE INDEX needs the OWNER of the table. t: run up.sql as this user. f: run it as the owner shown.
-- 3. rows and table_size: how long up.sql takes (a few seconds for millions of rows). XP cannot be written meanwhile.
SELECT to_regclass('public.index_accounts_event_points_on_account_and_date') IS NULL AS ready_not_applied_yet,
       current_user AS run_as, t.tableowner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_create_index,
       (SELECT count(*) FROM bx_block_educational_gamification_accounts_event_points) AS rows,
       pg_size_pretty(pg_total_relation_size('public.bx_block_educational_gamification_accounts_event_points')) AS table_size
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename = 'bx_block_educational_gamification_accounts_event_points';
-- 4. The indexes the table has now (information). One on (account_id, created_at) already there under another name: do not run up.sql.
SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'bx_block_educational_gamification_accounts_event_points' ORDER BY indexname;
