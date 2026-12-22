-- 025 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- Expected: the first row t | t | t | owner | t | user, and every list below empty except the information at the end.
-- 1. ready_not_applied_yet: monthly_reward_runs does not exist yet.
-- 2. needs_024: change 024 is applied (collected_at on monthly_reward_allocations).
-- 3. is_owner: ALTER TABLE needs the owner of monthly_reward_configs / monthly_reward_allocations; otherwise run up.sql as the owner shown.
SELECT to_regclass('monthly_reward_runs') IS NULL AS ready_not_applied_yet,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                AND table_name = 'monthly_reward_allocations' AND column_name = 'collected_at') AS needs_024,
       has_table_privilege('public.monthly_reward_allocations', 'INSERT') AS api_can_insert_allocations,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'monthly_reward_configs') AS table_owner,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'monthly_reward_configs') = current_user AND
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'monthly_reward_allocations') = current_user AS is_owner,
       current_user AS run_as;

-- STOP if any row: a student with the same title twice in one month (the unique index can't be created). Several
-- different titles in one month are fine. Nothing is deleted by this change: decide what to do with them first.
SELECT account_id, year, month, metric_type, COUNT(*) AS rewards, array_agg(id ORDER BY id) AS allocation_ids,
       array_agg(prize_type ORDER BY id) AS prize_types, array_agg(status ORDER BY id) AS statuses
  FROM monthly_reward_allocations GROUP BY account_id, year, month, metric_type HAVING COUNT(*) > 1;

-- STOP if any row: two configs for one metric (Rails checks it in Ruby only; the unique index can't be created).
SELECT metric_type, COUNT(*) AS configs, array_agg(id ORDER BY id) AS config_ids
  FROM monthly_reward_configs GROUP BY metric_type HAVING COUNT(*) > 1;

-- Listed for your decision: allocations with an invalid or future month (they still become 'rails' months).
SELECT id, account_id, year, month FROM monthly_reward_allocations
 WHERE month NOT BETWEEN 1 AND 12 OR year NOT BETWEEN 2020 AND 2100
    OR make_date(year, LEAST(GREATEST(month, 1), 12), 1) > (now() AT TIME ZONE 'Asia/Kolkata')::date;

-- Information: configs stuck with processing = true (up.sql clears the flag: the 2.0 job does not use it).
SELECT id, metric_type FROM monthly_reward_configs WHERE processing IS TRUE;

-- Information: the months that become 'rails' runs (never processed again by the 2.0 job).
SELECT year, month FROM monthly_reward_allocations
 UNION SELECT last_processed_year, last_processed_month FROM monthly_reward_configs WHERE last_processed_year IS NOT NULL AND last_processed_month IS NOT NULL
 ORDER BY 1, 2;
