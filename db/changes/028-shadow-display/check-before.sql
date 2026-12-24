-- 028 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t. is_owner and can_reference must be t to run up.sql as this user; otherwise run it as table_owner.
SELECT to_regclass('public.session_shadow_displays') IS NULL AS ready_not_applied_yet,
       (SELECT string_agg(DISTINCT tableowner, ', ') FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('accounts', 'shadows')) AS table_owner,
       (SELECT bool_and(pg_has_role(current_user, tableowner, 'USAGE')) FROM pg_tables WHERE schemaname = 'public' AND tablename = 'shadows') AS is_owner,
       has_table_privilege('public.accounts', 'REFERENCES') AND has_schema_privilege('public', 'CREATE') AS can_reference,
       current_user AS run_as;
-- 2. The Shadows that get a pattern: five rows expected (NoGo-AL, DoNada, Pingster, Mr. Doubt, BullieBullie). A missing one can be
--    set in Admin afterwards.
SELECT id, name FROM shadows
WHERE regexp_replace(lower(name), '[^a-z0-9]', '', 'g') IN ('nogoal', 'donada', 'pingster', 'mrdoubt', 'bulliebullie') ORDER BY id;
