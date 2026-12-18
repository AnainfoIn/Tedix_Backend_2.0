-- 021 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_not_applied_yet must be t.
-- 2. can_alter_table: ALTER TABLE and CREATE INDEX need the OWNER of share_records. f: run up.sql as the owner shown.
-- 3. api_can_write_shares and api_can_use_sequence must be t (the API saves the shares), else GRANT them.
-- 4. The share XP events already there (10 XP each in Rails); up.sql adds only the missing ones.
SELECT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'share_records' AND column_name = 'reward_key') AS ready_not_applied_yet,
       current_user AS run_as, t.tableowner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter_table,
       has_table_privilege('public.share_records', 'INSERT') AND has_table_privilege('public.share_records', 'UPDATE') AS api_can_write_shares,
       has_sequence_privilege(pg_get_serial_sequence('public.share_records', 'id'), 'USAGE') AS api_can_use_sequence,
       (SELECT count(*) FROM share_records) AS existing_shares
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename = 'share_records';

SELECT key, xp, category_type FROM bx_block_educational_gamification_event_points
WHERE key IN ('lesson_question_shared', 'lesson_scorecard_shared', 'competition_question_shared', 'competition_scorecard_shared') ORDER BY key;
