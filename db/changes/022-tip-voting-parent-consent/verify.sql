-- 022 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: voting_columns 2 | entry_columns 2 | opened_column t | tables t | api_can_use_tables t | old_competitions_unchanged t
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tip_competitions'
          AND column_name IN ('voting_start_date', 'voting_end_date')) AS voting_columns,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tip_submissions'
          AND column_name IN ('upload_count', 'replaced_at')) AS entry_columns,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tip_competition_reward_allocations'
          AND column_name = 'opened_at') AS opened_column,
       to_regclass('public.tip_votes') IS NOT NULL AND to_regclass('public.parent_consents') IS NOT NULL AS tables,
       has_table_privilege('public.tip_votes', 'INSERT') AND has_table_privilege('public.tip_votes', 'DELETE')
         AND has_table_privilege('public.parent_consents', 'INSERT') AND has_table_privilege('public.parent_consents', 'UPDATE')
         AND has_sequence_privilege(pg_get_serial_sequence('public.tip_votes', 'id'), 'USAGE')
         AND has_sequence_privilege(pg_get_serial_sequence('public.parent_consents', 'id'), 'USAGE') AS api_can_use_tables,
       NOT EXISTS (SELECT 1 FROM tip_competitions WHERE voting_start_date IS NOT NULL) AS old_competitions_unchanged;
