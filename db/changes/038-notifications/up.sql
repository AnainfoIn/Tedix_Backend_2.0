-- 038 Notifications: students' notifications, their emails, the admins' waiting work, and announcements.
-- @kind additive
-- @requires nothing (Rails' tables notifications and unified_notifications)
--
--   notifications (exists)          kind, data: what happened and its values; dedupe_key: one row per event and student, so no job or second
--       server can notify twice; announcement_id: the announcement it came from. Empty on the rows already there: those are not shown.
--   unified_notifications (exists)  what an announcement needs: news or service, who made it, when it was sent, finished and withdrawn, how many
--       students, how far the sending came, and the delivery numbers once old rows are cleaned up. Empty message_type: saved in the old Admin
--       page; the API never sends those.
--   notification_emails (new)       one row per email: to whom, which template, its key, its state, the tries and why it failed.
--   admin_alerts (new)              one row per piece of work that waits for an admin, and when it was done.
--   admin_alert_reads (new)         which admin has read which one, and when.
--   notification_settings (new)     one row: since when notifications run (written by the API at its first run). Nothing older is notified.
--
-- Additive: no row is changed or deleted and no Rails column changes. Rails ignores the new columns. Nothing is sent by this file.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of the two existing tables (check-before.sql says who). Then the GRANTs of docs/DB_CHANGES.md, 038, when the API has
-- another user. Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'kind')
     OR to_regclass('public.notification_emails') IS NOT NULL THEN
    RAISE EXCEPTION 'notifications.kind or notification_emails already exists: change 038 was already applied';
  END IF;
END $$;

ALTER TABLE notifications
  ADD COLUMN kind varchar(40),
  ADD COLUMN data jsonb,
  ADD COLUMN dedupe_key varchar(200),
  ADD COLUMN announcement_id bigint;
CREATE UNIQUE INDEX index_notifications_once ON notifications (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX index_notifications_of_account ON notifications (account_id, id DESC) WHERE kind IS NOT NULL;
CREATE INDEX index_notifications_of_announcement ON notifications (announcement_id) WHERE announcement_id IS NOT NULL;

ALTER TABLE unified_notifications
  ADD COLUMN message_type varchar(16)
    CONSTRAINT unified_notifications_message_type CHECK (message_type IN ('news', 'service')),
  ADD COLUMN created_by_admin_id bigint,
  ADD COLUMN sending_started_at timestamptz(6),
  ADD COLUMN sent_at timestamptz(6),
  ADD COLUMN withdrawn_at timestamptz(6),
  ADD COLUMN stopped_at timestamptz(6),
  ADD COLUMN recipients_count integer,
  ADD COLUMN last_account_id bigint,
  ADD COLUMN delivery jsonb;

CREATE TABLE notification_emails (
  id               bigserial      PRIMARY KEY,
  -- One per event and recipient. Empty: an email that can rightly repeat (the password was changed again).
  dedupe_key       varchar(200),
  account_id       bigint,
  admin_user_id    bigint,
  announcement_id  bigint,
  template         varchar(40)    NOT NULL,
  recipient        varchar(255)   NOT NULL,
  -- The values of the template. Never a private link.
  payload          jsonb          NOT NULL,
  status           varchar(10)    NOT NULL DEFAULT 'pending',
  attempts         integer        NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz(6) NOT NULL DEFAULT now(),
  -- After this it is of no use any more (the renewal is over): cancelled, not sent.
  expires_at       timestamptz(6),
  locked_at        timestamptz(6),
  sent_at          timestamptz(6),
  last_error       varchar(300),
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  updated_at       timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT notification_emails_status CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  CONSTRAINT notification_emails_sent CHECK (status <> 'sent' OR sent_at IS NOT NULL)
);
CREATE UNIQUE INDEX index_notification_emails_once ON notification_emails (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX index_notification_emails_waiting ON notification_emails (next_attempt_at) WHERE status IN ('pending', 'sending');
CREATE INDEX index_notification_emails_of_account ON notification_emails (account_id) WHERE account_id IS NOT NULL;
CREATE INDEX index_notification_emails_of_announcement ON notification_emails (announcement_id, status) WHERE announcement_id IS NOT NULL;
COMMENT ON TABLE notification_emails IS 'Tedix 2.0: the emails of notifications, with their tries (db/changes/038)';

CREATE TABLE admin_alerts (
  id           bigserial      PRIMARY KEY,
  kind         varchar(40)    NOT NULL,
  dedupe_key   varchar(200)   NOT NULL,
  -- The permission of the page where the work is done: only admins who may do it see it.
  resource     varchar(40)    NOT NULL,
  data         jsonb          NOT NULL,
  created_at   timestamptz(6) NOT NULL DEFAULT now(),
  -- When there was more of the same work: unread again.
  changed_at   timestamptz(6) NOT NULL DEFAULT now(),
  done_at      timestamptz(6),
  -- The admin who marked it done; empty: it closed by itself.
  done_by      bigint
);
CREATE UNIQUE INDEX index_admin_alerts_one_open ON admin_alerts (dedupe_key) WHERE done_at IS NULL;
CREATE INDEX index_admin_alerts_on_key ON admin_alerts (dedupe_key);
CREATE INDEX index_admin_alerts_newest ON admin_alerts (changed_at DESC, id DESC);
COMMENT ON TABLE admin_alerts IS 'Tedix 2.0: the work that waits for an admin (db/changes/038)';

CREATE TABLE admin_alert_reads (
  alert_id       bigint         NOT NULL REFERENCES admin_alerts (id) ON DELETE CASCADE,
  admin_user_id  bigint         NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  read_at        timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_id, admin_user_id)
);
COMMENT ON TABLE admin_alert_reads IS 'Tedix 2.0: which admin has read which waiting work (db/changes/038)';

CREATE TABLE notification_settings (
  id          smallint       PRIMARY KEY DEFAULT 1,
  started_at  timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT notification_settings_one_row CHECK (id = 1)
);
COMMENT ON TABLE notification_settings IS 'Tedix 2.0: since when notifications run (db/changes/038)';

COMMIT;
