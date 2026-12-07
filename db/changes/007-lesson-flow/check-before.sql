-- 007 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_no_lesson_flow_yet and lesson_tables_present must be t.
-- 2. can_alter_lesson_sessions: ALTER TABLE needs the OWNER of lesson_sessions (REFERENCES is not enough).
--    t: run up.sql as this user.  f: run up.sql as the owner shown (or a superuser), then give the API
--    user access to the new tables (docs/DB_CHANGES.md, 007, "Owner differs").
-- 3. The api_can_* columns: what the lesson flow writes besides its own tables. Every one must be t for
--    the API user; for each f, the owner grants it (docs/DB_CHANGES.md, 007).
SELECT to_regclass('public.content_versions') IS NULL AND to_regclass('public.lesson_session_items') IS NULL AS ready_no_lesson_flow_yet,
       to_regclass('public.lesson_sessions') IS NOT NULL AND to_regclass('public.lesson_attempts') IS NOT NULL AS lesson_tables_present,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'lesson_sessions'
          AND column_name IN ('language_id', 'last_activity_at', 'ended_reason', 'flow_version', 'micro_lesson_versions')) AS new_columns_already_there;

SELECT current_user AS run_as,
       o.lesson_sessions_owner,
       o.lesson_attempts_owner,
       (pg_has_role(current_user, o.lesson_sessions_owner, 'MEMBER')
          OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_lesson_sessions,
       has_table_privilege('public.lesson_attempts', 'REFERENCES') AS can_reference_lesson_attempts,
       has_schema_privilege('public', 'CREATE') AS can_create_in_public
FROM (SELECT (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'lesson_sessions') AS lesson_sessions_owner,
             (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'lesson_attempts') AS lesson_attempts_owner) o;

-- What the API user writes in existing tables during a lesson (all must be t).
SELECT has_table_privilege('public.lesson_sessions', 'INSERT') AND has_table_privilege('public.lesson_sessions', 'UPDATE') AS api_can_write_lesson_sessions,
       has_table_privilege('public.lesson_attempts', 'INSERT') AS api_can_insert_lesson_attempts,
       has_table_privilege('public.bx_block_educational_gamification_accounts_event_points', 'INSERT') AS api_can_insert_xp_events,
       has_table_privilege('public.bx_block_educational_gamification_lesson_progresses', 'INSERT')
         AND has_table_privilege('public.bx_block_educational_gamification_lesson_progresses', 'UPDATE') AS api_can_write_lesson_progresses,
       has_table_privilege('public.accounts', 'UPDATE') AS api_can_update_accounts,
       has_table_privilege('public.bx_block_profile_profiles', 'UPDATE') AS api_can_update_profiles;

-- Sessions by status (the change does not touch them).
SELECT status, count(*) FROM lesson_sessions GROUP BY status ORDER BY status;
