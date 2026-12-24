-- 028 Shadow display: how a Shadow shows itself during a flow (Weekly Challenge for now), and which one a session meets.
-- @kind additive
-- @requires nothing (shadows and accounts are Rails tables)
--
--   shadows.display_pattern, shadows.display_line   optional, set in Admin (Shadows > Edit): the pattern's id (the list is in the
--       API, app-api/shadow-display/shadow-patterns.ts, so a new pattern needs no database change) and what the Shadow says.
--       Its silhouette is an Active Storage attachment of the Shadow named 'silhouette', uploaded in Admin.
--   session_shadow_displays (a 2.0 table)           the Shadow a session met, stored when it starts: one per session of a flow.
--       `flow` + `session_id` point at the flow's own session, so Puzzle Mix and Training Arena can use it as it is.
--
-- It also gives the five Shadows of the design their pattern and line, by name, where none is set yet. The others stay empty.
-- Display only: account_shadows (what students unlocked) and the unlocking order are neither read nor written.
-- Additive: Rails ignores the new columns.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f up.sql
-- Run it as the OWNER of shadows and accounts (check-before.sql says who), then let the API's user use the new table
-- (docs/DB_CHANGES.md, 028). Undo: down.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.session_shadow_displays') IS NOT NULL THEN
    RAISE EXCEPTION 'session_shadow_displays already exists: change 028 was already applied';
  END IF;
END $$;

ALTER TABLE shadows ADD COLUMN display_pattern varchar(40), ADD COLUMN display_line varchar(60);
ALTER TABLE shadows ADD CONSTRAINT shadows_display_needs_line CHECK (display_pattern IS NULL OR COALESCE(display_line, '') <> '');
COMMENT ON COLUMN shadows.display_pattern IS 'Tedix 2.0: how it shows itself during a flow (db/changes/028); null: it does not';

CREATE TABLE session_shadow_displays (
  id           bigserial    PRIMARY KEY,
  account_id   bigint       NOT NULL REFERENCES accounts (id),
  flow         varchar(30)  NOT NULL,
  session_id   bigint       NOT NULL,
  shadow_id    bigint       NOT NULL REFERENCES shadows (id) ON DELETE CASCADE,
  pattern      varchar(40)  NOT NULL,
  line         varchar(60)  NOT NULL,
  exercise_id  bigint,
  created_at   timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_session_shadow_displays_one_per_session ON session_shadow_displays (flow, session_id);
CREATE INDEX index_session_shadow_displays_on_account ON session_shadow_displays (account_id);
CREATE INDEX index_session_shadow_displays_on_shadow ON session_shadow_displays (shadow_id);
COMMENT ON TABLE session_shadow_displays IS 'Tedix 2.0: the Shadow a session showed, display only (db/changes/028)';

-- The names compared without case, spaces and punctuation ("NoGo-AL", "Mr. Doubt").
UPDATE shadows s SET display_pattern = v.pattern, display_line = v.line
FROM (VALUES
  ('nogoal',       'SET_INTENTION',  'And what for?'),
  ('donada',       'START_OR_LATER', 'Chill, there''s still time…'),
  ('pingster',     'DISTRACTION',    'Ping! Ping! New message!'),
  ('mrdoubt',      'CONFIRM_ANSWER', 'You sure?'),
  ('bulliebullie', 'AFTER_MISTAKE',  'Hehe, wrong!')
) AS v (name, pattern, line)
WHERE regexp_replace(lower(s.name), '[^a-z0-9]', '', 'g') = v.name AND s.display_pattern IS NULL;

COMMIT;
