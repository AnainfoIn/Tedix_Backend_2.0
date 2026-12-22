-- 024 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t (the two columns do not exist yet).
-- 2. needs_023 must be t: collecting monthly XP writes an XP history row with the event monthly_reward_xp (change 023).
-- 3. is_owner must be t to run up.sql as this user (ALTER TABLE needs the table's owner); otherwise run it as the owner shown.
-- 4. api_can_update must be t: the API updates the allocation when the student collects or claims.
SELECT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                    AND table_name = 'monthly_reward_allocations' AND column_name IN ('collected_at', 'accounts_event_point_id')) AS ready_not_applied_yet,
       EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points WHERE key = 'monthly_reward_xp') AS needs_023,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'monthly_reward_allocations') AS table_owner,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'monthly_reward_allocations') = current_user AS is_owner,
       has_table_privilege('public.monthly_reward_allocations', 'UPDATE') AS api_can_update,
       current_user AS run_as;

-- For your decision (expected: no rows). XP prizes still `pending` (status 0): after up.sql the student could collect
-- them in the app. Rails marks its XP prizes `credited` (2) when it gives them, so a pending one is unusual. Nothing is
-- changed by this change; if any row must not be collectable, say so before applying.
SELECT id, account_id, year, month, metric_type, xp_amount, status, created_at
  FROM monthly_reward_allocations
 WHERE prize_type = 1 AND status = 0
 ORDER BY year, month, id;

-- Information: allocations per status and prize type (0 gift, 1 XP).
SELECT prize_type, status, COUNT(*) AS allocations FROM monthly_reward_allocations GROUP BY 1, 2 ORDER BY 1, 2;
