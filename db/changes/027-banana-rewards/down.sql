-- 027 Undo: removes the two tables, only while no student has claimed an accessory (what they own would be lost). If somebody
-- did, this stops with an error and changes nothing. The files of the accessories' images stay in storage; their attachment
-- rows are removed. Restart the API afterwards (it remembers that 027 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM banana_rewards WHERE claimed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'students already claimed accessories: the tables are kept (nothing was changed)';
  END IF;
END $$;
DELETE FROM active_storage_attachments WHERE record_type = 'AvatarAccessory';
DROP TABLE banana_rewards;
DROP TABLE avatar_accessories;
COMMIT;
