-- 027 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t.
-- 2. can_reference and can_create must be t to run up.sql as this user; otherwise run it as the owner shown.
SELECT to_regclass('public.avatar_accessories') IS NULL AND to_regclass('public.banana_rewards') IS NULL AS ready_not_applied_yet,
       (SELECT string_agg(DISTINCT tableowner, ', ') FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('accounts', 'lesson_sessions')) AS table_owner,
       has_table_privilege('public.accounts', 'REFERENCES') AND has_table_privilege('public.lesson_sessions', 'REFERENCES') AS can_reference,
       has_schema_privilege('public', 'CREATE') AS can_create,
       current_user AS run_as;
