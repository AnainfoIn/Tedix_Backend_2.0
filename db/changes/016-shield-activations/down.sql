-- 016 Undo: drops the saved multipliers. Claims and activations (start, end) stay; a running boost goes on with the Shield's
-- own multiplier. The multiplier already applied to each XP award stays in that award's metadata.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE account_shields DROP COLUMN xp_multiplier;
COMMIT;
