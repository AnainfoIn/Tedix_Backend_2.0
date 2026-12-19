-- 016 Read-only check before up.sql. Run it as the API's database user (the DATABASE_URL of the 2.0 API).
--   psql "$DATABASE_URL" -f check-before.sql
--
-- 1. ready_no_multiplier_yet must be t.
-- 2. can_alter: ALTER TABLE needs the OWNER of account_shields. t: run up.sql as this user. f: run it as the owner shown.
-- 3. The api_can_* columns: what claiming and activating a Shield write. Every one must be t.
SELECT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'account_shields' AND column_name = 'xp_multiplier') AS ready_no_multiplier_yet;

SELECT current_user AS run_as, t.tableowner AS owner,
       (pg_has_role(current_user, t.tableowner, 'MEMBER') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS can_alter
FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename = 'account_shields';

SELECT has_table_privilege('public.account_shields', 'INSERT') AS api_can_claim,
       has_sequence_privilege(pg_get_serial_sequence('public.account_shields', 'id'), 'USAGE') AS api_can_use_sequence,
       has_table_privilege('public.account_shields', 'UPDATE') AS api_can_activate;

-- For information: the rows now, and students with more than one Shield running (expected 0; XP uses only one of them).
SELECT count(*) AS claimed, count(activated_at) AS activated, count(*) FILTER (WHERE active AND active_until > (now() AT TIME ZONE 'UTC')) AS running FROM account_shields;
SELECT count(*) AS students_with_two_running FROM (
  SELECT account_id FROM account_shields WHERE active AND active_until > (now() AT TIME ZONE 'UTC') GROUP BY account_id HAVING count(*) > 1) d;
