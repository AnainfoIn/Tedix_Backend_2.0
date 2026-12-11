-- 014 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_no_plan_column_yet, change_012_applied and rails_columns_present must be t; index_already_there f.
-- 2. can_alter_*: ALTER TABLE / CREATE INDEX need the OWNER. t: run up.sql as this user. f: run it as the owner shown.
-- 3. The api_can_* columns: what the arenas write. Every one must be t.
SELECT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'campaigns' AND column_name = 'question_plan') AS ready_no_plan_column_yet,
       to_regclass('public.arena_session_items') IS NOT NULL AS change_012_applied,
       (SELECT count(*) = 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'accounts' AND column_name = 'freemium_arena_attempts_count')
         AND (SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'campaigns' AND column_name IN ('lesson_ids', 'arena_type', 'to_date'))
         AS rails_columns_present,
       to_regclass('public.index_arena_sessions_one_per_campaign') IS NOT NULL AS index_already_there;

SELECT current_user AS run_as,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'campaigns') AS campaigns_owner,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'arena_sessions') AS arena_sessions_owner,
       (pg_has_role(current_user, (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'campaigns'), 'MEMBER')
          OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_campaigns,
       (pg_has_role(current_user, (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'arena_sessions'), 'MEMBER')
          OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_arena_sessions;

SELECT has_table_privilege('public.campaigns', 'UPDATE') AS api_can_update_campaigns,
       has_table_privilege('public.arena_sessions', 'INSERT') AND has_table_privilege('public.arena_sessions', 'UPDATE') AS api_can_write_arena_sessions,
       has_table_privilege('public.arena_attempts', 'INSERT') AS api_can_insert_arena_attempts,
       has_table_privilege('public.arena_session_items', 'INSERT') AS api_can_insert_items,
       has_table_privilege('public.accounts', 'UPDATE') AS api_can_update_accounts,
       has_table_privilege('public.bx_block_educational_gamification_accounts_event_points', 'INSERT') AS api_can_insert_xp_events;

-- The XP events the arenas award: four rows expected (joining XP of each arena, and the answer XP).
SELECT key, xp FROM bx_block_educational_gamification_event_points
WHERE key IN ('main_stage_competition_joined', 'special_arena_competition_joined', 'competition_question_correct_first_attempt', 'competition_question_correct_after_retry') ORDER BY key;

-- Campaign sessions by arena and status (the change does not touch them), and students with more than one session of a
-- campaign (Rails allowed one by validation only): the API treats any of them as "already attempted".
SELECT arena_type, status, count(*) FROM arena_sessions WHERE campaign_id IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2;
SELECT count(*) AS duplicate_student_campaign_pairs FROM (
  SELECT account_id, campaign_id FROM arena_sessions WHERE campaign_id IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1) d;
