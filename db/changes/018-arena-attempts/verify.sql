-- 018 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: session_columns 3, leaderboard_columns 4, results_column t, the three new indexes t, old_index_gone t,
-- wrong_scores 0, wrong_numbers 0, ended_campaigns_marked 0, new_campaigns_default 2.
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'arena_sessions'
          AND column_name IN ('attempt_number', 'score_xp', 'score_seconds')) AS session_columns,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'campaign_leaderboards'
          AND column_name IN ('arena_session_id', 'time_seconds', 'league', 'attempts_used')) AS leaderboard_columns,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'campaigns' AND column_name = 'results_version') AS results_column,
       (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('public.index_arena_sessions_campaign_attempt')) AS one_session_per_attempt_index,
       (SELECT indisunique FROM pg_index WHERE indexrelid = to_regclass('public.index_arena_sessions_one_open_attempt')) AS one_open_attempt_index,
       to_regclass('public.index_arena_sessions_campaign_ranking') IS NOT NULL AS ranking_index,
       to_regclass('public.index_arena_sessions_one_per_campaign') IS NULL AS old_index_gone;

SELECT (SELECT count(*) FROM arena_sessions s WHERE s.campaign_id IS NOT NULL
          AND s.score_xp <> (SELECT COALESCE(SUM(a.xp_earned), 0) FROM arena_attempts a WHERE a.arena_session_id = s.id)) AS wrong_scores,
       (SELECT count(*) FROM (SELECT 1 FROM arena_sessions WHERE campaign_id IS NOT NULL GROUP BY account_id, campaign_id
                              HAVING max(attempt_number) <> count(*)) d) AS wrong_numbers,
       (SELECT count(*) FROM campaigns WHERE results_version = 2 AND leaderboard_finalized IS TRUE) AS ended_campaigns_marked,
       (SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'campaigns' AND column_name = 'results_version') AS new_campaigns_default;

SELECT status, results_version, count(*) FROM campaigns GROUP BY 1, 2 ORDER BY 1, 2;
