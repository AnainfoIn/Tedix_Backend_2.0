-- 023 Undo: removes the four XP reward events, only while no XP history row uses them (XP history is never deleted).
-- If the API already credited a reward with one of them, this stops with an error and changes nothing.
-- After an undo, the 2.0 API refuses to credit these rewards (503 NEEDS_DB_CHANGE) instead of crediting them without
-- history; restart the API afterwards (it remembers that 023 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM bx_block_educational_gamification_accounts_event_points ap
             JOIN bx_block_educational_gamification_event_points e ON e.id = ap.event_point_id
             WHERE e.key IN ('shadow_fallback_xp', 'campaign_reward_xp', 'tip_reward_xp', 'monthly_reward_xp')) THEN
    RAISE EXCEPTION 'XP history rows use the 023 events: they are kept, so the events stay (nothing was changed)';
  END IF;
END $$;
DELETE FROM bx_block_educational_gamification_event_points
 WHERE key IN ('shadow_fallback_xp', 'campaign_reward_xp', 'tip_reward_xp', 'monthly_reward_xp');
COMMIT;
