-- 008 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_no_puzzle_mix_yet, change_007_applied and puzzle_tables_present must be t.
-- 2. can_alter_puzzle_mix_sessions: ALTER TABLE needs the OWNER of puzzle_mix_sessions.
--    t: run up.sql as this user.  f: run up.sql as the owner shown (or a superuser), then give the API
--    user access to the new table (docs/DB_CHANGES.md, 008, "Owner differs").
-- 3. The api_can_* columns: what Puzzle Mix writes besides its own table. Every one must be t.
SELECT to_regclass('public.puzzle_mix_session_items') IS NULL AS ready_no_puzzle_mix_yet,
       to_regclass('public.content_versions') IS NOT NULL AS change_007_applied,
       to_regclass('public.puzzle_mix_sessions') IS NOT NULL AND to_regclass('public.puzzle_mix_attempts') IS NOT NULL AS puzzle_tables_present,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'puzzle_mix_sessions'
          AND column_name IN ('flow_version', 'language_id', 'last_activity_at', 'ended_reason', 'target_correct', 'question_count')) AS new_columns_already_there;

SELECT current_user AS run_as,
       o.owner AS puzzle_mix_sessions_owner,
       (pg_has_role(current_user, o.owner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_puzzle_mix_sessions,
       has_table_privilege('public.puzzle_mix_attempts', 'REFERENCES') AS can_reference_puzzle_mix_attempts,
       has_schema_privilege('public', 'CREATE') AS can_create_in_public
FROM (SELECT (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'puzzle_mix_sessions') AS owner) o;

SELECT has_table_privilege('public.puzzle_mix_sessions', 'INSERT') AND has_table_privilege('public.puzzle_mix_sessions', 'UPDATE') AS api_can_write_puzzle_mix_sessions,
       has_table_privilege('public.puzzle_mix_attempts', 'INSERT') AND has_table_privilege('public.puzzle_mix_attempts', 'UPDATE') AS api_can_write_puzzle_mix_attempts,
       has_table_privilege('public.account_shadows', 'INSERT') AS api_can_insert_account_shadows,
       has_table_privilege('public.bx_block_educational_gamification_accounts_event_points', 'INSERT') AS api_can_insert_xp_events,
       has_table_privilege('public.accounts', 'UPDATE') AS api_can_update_accounts;

-- The XP events Puzzle Mix awards (Rails realigned them for all competitions, puzzle_mix included): both rows expected.
SELECT key, xp, description FROM bx_block_educational_gamification_event_points
WHERE key IN ('competition_question_correct_first_attempt', 'competition_question_correct_after_retry') ORDER BY key;

-- Sessions by status (the change does not touch them): 0 started, 1 completed, 2 timeout, 3 exited.
SELECT status, count(*) FROM puzzle_mix_sessions GROUP BY status ORDER BY status;
