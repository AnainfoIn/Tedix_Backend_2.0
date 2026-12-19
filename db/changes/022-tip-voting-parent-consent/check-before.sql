-- 022 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t.
-- 2. can_alter: ALTER TABLE needs the OWNER of the three TIP tables (shown); can_create_table: CREATE on the schema.
--    t | t: run up.sql as this user. Otherwise run it as the owner shown (or a superuser), then GRANT the API's user
--    SELECT, INSERT, UPDATE, DELETE on tip_votes and parent_consents and USAGE on their sequences (docs/DB_CHANGES.md, 022).
-- 3. api_can_* must be t: what the API writes in the existing tables (entries replaced, prizes opened, parent_verified).
SELECT to_regclass('public.tip_votes') IS NULL AND to_regclass('public.parent_consents') IS NULL
         AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tip_competitions' AND column_name = 'voting_start_date') AS ready_not_applied_yet,
       has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_table,
       current_user AS run_as;

SELECT t.tablename, t.tableowner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename IN ('tip_competitions', 'tip_submissions', 'tip_competition_reward_allocations')
ORDER BY t.tablename;

SELECT has_table_privilege('public.tip_submissions', 'UPDATE') AS api_can_replace_entries,
       has_table_privilege('public.tip_competition_reward_allocations', 'UPDATE') AS api_can_open_prizes,
       has_table_privilege('public.bx_block_profile_profiles', 'UPDATE') AS api_can_set_parent_verified,
       has_table_privilege('public.tip_competitions', 'UPDATE') AS api_can_end_voting;

-- For information: competitions now (all keep the admin-review flow: they have no voting window).
SELECT count(*) AS competitions, count(*) FILTER (WHERE status = 1) AS published, count(*) FILTER (WHERE rewards_finalized) AS finalized,
       (SELECT count(*) FROM tip_submissions) AS entries
FROM tip_competitions;
