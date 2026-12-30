-- 038 Undo: deletes the notifications made by the 2.0 API (rows with a kind), then the new columns, indexes and tables. The rows that were there
-- before 038 stay as they were. Refused while an announcement is being sent, or while emails still wait: those would be lost.
-- What is lost: the students' notification lists, the history of emails and of the admins' waiting work, and the type and delivery of announcements
-- (their title and text stay). Stop the API first and start it again afterwards (it remembers that 038 was there).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM notification_emails WHERE status IN ('pending', 'sending')) THEN
    RAISE EXCEPTION 'Emails are waiting to be sent: nothing was changed';
  END IF;
  IF EXISTS (SELECT 1 FROM unified_notifications WHERE message_type IS NOT NULL AND status = 'sending') THEN
    RAISE EXCEPTION 'An announcement is being sent: nothing was changed';
  END IF;
END $$;
-- A scheduled announcement must not look like one that is ready to send if 038 comes back.
UPDATE unified_notifications SET status = 'draft' WHERE message_type IS NOT NULL AND status = 'scheduled';
DELETE FROM notifications WHERE kind IS NOT NULL;
DROP TABLE notification_settings;
DROP TABLE admin_alert_reads;
DROP TABLE admin_alerts;
DROP TABLE notification_emails;
DROP INDEX index_notifications_of_announcement;
DROP INDEX index_notifications_of_account;
DROP INDEX index_notifications_once;
ALTER TABLE unified_notifications
  DROP COLUMN message_type, DROP COLUMN created_by_admin_id, DROP COLUMN sending_started_at, DROP COLUMN sent_at, DROP COLUMN withdrawn_at,
  DROP COLUMN stopped_at, DROP COLUMN recipients_count, DROP COLUMN last_account_id, DROP COLUMN delivery;
ALTER TABLE notifications DROP COLUMN kind, DROP COLUMN data, DROP COLUMN dedupe_key, DROP COLUMN announcement_id;
COMMIT;
