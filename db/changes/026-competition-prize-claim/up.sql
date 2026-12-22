-- 026 Competition prize claims (Periodic Arena, Special Arena, TIP).
-- @kind additive
-- @requires 023 (the events campaign_reward_xp and tip_reward_xp)
--
-- Students claim their competition prizes in the app (POST /me/competition-prizes/{prizeId}/claim). With
-- COMPETITION_XP_CLAIM=true, an XP prize is only allocated (pending, no XP) when results are built or a TIP competition
-- is finalized; the claim credits it through XpService (one XP history row, event campaign_reward_xp or tip_reward_xp,
-- never multiplied by a Shield) and records here when it was claimed and which XP history row it wrote. A second claim
-- finds credited_at set and credits nothing.
--   credited_at               when the student claimed the XP prize (null: not claimed in the app)
--   accounts_event_point_id   the XP history row written then (bx_block_educational_gamification_accounts_event_points.id)
-- On both campaign_reward_allocations and tip_competition_reward_allocations, plus an index per table for the
-- student's own list (account, newest first).
--
-- Additive: two empty columns and one index per table; no existing row is changed. XP already credited (status 4,
-- credited when results were built or the competition finalized) stays credited and is never credited again. Old XP
-- data is not touched. Rails ignores the new columns. Monthly prizes keep their own columns (change 024).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the tables' owner (check-before.sql says). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF (SELECT COUNT(DISTINCT key) FROM bx_block_educational_gamification_event_points WHERE key IN ('campaign_reward_xp', 'tip_reward_xp')) < 2 THEN
    RAISE EXCEPTION 'change 023 is not applied (events campaign_reward_xp / tip_reward_xp missing): apply 023 first';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
             AND table_name IN ('campaign_reward_allocations', 'tip_competition_reward_allocations') AND column_name IN ('credited_at', 'accounts_event_point_id')) THEN
    RAISE EXCEPTION 'change 026 was already applied (credited_at exists on a prize table)';
  END IF;
END $$;

ALTER TABLE campaign_reward_allocations
  ADD COLUMN credited_at timestamptz,
  ADD COLUMN accounts_event_point_id bigint;

ALTER TABLE tip_competition_reward_allocations
  ADD COLUMN credited_at timestamptz,
  ADD COLUMN accounts_event_point_id bigint;

CREATE INDEX index_campaign_reward_allocations_on_account_prizes ON campaign_reward_allocations (account_id, created_at);
CREATE INDEX index_tip_competition_reward_allocations_on_account_prizes ON tip_competition_reward_allocations (account_id, created_at);

COMMIT;
