-- 023 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: 4 rows, one per key, with the XP shown (50, 0, 0, 0), each key once (copies = 1).
SELECT key, category_type, xp, COUNT(*) OVER (PARTITION BY LOWER(key)) AS copies, description
  FROM bx_block_educational_gamification_event_points
 WHERE LOWER(key) IN ('shadow_fallback_xp', 'campaign_reward_xp', 'tip_reward_xp', 'monthly_reward_xp')
 ORDER BY key;
