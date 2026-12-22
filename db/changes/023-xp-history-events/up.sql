-- 023 XP history events.
-- @kind additive
-- @requires nothing (bx_block_educational_gamification_event_points is a Rails table)
--
-- Every XP credit of the 2.0 API writes an XP history row (bx_block_educational_gamification_accounts_event_points)
-- pointing at an event. Four rewards had no event, so they changed accounts.total_xp without history; this change adds
-- their events, and the API then credits them through XpService only (docs/XP_AND_MONTHLY_REWARDS.md §5):
--   shadow_fallback_xp   50 XP instead of a Shadow when every Shadow is already unlocked (the event's XP is the amount)
--   campaign_reward_xp   a Periodic / Special Arena XP prize (amount per prize, on each history row; event xp = 0)
--   tip_reward_xp        a TIP competition XP prize (amount per prize, on each history row; event xp = 0)
--   monthly_reward_xp    a monthly reward's XP, collected by the student (amount per prize; event xp = 0)
-- None of them is multiplied by a Shield or Booster. category_type: Rails enum achiever 0, explorer 3 (as the
-- competition answer events).
--
-- Additive: four rows; no existing row is changed. Old XP data is not touched. Rails ignores the new events (Admin ›
-- Event Points lists them).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as a user that can INSERT into the event points table (check-before.sql says). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM bx_block_educational_gamification_event_points
             WHERE LOWER(key) IN ('shadow_fallback_xp', 'campaign_reward_xp', 'tip_reward_xp', 'monthly_reward_xp')) THEN
    RAISE EXCEPTION 'an XP reward event already exists: change 023 was already applied (or a key is taken; see check-before.sql)';
  END IF;
END $$;

INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
  (0, 'shadow_fallback_xp', 'XP instead of a Shadow (every Shadow already unlocked)', 50, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')),
  (3, 'campaign_reward_xp', 'Arena competition XP prize (the amount is on each XP history row)', 0, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')),
  (3, 'tip_reward_xp', 'TIP competition XP prize (the amount is on each XP history row)', 0, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')),
  (0, 'monthly_reward_xp', 'Monthly reward XP collected (the amount is on each XP history row)', 0, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'));

COMMIT;
