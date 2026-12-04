-- 006 App auth tokens: refresh tokens (sessions), email verification and password reset links
--
-- Creates app_auth_tokens, used only by the 2.0 app API (/api/v1). Only a SHA-256 hash of each token
-- is stored, never the token itself. Each row is one token:
--   purpose 'refresh'             a login session ("family"); rotated on every use, revoked on logout,
--                                 password reset or reuse of an old token
--   purpose 'email_verification'  the signup verification link (24 hours, single use)
--   purpose 'password_reset'      the forgot-password link (30 minutes, single use)
-- A new table only: Rails, ActiveAdmin and the current app do not see it and are not affected.
-- Deleting an account deletes its tokens.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Undo: down.sql (drops the table; everyone signed in through the 2.0 app API must sign in again).
--
-- Run it as the API's database user, so that user owns the new table. That user needs REFERENCES on
-- accounts (for the account_id foreign key) and CREATE on schema public; check-before.sql shows both.
-- Without REFERENCES this fails with "permission denied for table accounts" and nothing is changed.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.app_auth_tokens') IS NOT NULL THEN
    RAISE EXCEPTION 'app_auth_tokens already exists: change 006 was already applied';
  END IF;
END $$;

CREATE TABLE app_auth_tokens (
  id                  bigserial PRIMARY KEY,
  account_id          bigint       NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  purpose             varchar(32)  NOT NULL CHECK (purpose IN ('refresh', 'email_verification', 'password_reset')),
  token_hash          char(64)     NOT NULL UNIQUE,
  -- refresh: the session the token belongs to (all rotations of one login share it)
  family_id           uuid,
  remember_me         boolean      NOT NULL DEFAULT false,
  -- short fingerprint of the password hash when issued: a later password change invalidates the token
  password_version    varchar(32)  NOT NULL,
  expires_at          timestamptz  NOT NULL,
  -- refresh: the session can't be extended past this time
  absolute_expires_at timestamptz,
  used_at             timestamptz,
  revoked_at          timestamptz,
  revoked_reason      varchar(32),
  replaced_by_id      bigint REFERENCES app_auth_tokens (id) ON DELETE SET NULL,
  created_ip          varchar(64),
  user_agent          varchar(255),
  created_at          timestamptz  NOT NULL DEFAULT now(),
  CHECK (purpose <> 'refresh' OR family_id IS NOT NULL)
);

CREATE INDEX index_app_auth_tokens_on_account_purpose ON app_auth_tokens (account_id, purpose);
CREATE INDEX index_app_auth_tokens_on_family ON app_auth_tokens (family_id) WHERE family_id IS NOT NULL;
CREATE INDEX index_app_auth_tokens_on_expires_at ON app_auth_tokens (expires_at);

COMMENT ON TABLE app_auth_tokens IS 'Tedix 2.0 app API: hashed refresh, email verification and password reset tokens (db/changes/006)';

COMMIT;
