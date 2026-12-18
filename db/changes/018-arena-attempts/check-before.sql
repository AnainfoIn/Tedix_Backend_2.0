-- 018 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet, change_014_applied and rails_tables_present must be t.
-- 2. can_alter_tables: ALTER TABLE and CREATE INDEX need the OWNER. t: run up.sql as this user. f: run it as the owner shown.
-- 3. The api_can_* columns: what closing a campaign writes (leaderboard, prizes, XP, gift pictures). Every one must be t.
-- 4. The campaigns whose results the 2.0 API will build, and the ended ones it leaves as they are.
SELECT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'arena_sessions' AND column_name = 'attempt_number') AS ready_not_applied_yet,
       to_regclass('public.index_arena_sessions_one_per_campaign') IS NOT NULL AS change_014_applied,
       to_regclass('public.campaign_leaderboards') IS NOT NULL AND to_regclass('public.campaign_rewards') IS NOT NULL
         AND to_regclass('public.campaign_reward_allocations') IS NOT NULL AS rails_tables_present;

SELECT current_user AS run_as, t.tablename, t.tableowner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_tables
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename IN ('arena_sessions', 'campaigns', 'campaign_leaderboards') ORDER BY t.tablename;

SELECT has_table_privilege('public.campaigns', 'UPDATE') AS api_can_close_campaigns,
       has_table_privilege('public.campaign_leaderboards', 'INSERT') AND has_table_privilege('public.campaign_leaderboards', 'DELETE') AS api_can_write_leaderboards,
       has_table_privilege('public.campaign_rewards', 'SELECT') AS api_can_read_rewards,
       has_table_privilege('public.campaign_reward_allocations', 'INSERT') AND has_table_privilege('public.campaign_reward_allocations', 'UPDATE') AS api_can_write_prizes,
       has_table_privilege('public.accounts', 'UPDATE') AS api_can_credit_xp,
       has_table_privilege('public.active_storage_attachments', 'INSERT') AS api_can_attach_gift_pictures,
       has_sequence_privilege(pg_get_serial_sequence('public.campaign_leaderboards', 'id'), 'USAGE')
         AND has_sequence_privilege(pg_get_serial_sequence('public.campaign_reward_allocations', 'id'), 'USAGE')
         AND has_sequence_privilege(pg_get_serial_sequence('public.active_storage_attachments', 'id'), 'USAGE') AS api_can_use_sequences;

SELECT count(*) AS campaign_sessions_to_number,
       (SELECT count(*) FROM (SELECT 1 FROM arena_sessions WHERE campaign_id IS NOT NULL GROUP BY account_id, campaign_id HAVING count(*) > 1) d) AS students_with_several_rails_sessions
FROM arena_sessions WHERE campaign_id IS NOT NULL;

SELECT c.id, c.name, c.arena_type, c.status, c.to_date, c.leaderboard_finalized,
       (c.leaderboard_finalized IS NOT TRUE AND (c.status = 0 OR (c.status = 1 AND c.to_date > (now() AT TIME ZONE 'UTC')))) AS results_by_2_0,
       (SELECT count(*) FROM campaign_leaderboards l WHERE l.campaign_id = c.id) AS ranked,
       (SELECT count(*) FROM campaign_reward_allocations a WHERE a.campaign_id = c.id) AS prizes
FROM campaigns c ORDER BY c.to_date DESC LIMIT 50;
