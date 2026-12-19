-- 016 Shield activations: the XP multiplier of each activation (app API POST /api/v1/shields/{id}/activate).
-- @kind additive
--
-- account_shields has one row per student and Shield, and a Shield is activated once, so its row is the record of the
-- activation: shield_id, activated_at (start), active_until (end), active. New:
--   xp_multiplier      the Shield's multiplier when it was activated; NULL: not activated by 2.0 (the Shield's own is used)
-- One nullable column without a default: no existing row is changed, the table is not rewritten. Rails ignores it.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of account_shields (check-before.sql says who). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'account_shields' AND column_name = 'xp_multiplier') THEN
    RAISE EXCEPTION 'account_shields.xp_multiplier already exists: change 016 was already applied';
  END IF;
END $$;

ALTER TABLE account_shields ADD COLUMN xp_multiplier integer;

COMMENT ON COLUMN account_shields.xp_multiplier IS 'The Shield''s XP multiplier when this student activated it (db/changes/016)';

COMMIT;
