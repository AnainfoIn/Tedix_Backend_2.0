-- 028 Undo: removes the patterns, the lines and the record of which Shadow each session showed. What students unlocked is not
-- touched. The silhouettes' files stay in storage; their attachment rows are removed. Restart the API afterwards.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f down.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE session_shadow_displays;
ALTER TABLE shadows DROP CONSTRAINT shadows_display_needs_line, DROP COLUMN display_pattern, DROP COLUMN display_line;
DELETE FROM active_storage_attachments WHERE record_type = 'BxBlockEducationalGamification::Shadow' AND name IN ('silhouette', 'previous_silhouette');
COMMIT;
