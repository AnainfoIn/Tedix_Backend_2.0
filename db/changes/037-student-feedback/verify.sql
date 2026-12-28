-- 037 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: new_columns 8, unique_indexes 5, xp_events 3, reports_without_status 0, api_can_write t; then the same rows as
-- check-before.sql showed.
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND (
          (table_name = 'bx_block_request_management_report_problems' AND column_name IN ('flow', 'session_id', 'exercise_id', 'status'))
          OR (table_name IN ('ratings', 'feedback_records') AND column_name IN ('flow', 'session_id')))) AS new_columns,
       (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indisunique AND c.relnamespace = 'public'::regnamespace AND c.relname IN (
          'index_report_problems_one_per_exercise', 'index_report_problems_one_per_micro_lesson', 'index_report_problems_one_per_lesson',
          'index_ratings_one_per_session', 'index_feedback_records_one_per_session')) AS unique_indexes,
       (SELECT count(DISTINCT key) FROM bx_block_educational_gamification_event_points WHERE key IN ('rate', 'feedback', 'report_a_problem')) AS xp_events,
       (SELECT count(*) FROM bx_block_request_management_report_problems WHERE status IS NULL) AS reports_without_status,
       has_table_privilege('public.ratings', 'UPDATE') AND has_table_privilege('public.feedback_records', 'UPDATE')
         AND has_table_privilege('public.bx_block_request_management_report_problems', 'UPDATE') AS api_can_write;
SELECT (SELECT count(*) FROM bx_block_request_management_report_problems) AS reports, (SELECT count(*) FROM feedback_records) AS feedback,
       (SELECT count(*) FROM ratings) AS ratings;
