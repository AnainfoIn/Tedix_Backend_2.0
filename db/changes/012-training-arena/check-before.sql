-- 012 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_no_training_items_yet, change_007_applied, arena_tables_present and rails_columns_present must be t;
--    new_columns_already_there must be 0.
-- 2. can_alter_arena_sessions: ALTER TABLE needs the OWNER of arena_sessions.
--    t: run up.sql as this user.  f: run up.sql as the owner shown (or a superuser), then give the API user
--    access to the new table (docs/DB_CHANGES.md, 012).
-- 3. The api_can_* columns: what Training Arena writes besides its own table. Every one must be t.
SELECT to_regclass('public.arena_session_items') IS NULL AS ready_no_training_items_yet,
       to_regclass('public.content_versions') IS NOT NULL AS change_007_applied,
       to_regclass('public.arena_sessions') IS NOT NULL AND to_regclass('public.arena_attempts') IS NOT NULL AS arena_tables_present,
       (SELECT count(*) = 4 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'arena_sessions'
          AND column_name IN ('unit_id', 'arena_type', 'shadow_unlocked', 'total_questions'))
         AND (SELECT count(*) = 4 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'arena_attempts'
          AND column_name IN ('retry_count', 'xp_earned', 'question_bank_snapshot', 'is_retry')) AS rails_columns_present,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'arena_sessions'
          AND column_name IN ('flow_version', 'language_id', 'last_activity_at', 'ended_reason', 'paused_at')) AS new_columns_already_there;

SELECT current_user AS run_as,
       o.owner AS arena_sessions_owner,
       (pg_has_role(current_user, o.owner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_arena_sessions,
       has_table_privilege('public.arena_attempts', 'REFERENCES') AS can_reference_arena_attempts,
       has_schema_privilege('public', 'CREATE') AS can_create_in_public
FROM (SELECT (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'arena_sessions') AS owner) o;

SELECT has_table_privilege('public.arena_sessions', 'INSERT') AND has_table_privilege('public.arena_sessions', 'UPDATE') AS api_can_write_arena_sessions,
       has_table_privilege('public.arena_attempts', 'INSERT') AND has_table_privilege('public.arena_attempts', 'UPDATE') AS api_can_write_arena_attempts,
       has_table_privilege('public.account_shadows', 'INSERT') AS api_can_insert_account_shadows,
       has_table_privilege('public.bx_block_educational_gamification_accounts_event_points', 'INSERT') AS api_can_insert_xp_events,
       has_table_privilege('public.accounts', 'UPDATE') AS api_can_update_accounts;

-- The XP events Training Arena awards (Rails realigned them for all competitions): all three rows expected.
SELECT key, xp, description FROM bx_block_educational_gamification_event_points
WHERE key IN ('training_competition_joined', 'competition_question_correct_first_attempt', 'competition_question_correct_after_retry') ORDER BY key;

-- Training runs by status (the change does not touch them): 0 started, 1 completed, 2 timeout, 3 exited.
SELECT status, count(*) FROM arena_sessions WHERE arena_type = 0 GROUP BY status ORDER BY status;
