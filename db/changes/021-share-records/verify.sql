-- 021 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: new_columns 5, request_index t, reward_index t, share_events 4.
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'share_records'
          AND column_name IN ('request_id', 'flow', 'session_id', 'exercise_id', 'reward_key')) AS new_columns,
       (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('public.index_share_records_one_request')) AS request_index,
       (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('public.index_share_records_one_reward')) AS reward_index,
       (SELECT count(DISTINCT key) FROM bx_block_educational_gamification_event_points
         WHERE key IN ('lesson_question_shared', 'lesson_scorecard_shared', 'competition_question_shared', 'competition_scorecard_shared')) AS share_events;
