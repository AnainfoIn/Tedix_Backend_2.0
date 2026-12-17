-- 019 Undo: removes the guest accounts table and the guest AHA event. Refused while guests that are not registered exist
-- (let the API's cleanup delete them first, or wait about 35 minutes after turning the guest flow off). Registered guests
-- are normal accounts and are not touched; their guest AHA XP rows stay (the event row is kept while any account has one).
-- Deploy the code before 019 first: it does not use these objects.
-- Run it as the owner of app_guest_accounts.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_guest_accounts WHERE converted_at IS NULL) THEN
    RAISE EXCEPTION 'guest accounts that are not registered still exist: wait for the cleanup to delete them';
  END IF;
END $$;

DROP TABLE app_guest_accounts;
DELETE FROM bx_block_educational_gamification_event_points e
 WHERE e.key = 'guest_aha_completed'
   AND NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_accounts_event_points ap WHERE ap.event_point_id = e.id);
COMMIT;
