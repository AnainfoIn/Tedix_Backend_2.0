-- 023 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t (none of the four keys exists yet; if one does, it is listed below).
-- 2. can_insert must be t to run up.sql as this user; otherwise run it as the table's owner (shown).
-- 3. api_can_* must be t: the API reads the events and writes XP history rows.
SELECT NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points
                    WHERE LOWER(key) IN ('shadow_fallback_xp', 'campaign_reward_xp', 'tip_reward_xp', 'monthly_reward_xp')) AS ready_not_applied_yet,
       has_table_privilege('public.bx_block_educational_gamification_event_points', 'INSERT') AS can_insert,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'bx_block_educational_gamification_event_points') AS table_owner,
       current_user AS run_as;

SELECT has_table_privilege('public.bx_block_educational_gamification_event_points', 'SELECT') AS api_can_read_events,
       has_table_privilege('public.bx_block_educational_gamification_accounts_event_points', 'INSERT') AS api_can_write_history;

-- Any of the four keys already present (expected: no rows).
SELECT id, key, category_type, xp, description FROM bx_block_educational_gamification_event_points
 WHERE LOWER(key) IN ('shadow_fallback_xp', 'campaign_reward_xp', 'tip_reward_xp', 'monthly_reward_xp');
