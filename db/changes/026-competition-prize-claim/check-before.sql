-- 026 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t (the columns do not exist yet).
-- 2. needs_023 must be t: claiming competition XP writes an XP history row (events campaign_reward_xp, tip_reward_xp).
-- 3. is_owner must be t to run up.sql as this user (ALTER TABLE needs the tables' owner); otherwise run it as the owner shown.
-- 4. api_can_update must be t: the API updates the allocation when the student claims.
SELECT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                    AND table_name IN ('campaign_reward_allocations', 'tip_competition_reward_allocations')
                    AND column_name IN ('credited_at', 'accounts_event_point_id')) AS ready_not_applied_yet,
       (SELECT COUNT(DISTINCT key) = 2 FROM bx_block_educational_gamification_event_points WHERE key IN ('campaign_reward_xp', 'tip_reward_xp')) AS needs_023,
       (SELECT string_agg(DISTINCT tableowner, ', ') FROM pg_tables WHERE schemaname = 'public'
         AND tablename IN ('campaign_reward_allocations', 'tip_competition_reward_allocations')) AS table_owner,
       (SELECT bool_and(tableowner = current_user) FROM pg_tables WHERE schemaname = 'public'
         AND tablename IN ('campaign_reward_allocations', 'tip_competition_reward_allocations')) AS is_owner,
       has_table_privilege('public.campaign_reward_allocations', 'UPDATE') AND has_table_privilege('public.tip_competition_reward_allocations', 'UPDATE') AS api_can_update,
       current_user AS run_as;

-- For your decision (expected: no rows). XP prizes still `pending` (status 0) in competitions whose results are out:
-- after up.sql (with COMPETITION_XP_CLAIM=true) the student could claim them in the app. Rails and the 2.0 API mark
-- XP prizes `credited` (4) when they give them, so a pending one is unusual. Nothing is changed by this change; if any
-- row must not be claimable, say so before applying.
SELECT 'campaign' AS source, a.id, a.account_id, a.campaign_id AS competition_id, a.xp_amount, a.status, a.created_at
  FROM campaign_reward_allocations a JOIN campaigns c ON c.id = a.campaign_id
 WHERE a.prize_type = 1 AND a.status = 0 AND c.leaderboard_finalized IS TRUE
UNION ALL
SELECT 'tip', a.id, a.account_id, a.tip_competition_id, a.xp_amount, a.status, a.created_at
  FROM tip_competition_reward_allocations a JOIN tip_competitions c ON c.id = a.tip_competition_id
 WHERE a.prize_type = 1 AND a.status = 0 AND c.rewards_finalized IS TRUE
 ORDER BY 1, 2;

-- Information: allocations per prize type (campaign: 0 physical, 1 XP; TIP: 0 gift, 1 XP) and status.
SELECT 'campaign' AS source, prize_type, status, COUNT(*) AS allocations FROM campaign_reward_allocations GROUP BY 2, 3
UNION ALL
SELECT 'tip', prize_type, status, COUNT(*) FROM tip_competition_reward_allocations GROUP BY 2, 3
 ORDER BY 1, 2, 3;
